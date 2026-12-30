import type { PublicQuote, Storefront, StorefrontProduct } from './types.ts'
import { errorMessage } from './messages.ts'
import type { CartMessages } from './messages.ts'

// The cart without a page: what is in it, what it costs and how it is paid. `index.ts` ties it to the HTML.
// The browser never decides an amount: it shows the server's and sends it back so a change is noticed.
export const CART_KEY = 'solea-shop-cart:v1'
export const ATTEMPT_KEY = 'solea-shop-attempt:v1'
export const MAX_QUANTITY = 10
export const MAX_ITEMS = 10
const REQUEST_TIMEOUT = 30_000

export interface Line { id: string, quantity: number, product: StorefrontProduct | null }
export interface Destination { country: string, postalCode: string }
// A company that wants the invoice in its name. It lives only in the page: none of it is written on the disk.
export interface Company { taxId: string, name: string, address: string[] }
export interface Notice { key: keyof CartMessages, error: boolean, values?: Record<string, string> }

export interface CartState {
  lines: Line[]
  count: number
  // Sum of the catalog prices; null when a line cannot be bought here.
  subtotalMinor: number | null
  destination: Destination | null
  quote: PublicQuote | null
  // This order is not sold directly: the page offers its contact.
  askForQuote: boolean
  company: Company | null
  busy: '' | 'quote' | 'checkout' | 'return'
  notice: Notice | null
}

type Items = Array<{ id: string, quantity: number }>
interface Attempt { key: string, scope: string, orderId: string | null }

export interface CartDeps {
  storefront: Storefront
  locale: string
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  fetch: typeof fetch
  // Takes the buyer to the payment page.
  go: (url: string) => void
  wait?: (ms: number) => Promise<void>
  // One payment at a time among the tabs of the browser.
  lock?: <T>(work: () => Promise<T>) => Promise<T>
}

// What the buyer ticked before paying. The address of the reminder is never written on the disk.
export interface PayOptions { termsAccepted: boolean, invoiceRequested?: boolean, faceInvoice?: boolean, reminderEmail?: string | null, promotions?: boolean }

const EMAIL = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}\.[^\s@<>,;"]{2,63}$/
const quantityOk = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_QUANTITY

export function readItems (text: string | null): Items {
  try {
    const value = JSON.parse(text ?? '') as { items?: unknown }
    const seen = new Set<string>()
    return (Array.isArray(value?.items) ? value.items : []).filter(item => {
      const ok = item && typeof item.id === 'string' && item.id.length <= 64 && quantityOk(item.quantity) && !seen.has(item.id)
      if (ok) seen.add(item.id)
      return ok
    }).slice(0, MAX_ITEMS).map(({ id, quantity }) => ({ id, quantity }))
  } catch {
    return []
  }
}

// `?cart=<product>.<quantity>_…`: the cart of a reminder, opened perhaps in another browser.
export const readCartLink = (value: string | null): Items => readItems(JSON.stringify({ items: (value ?? '').split('_').map(part => { const [id, quantity] = part.split('.'); return { id, quantity: Number(quantity) } }) }))

export function createCart ({ storefront, locale, storage, fetch, go, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), lock = work => work() }: CartDeps) {
  const products = new Map(storefront.products.map(product => [product.id, product]))
  const listeners = new Set<(state: CartState) => void>()
  const read = (key: string) => { try { return storage?.getItem(key) ?? null } catch { return null } }
  // Private windows and full disks: the cart then lasts as long as the page.
  const write = (key: string, value: string | null) => { try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, value) } catch {} }

  let items = readItems(read(CART_KEY))
  let destination: Destination | null = null
  let quote: PublicQuote | null = null
  let askForQuote = false
  let company: Company | null = null
  let busy: CartState['busy'] = ''
  let notice: Notice | null = null
  // Answers of an older question are dropped.
  let turn = 0

  // One product on request makes the whole cart one.
  const asks = () => askForQuote || items.some(item => products.get(item.id)?.quote)
  const lines = (): Line[] => items.map(item => ({ ...item, product: products.get(item.id) ?? null }))
  const nameOf = (id: string) => {
    const names = products.get(id)?.names
    return names ? names[locale] ?? names[storefront.defaultLocale] ?? Object.values(names)[0] : ''
  }
  function state (): CartState {
    const all = lines()
    const direct = all.every(line => line.product && line.product.priceMinor !== null)
    return {
      lines: all,
      count: items.reduce((sum, item) => sum + item.quantity, 0),
      subtotalMinor: direct ? all.reduce((sum, line) => sum + line.product!.priceMinor! * line.quantity, 0) : null,
      destination,
      quote,
      askForQuote: asks(),
      company,
      busy,
      notice
    }
  }
  const emit = () => { const current = state(); for (const listener of listeners) listener(current) }
  const say = (key: keyof CartMessages | null, error = false, values?: Record<string, string>) => { notice = key && { key, error, ...(values ? { values } : {}) } }

  async function api (path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ ok: boolean, status: number, data: any }> {
    try {
      const response = await fetch(`/api/commerce/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
      } as RequestInit)
      return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) ?? {} }
    } catch {
      return { ok: false, status: 0, data: { error: 'offline' } }
    }
  }

  const readAttempt = (): Attempt | null => {
    try {
      const value = JSON.parse(read(ATTEMPT_KEY) ?? '')
      return typeof value?.key === 'string' && typeof value.scope === 'string' ? { key: value.key, scope: value.scope, orderId: typeof value.orderId === 'string' ? value.orderId : null } : null
    } catch {
      return null
    }
  }
  const saveAttempt = (attempt: Attempt | null) => write(ATTEMPT_KEY, attempt && JSON.stringify(attempt))

  function change (next: Items, message: keyof CartMessages, id: string) {
    items = next
    write(CART_KEY, items.length ? JSON.stringify({ items }) : null)
    quote = null
    askForQuote = false
    say(message, false, { name: nameOf(id), n: String(items.find(item => item.id === id)?.quantity ?? 0) })
    turn++
    if (busy === 'quote') busy = ''
    emit()
    // The place is known: the total follows the cart by itself, without another message.
    if (destination && items.length) return calculate(true)
  }

  async function calculate (quiet = false): Promise<void> {
    if (busy === 'checkout' || !destination || !items.length) return
    if (asks() && !askForQuote) {
      say('askForQuote', true)
      return emit()
    }
    const mine = ++turn
    busy = 'quote'
    quote = null
    askForQuote = false
    if (!quiet) say('quoting')
    emit()
    const { ok, data } = await api('quote', { items, destination, ...(company ? { tax_id: company.taxId } : {}) })
    if (mine !== turn) return
    busy = ''
    if (ok) {
      quote = data.quote
      // The total says it with a number; why, only this. It is said again with each change.
      const about = taxIdNotice(data.quote.tax_id)
      if (about) say(about, about !== 'taxIdValid')
      else if (!quiet) say(null)
    } else refuse(data.error)
    emit()
  }

  const taxIdNotice = (status?: PublicQuote['tax_id']) => status && ({ valid: 'taxIdValid', invalid: 'taxIdNotValid', unavailable: 'taxIdUnavailable' } as const)[status]

  function refuse (code: string) {
    const key = errorMessage(code)
    // A country without a rate is not sold to directly either: the page offers its contact.
    askForQuote = key === 'askForQuote' || key === 'country'
    say(key, true)
  }

  // `gone`: this browser no longer has the key of that order. `unknown`: there was no answer.
  const statusOf = async (orderId: string, cancel = false): Promise<string> => {
    const { ok, status, data } = await api(`${cancel ? 'cancel' : 'status'}/${orderId}`, cancel ? {} : undefined)
    return ok ? data.payment_status : status === 404 ? 'gone' : 'unknown'
  }

  // Before paying again: the previous page is reused if it is for the same purchase, or closed if it is not,
  // so there is never more than one way to pay. When it cannot be closed, the message that says why.
  async function settlePrevious (scope: string): Promise<{ previous: Attempt | null } | { stop: keyof CartMessages }> {
    const previous = readAttempt()
    if (!previous) return { previous: null }
    if (!previous.orderId) return { previous: previous.scope === scope ? previous : null }
    let status = await statusOf(previous.orderId)
    if (status === 'pending') {
      if (previous.scope === scope) return { previous }
      status = await statusOf(previous.orderId, true)
    }
    // It may still be open, or paid: starting another one now could charge twice.
    if (status === 'unknown') return { stop: errorMessage('offline') }
    saveAttempt(null)
    if (status === 'paid') return { stop: 'alreadyPaid' }
    // Finished by the buyer and still to be charged by their bank.
    return status === 'pending' ? { stop: 'pending' } : { previous: null }
  }

  async function pay ({ termsAccepted, invoiceRequested = false, faceInvoice = false, reminderEmail = null, promotions = false }: PayOptions): Promise<keyof CartMessages | null> {
    const stop = (key: keyof CartMessages) => {
      busy = ''
      say(key, true)
      emit()
      return key
    }
    if (busy === 'checkout' || busy === 'return' || !items.length) return null
    if (asks()) return stop('askForQuote')
    if (!destination) return stop('destinationMissing')
    if (company && (!company.name || !company.address.length)) return stop('companyMissing')
    if (!quote) {
      await calculate()
      if (!quote) return notice?.key ?? null
      // Not paid yet: the buyer has not seen this total.
      return null
    }
    if (storefront.termsRequired && !termsAccepted) return stop('termsRequired')
    if (reminderEmail !== null && !EMAIL.test(reminderEmail)) return stop('reminderEmail')
    turn++
    busy = 'checkout'
    say('preparing')
    emit()
    const body = {
      items,
      destination,
      quote: { policy_version: (quote as PublicQuote).policy_version, total_minor: (quote as PublicQuote).total_minor },
      locale,
      terms_accepted: termsAccepted,
      ...(invoiceRequested ? { invoice_requested: true } : {}),
      ...(faceInvoice ? { face_invoice: true } : {}),
      ...(reminderEmail ? { recovery_email: reminderEmail } : {}),
      ...(promotions ? { promotions_accepted: true } : {}),
      ...(company ? { tax_id: company.taxId, billing: { name: company.name, address: company.address } } : {})
    }
    // The same data the server compares; the postal code and the company stay out of the disk.
    const scope = JSON.stringify([body.items, destination.country, (quote as PublicQuote).zone ?? '', body.quote, locale, termsAccepted, ...(invoiceRequested ? ['invoice'] : []), ...(faceInvoice ? ['face'] : []), ...(company ? ['company'] : []), ...(reminderEmail ? ['reminder'] : []), ...(promotions ? ['promotions'] : [])])
    return lock(() => send(body, scope, stop))
  }

  async function send (body: Record<string, unknown>, scope: string, stop: (key: keyof CartMessages) => keyof CartMessages): Promise<keyof CartMessages | null> {
    const settled = await settlePrevious(scope)
    if ('stop' in settled) return stop(settled.stop)
    let { previous } = settled
    for (let again = true; ; again = false) {
      const attempt: Attempt = previous || { key: crypto.randomUUID(), scope, orderId: null }
      // Written before asking: if the answer is lost, the next click finds the same order.
      saveAttempt(attempt)
      const { ok, status, data } = await api('checkout', body, { 'idempotency-key': attempt.key })
      if (ok) {
        saveAttempt({ ...attempt, orderId: data.order_id })
        go(data.checkout_url)
        return null
      }
      // Could still exist at Stripe: the key is kept.
      if (status === 0 || status === 429 || data.error === 'checkout_in_progress' || data.error === 'payment_provider_unavailable') return stop(errorMessage(data.error))
      // What the disk does not know has changed (another postal code, another company): the page opened for the
      // previous purchase is closed before asking for this one.
      if (data.error === 'idempotency_conflict' && again) {
        if (typeof data.order_id === 'string') saveAttempt({ ...attempt, orderId: data.order_id })
        const closed = await settlePrevious('')
        if ('stop' in closed) return stop(closed.stop)
        saveAttempt(null)
        previous = null
        continue
      }
      saveAttempt(null)
      if (data.error === 'checkout_expired' && again) {
        previous = null
        continue
      }
      if (data.error === 'quote_changed') quote = data.quote
      busy = ''
      refuse(data.error)
      // The tax came back to the total because VIES no longer confirms the number.
      const about = data.error === 'quote_changed' ? taxIdNotice(data.quote.tax_id) : undefined
      if (about && about !== 'taxIdValid') say(about, true)
      emit()
      return notice!.key
    }
  }

  // `?commerce=success|cancel&order_id=…`: what really happened is asked to the server, never read from the address.
  async function comeBack (search: URLSearchParams): Promise<void> {
    const result = search.get('commerce')
    if (result === 'cart') {
      // The one here wins: it is newer, or the same.
      const saved = readCartLink(search.get('cart')).filter(item => products.has(item.id))
      // Another tab may have filled it since this one opened.
      const stored = readItems(read(CART_KEY))
      if (!items.length && stored.length) {
        items = stored
        return emit()
      }
      if (items.length || !saved.length) return
      items = saved
      write(CART_KEY, JSON.stringify({ items }))
      say('restored')
      return emit()
    }
    const orderId = search.get('order_id') ?? ''
    if (!['success', 'cancel'].includes(result ?? '') || !/^[0-9a-f-]{36}$/i.test(orderId)) return
    busy = 'return'
    say('checking')
    emit()
    const own = readAttempt()?.orderId === orderId
    let status = result === 'cancel' && own ? await statusOf(orderId, true) : await statusOf(orderId)
    // Stripe's event usually arrives before the buyer; if not, in a few seconds.
    for (let tries = 0; result === 'success' && status === 'pending' && tries < 10; tries++) {
      await wait(2000)
      const next = await statusOf(orderId)
      if (next !== 'unknown') status = next
    }
    busy = ''
    if (status === 'paid') {
      if (own) {
        items = []
        write(CART_KEY, null)
        saveAttempt(null)
      }
      quote = null
      say('paid')
    } else if (result === 'cancel') {
      // Closed for good; without an answer, the next payment asks again.
      if (own && !['pending', 'unknown'].includes(status)) saveAttempt(null)
      say(own && status === 'pending' ? 'pending' : 'cancelled')
    } else if (status === 'pending') say('pending')
    else say(['gone', 'unknown'].includes(status) ? 'unverified' : 'cancelled', true)
    emit()
  }

  return {
    get state () { return state() },
    subscribe (listener: (state: CartState) => void) {
      listeners.add(listener)
      listener(state())
      return () => { listeners.delete(listener) }
    },
    nameOf,
    add (id: string, quantity = 1) {
      const product = products.get(id)
      const current = items.find(item => item.id === id)
      const total = (current?.quantity ?? 0) + quantity
      if (busy === 'checkout') return
      if (!product || !quantityOk(quantity) || !quantityOk(total) || (!current && items.length >= MAX_ITEMS)) {
        say(product ? 'quantity' : 'productGone', true)
        return emit()
      }
      return change(current ? items.map(item => item.id === id ? { id, quantity: total } : item) : [...items, { id, quantity }], 'added', id)
    },
    set (id: string, quantity: number) {
      if (busy === 'checkout' || !items.some(item => item.id === id)) return
      if (!quantityOk(quantity)) {
        say('quantity', true)
        return emit()
      }
      return change(items.map(item => item.id === id ? { id, quantity } : item), 'updated', id)
    },
    remove (id: string) {
      if (busy === 'checkout' || !items.some(item => item.id === id)) return
      return change(items.filter(item => item.id !== id), 'removed', id)
    },
    // Null: the buyer is editing it, so the total shown is no longer valid.
    setDestination (next: Destination | null) {
      if (busy === 'checkout') return
      if (next?.country === destination?.country && next?.postalCode === destination?.postalCode && (quote || busy === 'quote')) return
      destination = next
      turn++
      busy = ''
      quote = null
      askForQuote = false
      if (next) return calculate()
      emit()
    },
    // Null: no company, or its tax ID is being edited. The price may depend on it, so it is calculated again.
    setCompany (next: Company | null) {
      if (busy === 'checkout') return
      const same = next?.taxId === company?.taxId
      company = next
      if (same) return emit()
      turn++
      busy = ''
      quote = null
      askForQuote = false
      if (destination && items.length) return calculate()
      emit()
    },
    pay,
    // What a form sends to ask for a quote: no prices, which are the server's.
    request: () => JSON.stringify({ items, ...destination }),
    comeBack,
    // Another tab changed the cart, or the browser brought this page back from memory.
    refresh () {
      if (busy === 'checkout') busy = ''
      const stored = readItems(read(CART_KEY))
      if (JSON.stringify(stored) !== JSON.stringify(items)) {
        items = stored
        quote = null
        askForQuote = false
        turn++
        busy = ''
      }
      say(null)
      emit()
    }
  }
}

export type Cart = ReturnType<typeof createCart>

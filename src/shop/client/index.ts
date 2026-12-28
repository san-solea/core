import type { Storefront } from './types.ts'
import { createCart } from './cart.ts'
import type { Cart, CartState, Line } from './cart.ts'
import { messagesFor } from './messages.ts'
import type { CartMessages } from './messages.ts'

export { createCart } from './cart.ts'
export type { Cart, CartState, Line } from './cart.ts'
export type { CartMessages } from './messages.ts'

export interface CartOptions {
  // Language of the texts and of the purchase; the page's by default.
  lang?: string
  messages?: Partial<CartMessages>
}

// Ties the cart to the site's own HTML through `data-shop-*` attributes. It brings no styles and creates no
// elements beyond copies of the line `<template>` (docs/tienda.md has the list).
export function initCart (storefront: Storefront, options: CartOptions = {}): Cart {
  const lang = options.lang || document.documentElement.lang || storefront.defaultLocale
  const text = messagesFor(lang, options.messages)
  const all = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll<T>(selector)]
  const fill = (message: string, values: Record<string, string> = {}) => message.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '')
  const format = new Intl.NumberFormat(lang, { style: 'currency', currency: storefront.currency })
  const money = (minor: number) => format.format(minor / 10 ** storefront.minorUnit)
  let storage: Storage | null = null
  try { storage = window.localStorage } catch {}
  const cart = createCart({
    storefront,
    locale: lang.slice(0, 2).toLowerCase(),
    storage,
    fetch: window.fetch.bind(window),
    go: url => location.assign(url),
    ...(navigator.locks ? { lock: <T>(work: () => Promise<T>) => navigator.locks.request('solea-shop-checkout', work) as Promise<T> } : {})
  })

  const dialog = document.querySelector<HTMLDialogElement>('dialog[data-shop-cart]')
  const open = () => { if (dialog && !dialog.open) dialog.showModal() }
  // Only when it changes: writing the same text again would make a screen reader repeat it.
  const write = (node: HTMLElement, value: string) => { if (node.textContent !== value) node.textContent = value }

  function drawLine (node: HTMLElement, line: Line) {
    const name = cart.nameOf(line.id) || text.unavailable
    const part = (key: string) => all(`[data-line="${key}"]`, node)
    const price = line.product?.priceMinor ?? null
    for (const target of part('name')) write(target, name)
    for (const target of part('unit')) write(target, price !== null ? money(price) : line.product ? text.onRequest : text.unavailable)
    for (const target of part('total')) write(target, price !== null ? money(price * line.quantity) : '')
    for (const target of part('quantity')) {
      if (target instanceof HTMLInputElement) {
        if (document.activeElement !== target || Number(target.value) !== line.quantity) target.value = String(line.quantity)
        target.setAttribute('aria-label', fill(text.quantityOf, { name }))
      } else write(target, String(line.quantity))
    }
    for (const [key, label, off] of [['less', text.less, line.quantity <= 1], ['more', text.more, line.quantity >= 10], ['remove', text.remove, false]] as const) {
      for (const target of part(key)) {
        target.setAttribute('aria-label', fill(label, { name }))
        // Not `disabled`: the keyboard would lose its place when the limit is reached.
        if (off) target.setAttribute('aria-disabled', 'true')
        else target.removeAttribute('aria-disabled')
      }
    }
  }

  // Lines are updated in place, so the focus stays where the buyer had it.
  function drawLines (list: HTMLElement, lines: Line[]) {
    const template = list.querySelector<HTMLTemplateElement>('template')
    if (!template) return
    const nodes = new Map(all('[data-shop-id]', list).map(node => [node.dataset.shopId!, node]))
    for (const [id, node] of nodes) if (!lines.some(line => line.id === id)) node.remove()
    for (const line of lines) {
      let node = nodes.get(line.id)
      if (!node) {
        node = template.content.firstElementChild!.cloneNode(true) as HTMLElement
        node.dataset.shopId = line.id
        list.append(node)
      }
      drawLine(node, line)
    }
  }

  // `data-shop-request` names the hidden field of the form inside. Filled when it is sent too: a form is emptied then.
  const fillRequests = () => {
    for (const node of all('[data-shop-request]')) {
      const input = [...node.querySelectorAll('input')].find(({ name }) => name === node.dataset.shopRequest)
      if (input) input.value = cart.state.lines.length ? cart.request() : ''
    }
  }
  const ticked = (selector: string) => all<HTMLInputElement>(selector).some(box => box.checked)

  function draw (state: CartState) {
    const { quote } = state
    const removed = quote?.removed_tax_minor ?? 0
    const values: Record<string, string> = {
      count: String(state.count),
      subtotal: quote ? money(quote.subtotal_minor) : state.subtotalMinor === null ? '—' : money(state.subtotalMinor),
      shipping: quote ? quote.shipping_minor ? money(quote.shipping_minor) : text.free : '—',
      'tax-label': removed ? text.taxRemoved : quote && quote.added_tax_minor > 0 ? text.tax : text.taxIncluded,
      tax: quote ? money(removed ? -removed : quote.tax_minor) : '—',
      total: quote ? money(quote.total_minor) : '—',
      status: state.notice ? fill(text[state.notice.key], state.notice.values) : ''
    }
    for (const node of all('[data-shop-text]')) write(node, values[node.dataset.shopText!] ?? '')
    const flags: Record<string, boolean> = {
      empty: !state.lines.length,
      filled: state.lines.length > 0,
      quoted: quote !== null,
      unquoted: quote === null && !state.askForQuote,
      ask: state.askForQuote,
      status: state.notice !== null,
      error: state.notice?.error === true,
      business: quote?.business === true,
      reminder: ticked('[data-shop-reminder]')
    }
    for (const node of all('[data-shop-if]')) node.hidden = !node.dataset.shopIf!.split(' ').some(name => flags[name])
    for (const list of all('[data-shop-lines]')) drawLines(list, state.lines)
    for (const button of all('[data-shop-pay]')) button.setAttribute('aria-busy', String(state.busy === 'checkout'))
    fillRequests()
    for (const node of all('[data-shop-text="status"]')) node.toggleAttribute('data-error', state.notice?.error === true)
  }

  const visible = (selector: string) => all(selector).find(node => node.getClientRects().length)
  const destinationOf = (form: HTMLFormElement) => {
    const data = new FormData(form)
    const country = String(data.get('country') ?? '')
    const postalCode = String(data.get('postalCode') ?? '').trim()
    return country && postalCode ? { country, postalCode } : null
  }
  // The company of the form that was touched last; the others copy it.
  const companyOf = (form: HTMLElement) => {
    const value = (name: string) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)?.value ?? ''
    const taxId = value('taxId').trim()
    return taxId ? { taxId, name: value('fiscalName').trim(), address: value('fiscalAddress').split('\n').map(line => line.trim()).filter(Boolean).slice(0, 6) } : null
  }
  const mark = (selector: string, wrong: boolean) => { for (const input of all(selector)) if (wrong) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid') }
  const markPostal = (wrong: boolean) => mark('[data-shop-destination] [name="postalCode"]', wrong)
  const markTaxId = (wrong: boolean) => mark('[data-shop-company] [name="taxId"]', wrong)

  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null
    const button = target?.closest<HTMLElement>('[data-shop-add], [data-shop-open], [data-shop-close], [data-shop-pay], [data-line]')
    if (!button || button.getAttribute('aria-disabled') === 'true') return
    const { shopAdd: id } = button.dataset
    if (id !== undefined) {
      const input = button.closest('form')?.querySelector<HTMLInputElement>('[data-shop-quantity]')
      event.preventDefault()
      void cart.add(id, input ? Number(input.value) : 1)
      return open()
    }
    if ('shopOpen' in button.dataset) {
      if (!dialog) return
      event.preventDefault()
      return open()
    }
    if ('shopClose' in button.dataset) return dialog?.close()
    if ('shopPay' in button.dataset) {
      void cart.pay({
        termsAccepted: ticked('[data-shop-terms]'),
        invoiceRequested: ticked('[data-shop-invoice]'),
        faceInvoice: ticked('[data-shop-face]'),
        reminderEmail: ticked('[data-shop-reminder]') ? all<HTMLInputElement>('[data-shop-reminder-email]')[0]?.value.trim() ?? '' : null,
        promotions: ticked('[data-shop-promotions]')
      }).then(problem => {
        if (problem === 'termsRequired') visible('[data-shop-terms]')?.focus()
        if (problem === 'reminderEmail') visible('[data-shop-reminder-email]')?.focus()
        if (problem === 'companyMissing') (visible(`[data-shop-company] [name="${cart.state.company?.name ? 'fiscalAddress' : 'fiscalName'}"]`))?.focus()
        if (problem === 'taxId') visible('[data-shop-company] [name="taxId"]')?.focus()
        if (problem === 'destinationMissing') visible('[data-shop-destination] [name="postalCode"]')?.focus()
      })
      return
    }
    const line = button.closest<HTMLElement>('[data-shop-id]')
    const item = cart.state.lines.find(entry => entry.id === line?.dataset.shopId)
    if (!line || !item) return
    if (button.dataset.line === 'more') void cart.set(item.id, item.quantity + 1)
    if (button.dataset.line === 'less') void cart.set(item.id, item.quantity - 1)
    if (button.dataset.line === 'remove') {
      const next = (line.nextElementSibling ?? line.previousElementSibling)?.querySelector<HTMLElement>('[data-line="remove"]')
      void cart.remove(item.id)
      // The button has gone: the focus goes to the next line, or to what an empty cart shows.
      ;(next ?? visible('[data-shop-if~="empty"] a, [data-shop-if~="empty"] button') ?? visible('[data-shop-close]'))?.focus()
    }
  })

  document.addEventListener('change', event => {
    const { target } = event
    if (target instanceof HTMLInputElement && target.dataset.line === 'quantity') {
      const id = target.closest<HTMLElement>('[data-shop-id]')?.dataset.shopId
      if (id) void cart.set(id, Number(target.value))
      // A refused value goes back to the one in the cart.
      const kept = cart.state.lines.find(line => line.id === id)
      if (kept) target.value = String(kept.quantity)
      return
    }
    // Several copies of the box (drawer and page) are one.
    for (const kind of ['[data-shop-terms]', '[data-shop-invoice]', '[data-shop-face]', '[data-shop-reminder]', '[data-shop-promotions]']) {
      if (!(target instanceof HTMLInputElement) || !target.matches(kind)) continue
      for (const box of all<HTMLInputElement>(kind)) box.checked = target.checked
      if (kind === '[data-shop-reminder]') draw(cart.state)
      return
    }
    if (target instanceof HTMLInputElement && target.matches('[data-shop-reminder-email]')) {
      for (const other of all<HTMLInputElement>('[data-shop-reminder-email]')) other.value = target.value
      return
    }
    const company = target instanceof HTMLElement ? target.closest<HTMLElement>('[data-shop-company]') : null
    if (company && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      for (const other of all<HTMLInputElement | HTMLTextAreaElement>(`[data-shop-company] [name="${CSS.escape(target.name)}"]`)) other.value = target.value
      void cart.setCompany(companyOf(company))
      return
    }
    const form = target instanceof HTMLElement ? target.closest<HTMLFormElement>('form[data-shop-destination]') : null
    const destination = form && destinationOf(form)
    if (destination) void cart.setDestination(destination)
  })

  // While the place is being edited, the total shown is of another one.
  document.addEventListener('input', event => {
    if (event.target instanceof HTMLElement && event.target.closest('form[data-shop-destination]')) {
      markPostal(false)
      if (cart.state.quote || cart.state.askForQuote) void cart.setDestination(null)
    }
    if (event.target instanceof HTMLInputElement && event.target.name === 'taxId' && event.target.closest('[data-shop-company]')) markTaxId(false)
  })

  document.addEventListener('submit', fillRequests, true)
  document.addEventListener('submit', event => {
    const form = event.target
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-shop-destination]')) return
    event.preventDefault()
    const destination = destinationOf(form)
    if (destination) void cart.setDestination(destination)
    else form.querySelector<HTMLElement>('[name="postalCode"]')?.focus()
  })

  window.addEventListener('storage', event => { if (event.key === null || event.key.startsWith('solea-shop-cart')) cart.refresh() })
  // Back from Stripe with the browser's arrow: the page returns as it was, still «preparing».
  window.addEventListener('pageshow', event => { if (event.persisted) cart.refresh() })

  cart.subscribe(state => {
    draw(state)
    if (state.notice?.key === 'postalCode') markPostal(true)
    if (state.notice?.key === 'taxId') markTaxId(true)
    mark('[data-shop-reminder-email]', state.notice?.key === 'reminderEmail')
  })

  const url = new URL(location.href)
  if (url.searchParams.has('commerce')) {
    const search = new URLSearchParams(url.search)
    for (const name of ['commerce', 'order_id', 'cart']) url.searchParams.delete(name)
    history.replaceState(history.state, '', url)
    void cart.comeBack(search)
    if (search.get('commerce') === 'cart') open()
  }
  return cart
}

import assert from 'node:assert/strict'
import { applyD1Migrations } from 'cloudflare:test'
import { env as bindings } from 'cloudflare:workers'
import { compileShop } from '../build.ts'
import { createShopServer } from '../server/index.ts'
import type { ShopDefinition } from '../index.ts'
import { makeStripeSignature } from '../server/signature.ts'
import type { Catalog, OrderRow, ShopEnv } from '../types.ts'

// Everything here is synthetic: rates, prices, addresses and keys.
export const ORIGIN = 'https://tienda.example'
export const PLAIN = '11111111-1111-4111-8111-111111111111'
export const SCARCE = '22222222-2222-4222-8222-222222222222'
export const HEAVY = '33333333-3333-4333-8333-333333333333'
export const QUOTE = '44444444-4444-4444-8444-444444444444'
export const MADRID = { country: 'ES', postalCode: '28001' }
export const SECRET = 'whsec_local_test_not_a_secret'

const IVA = { mode: 'inclusive', ratePercent: 21 } as const

export const definition: ShopDefinition = {
  currency: 'eur',
  version: '2026-12',
  legalVersion: 'v1',
  destinations: {
    ES: {
      tax: IVA,
      shipping: { amount: 6, tax: IVA },
      zones: [{
        name: 'canarias',
        postalPrefixes: ['35', '38'],
        tax: { mode: 'exempt', removeIncludedPercent: 21 },
        shipping: { tiers: [{ upToKg: 2, amount: 13 }, { upToKg: 10, amount: 46 }], tax: { mode: 'exempt' } }
      }]
    }
  }
}

export const products: Array<{ file: string, data: any }> = [
  { file: 'products/taza.md', data: { id: PLAIN, sku: 'TAZA-01', name: { es: 'Taza', en: 'Mug' }, price: 12.5, weightGrams: 400 } },
  { file: 'products/lamina.md', data: { id: SCARCE, sku: 'LAMINA-01', name: 'Lámina', price: 30, weightGrams: 200, stock: 2 } },
  { file: 'products/mesa.md', data: { id: HEAVY, sku: 'MESA-01', name: 'Mesa', price: 240, weightGrams: 12000 } },
  { file: 'products/mural.md', data: { id: QUOTE, sku: 'MURAL-01', name: 'Mural', quoteOnly: true } }
]

export function catalogWith (shop: Partial<ShopDefinition> = {}, items = products): Catalog {
  return compileShop({ shop: { ...definition, ...shop }, products: items, origin: ORIGIN, defaultLocale: 'es' })
}

export function shopEnv (overrides: Partial<ShopEnv> = {}): ShopEnv {
  return {
    COMMERCE_DB: bindings.COMMERCE_DB,
    COMMERCE_ENV: 'test',
    COMMERCE_CHECKOUT_APPROVED: 'true',
    COMMERCE_RATE_LIMIT_SALT: 's'.repeat(32),
    STRIPE_SECRET_KEY: 'rk_test_local',
    STRIPE_WEBHOOK_SECRET: SECRET,
    ...overrides
  } as ShopEnv
}

export async function resetDatabase (): Promise<D1Database> {
  const db = bindings.COMMERCE_DB
  const { results } = await db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND type IN ('table', 'trigger')").all<{ type: string, name: string }>()
  // Children first: the tables reference `orders`.
  const order = (name: string) => ['invoices', 'outbox', 'quote_outbox', 'quote_links', 'quotes', 'refunds', 'orders', 'commerce_idempotency', 'inventory'].indexOf(name)
  for (const { name } of results.filter(row => row.type === 'trigger')) await db.exec(`DROP TRIGGER IF EXISTS "${name}"`)
  for (const { name } of results.filter(row => row.type === 'table').sort((a, b) => order(a.name) - order(b.name))) await db.exec(`DROP TABLE IF EXISTS "${name}"`)
  await applyD1Migrations(db, bindings.SHOP_MIGRATIONS, 'sansolea_shop_migrations')
  return db
}

// Stripe as the engine sees it: sessions by idempotency key, and the failures it can have.
export type StripeMode = 'ok' | 'down' | 'error' | 'reject' | 'cut' | 'busy' | 'unsent'
export interface FakeStripe {
  mode: StripeMode
  requests: Array<{ method: string, path: string, headers: Headers, form: URLSearchParams | null }>
  sessions: Map<string, any>
  refunds: any[]
  // Next refusal of a refund.
  refusal: { status: number, code: string, reading?: boolean } | null
  // Answers of other services (GitHub, the mail provider) in the tests that use them.
  others: Record<string, (request: Request) => Response | Promise<Response>>
  restore: () => void
}

export function fakeStripe (): FakeStripe {
  const real = globalThis.fetch
  const byKey = new Map<string, { body: string, id: string }>()
  const state: FakeStripe = { mode: 'ok', requests: [], sessions: new Map(), refunds: [], refusal: null, others: {}, restore: () => { globalThis.fetch = real } }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input as string, init as RequestInit)
    const url = new URL(request.url)
    if (Object.hasOwn(state.others, url.hostname)) return state.others[url.hostname](request)
    assert.equal(url.origin, 'https://api.stripe.com', 'the shop only talks to Stripe')
    const text = request.method === 'POST' ? await request.text() : ''
    const form = text ? new URLSearchParams(text) : null
    state.requests.push({ method: request.method, path: url.pathname, headers: request.headers, form })
    if (state.mode === 'down') throw new TypeError('network')
    if (state.mode === 'error') return Response.json({ error: { type: 'api_error' } }, { status: 500 })
    if (state.mode === 'reject') return Response.json({ error: { type: 'invalid_request_error', code: 'parameter_invalid_integer' } }, { status: 400 })
    if (state.mode === 'busy') return Response.json({ error: { code: 'idempotency_key_in_use' } }, { status: 409 })
    if (url.pathname === '/v1/checkout/sessions') {
      const key = request.headers.get('idempotency-key')!
      const known = byKey.get(key)
      if (known) {
        if (known.body !== text) return Response.json({ error: { type: 'idempotency_error' } }, { status: 400 })
        return Response.json(state.sessions.get(known.id))
      }
      const id = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`
      const amounts = [...form!].filter(([name]) => name.endsWith('[unit_amount]')).reduce((sum, [name, value]) => sum + Number(value) * Number(form!.get(name.replace('[price_data][unit_amount]', '[quantity]'))), 0)
      const session = {
        id,
        object: 'checkout.session',
        url: `https://checkout.stripe.com/c/pay/${id}`,
        status: 'open',
        payment_status: 'unpaid',
        payment_intent: null,
        created: Math.floor(Date.now() / 1000),
        expires_at: Number(form!.get('expires_at')),
        amount_total: amounts + Number(form!.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]') ?? 0),
        currency: form!.get('line_items[0][price_data][currency]'),
        livemode: false,
        client_reference_id: form!.get('client_reference_id'),
        metadata: { commerce_order_id: form!.get('metadata[commerce_order_id]'), purpose: 'order' }
      }
      byKey.set(key, { body: text, id })
      state.sessions.set(id, session)
      // The page exists but the answer never arrives.
      if (state.mode === 'cut') throw new TypeError('network')
      return Response.json(session)
    }
    if (url.pathname === '/v1/refunds') {
      if (request.method === 'GET' && !state.refusal?.reading) return Response.json({ object: 'list', data: state.refunds.filter(refund => refund.payment_intent === url.searchParams.get('payment_intent')) })
      if (state.mode === 'unsent') throw new TypeError('network')
      if (state.refusal) return Response.json({ error: { type: 'invalid_request_error', code: state.refusal.code } }, { status: state.refusal.status })
      const key = request.headers.get('idempotency-key')!
      let refund = state.refunds.find(entry => entry.key === key)
      if (!refund) {
        refund = { key, id: `re_${crypto.randomUUID().replaceAll('-', '')}`, object: 'refund', status: 'succeeded', amount: Number(form!.get('amount')), currency: 'eur', payment_intent: form!.get('payment_intent'), metadata: { commerce_refund: form!.get('metadata[commerce_refund]') } }
        state.refunds.push(refund)
      }
      if (state.mode === 'cut') throw new TypeError('network')
      return Response.json(refund)
    }
    const [, id, action] = /^\/v1\/checkout\/sessions\/(\w+?)(?:\/(expire))?$/.exec(url.pathname) ?? []
    const session = state.sessions.get(id ?? '')
    if (!session) return Response.json({ error: { code: 'resource_missing' } }, { status: 404 })
    if (action) {
      if (session.status !== 'open') return Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 })
      session.status = 'expired'
      session.url = null
    }
    return Response.json(session)
  }) as typeof fetch
  return state
}

export interface Answer { status: number, body: any, headers: Headers }

export function client (catalog: Catalog, env: ShopEnv = shopEnv()) {
  const server = createShopServer(catalog)
  const answer = async (response: Response): Promise<Answer> => ({ status: response.status, body: await response.json(), headers: response.headers })
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => answer(await server.fetch(new Request(`${ORIGIN}/api/commerce/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, 'cf-connecting-ip': '192.0.2.1', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  }), env))
  const quote = (items: unknown, destination: unknown = MADRID) => post('quote', { items, destination })
  // What the cart does: asks for the total and buys with it.
  const checkoutBody = async (items: unknown, destination: unknown = MADRID, extra: Record<string, unknown> = {}) => {
    const { status, body } = await quote(items, destination)
    assert.equal(status, 200, JSON.stringify(body))
    return { items, destination, quote: { policy_version: body.quote.policy_version, total_minor: body.quote.total_minor }, terms_accepted: true, ...extra }
  }
  const checkout = (body: unknown, key: string = crypto.randomUUID(), headers: Record<string, string> = {}) => post('checkout', body, { 'idempotency-key': key, ...headers })
  const buy = async (items: unknown = [{ id: PLAIN, quantity: 1 }], destination: unknown = MADRID, key?: string) => {
    const created = await checkout(await checkoutBody(items, destination), key)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    return { ...created, order: await orderRow(created.body.order_id), cookie: created.headers.get('set-cookie')!.split(';')[0] }
  }
  return {
    server,
    env,
    post,
    quote,
    checkoutBody,
    checkout,
    buy,
    status: async (orderId: string, cookie = '') => answer(await server.fetch(new Request(`${ORIGIN}/api/commerce/status/${orderId}`, { headers: cookie ? { cookie } : {} }), env)),
    webhook: async (event: unknown, { secret = SECRET, timestamp, raw = JSON.stringify(event), signature }: { secret?: string, timestamp?: number, raw?: string, signature?: string } = {}) => answer(await server.fetch(new Request(`${ORIGIN}/api/commerce/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature ?? await makeStripeSignature(raw, secret, timestamp) },
      body: raw
    }), env))
  }
}

export async function orderRow (id: string): Promise<OrderRow & Record<string, any>> {
  return (await bindings.COMMERCE_DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow & Record<string, any>>())!
}

// The tests buy in the test shop. This makes an order a real one, for what only happens in the live shop.
export async function asReal (orderId: string): Promise<void> {
  await bindings.COMMERCE_DB.exec('DROP TRIGGER IF EXISTS orders_snapshot_immutable')
  await bindings.COMMERCE_DB.prepare("UPDATE orders SET snapshot_json = json_remove(snapshot_json, '$.test') WHERE id = ?").bind(orderId).run()
}

export async function rows (sql: string, ...args: unknown[]): Promise<any[]> {
  return (await bindings.COMMERCE_DB.prepare(sql).bind(...args).all()).results
}

export const stateOf = async (id: string) => {
  const { payment_status: payment, fulfillment_status: fulfillment } = await orderRow(id)
  return `${payment}/${fulfillment}`
}
export const reservations = async (id: string) => (await rows('SELECT status, quantity FROM stock_reservations WHERE order_id = ? ORDER BY product_id', id)).map(row => `${row.status}:${row.quantity}`)
// Notices for the shop; the ones for the buyer have their own tests (orders.test.ts).
export const notices = async (id: string) => (await rows("SELECT event_type FROM outbox WHERE order_id = ? AND event_type LIKE 'payment.%' ORDER BY event_type", id)).map(row => row.event_type as string)

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`
const event = (type: string, object: any) => ({ id: id('evt'), object: 'event', type, created: Math.floor(Date.now() / 1000), livemode: false, data: { object } })

export interface SessionEventOptions { type?: string, paymentStatus?: string, postalCode?: string | null, country?: string, object?: Record<string, unknown> }

type Paid = Pick<OrderRow, 'id' | 'session_id' | 'amount_total_minor'>
export const intentOf = (order: Pick<OrderRow, 'id'>) => `pi_${order.id.replaceAll('-', '')}`

export function sessionEvent (order: Paid, { type = 'checkout.session.completed', paymentStatus = 'paid', postalCode = '28001', country = 'ES', object = {} }: SessionEventOptions = {}) {
  return event(type, {
    object: 'checkout.session',
    id: order.session_id,
    client_reference_id: order.id,
    metadata: { commerce_order_id: order.id, purpose: 'order' },
    payment_status: paymentStatus,
    payment_intent: intentOf(order),
    amount_total: order.amount_total_minor,
    currency: 'eur',
    customer_details: { email: 'compra@example.invalid', name: 'Persona Ficticia' },
    ...(postalCode === null ? {} : { collected_information: { shipping_details: { name: 'Persona Ficticia', address: { line1: 'Calle Inventada 1', city: 'Ciudad', country, postal_code: postalCode } } } }),
    ...object
  })
}

export function intentEvent (order: Paid, object: Record<string, unknown> = {}) {
  return event('payment_intent.succeeded', { object: 'payment_intent', id: intentOf(order), amount: order.amount_total_minor, amount_received: order.amount_total_minor, currency: 'eur', metadata: { commerce_order_id: order.id, purpose: 'order' }, ...object })
}

export function refundEvent (order: Paid, refunded: number, object: Record<string, unknown> = {}) {
  return event('charge.refunded', { object: 'charge', id: id('ch'), payment_intent: intentOf(order), amount: order.amount_total_minor, amount_refunded: refunded, currency: 'eur', metadata: { commerce_order_id: order.id, purpose: 'order' }, ...object })
}

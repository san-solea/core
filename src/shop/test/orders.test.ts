import assert from 'node:assert/strict'
import { applyD1Migrations } from 'cloudflare:test'
import { env as bindings } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { composeSiteWorker } from '../../astro/site-worker.ts'
import { ADMIN_TOKEN, manifest as formsManifest } from '../../server/forms/test/helpers.ts'
import { openSession } from '../../server/access/people.ts'
import type { Manifest } from '../../server/types.ts'
import type { ShopDefinition } from '../index.ts'
import { maintain } from '../server/maintenance.ts'
import { HELD, dispatchNotices } from '../server/notices.ts'
import { refundableLines } from '../server/refunds.ts'
import { makeStripeSignature } from '../server/signature.ts'
import type { OrderSnapshot, ShopEnv } from '../types.ts'
import { HEAVY, ORIGIN, PLAIN, SCARCE, asReal, catalogWith, client, fakeStripe, orderRow, products, refundEvent, reservations, resetDatabase, rows, sessionEvent, shopEnv, stateOf } from './helpers.ts'
import type { FakeStripe } from './helpers.ts'

const SHOP_TOKEN = 'local-commerce-admin-token-not-a-secret-01234567'
const GITHUB_TOKEN = `gho_${'a'.repeat(36)}`
const OWNER = 'tienda@example.test'
const db = bindings.COMMERCE_DB
const now = () => Math.floor(Date.now() / 1000)
const manifest: Manifest = { ...formsManifest, repo: 'acme/web', access: { branch: 'main', paths: ['src/content'], extensions: ['md'] } }

let stripe: FakeStripe
let mails: any[]
let mailAnswer: (body: any) => Response | Promise<Response>
let sessions: Record<'editor' | 'forms', string>

const sent = () => Response.json({ data: { succeeded: 1, failed: 0, email_id: `m${mails.length}` } })

beforeEach(async () => {
  await resetDatabase()
  await applyD1Migrations(bindings.FORMS_DB, bindings.MIGRATIONS)
  await bindings.FORMS_DB.batch(['admin_sessions', 'admin_people'].map(table => bindings.FORMS_DB.prepare(`DELETE FROM ${table}`)))
  sessions = {} as typeof sessions
  for (const role of ['editor', 'forms'] as const) {
    const person = { email: `${role}@example.test`, name: role, role }
    await bindings.FORMS_DB.prepare('INSERT INTO admin_people (email, name, role, created_at) VALUES (?, ?, ?, 1)').bind(person.email, person.name, role).run()
    sessions[role] = await openSession(bindings.FORMS_DB, person, Date.now())
  }
  mails = []
  mailAnswer = sent
  stripe = fakeStripe()
  stripe.others['api.smtp2go.com'] = async request => {
    const body = await request.json()
    mails.push(body)
    return mailAnswer(body)
  }
  stripe.others['api.github.com'] = () => Response.json({ permissions: { push: true } }, { headers: { 'x-oauth-scopes': 'repo' } })
})
afterEach(() => stripe.restore())

const mailEnv = (overrides: Partial<ShopEnv> = {}) => shopEnv({
  FORMS_DB: bindings.FORMS_DB,
  FORMS_ADMIN_TOKEN: ADMIN_TOKEN,
  COMMERCE_ADMIN_TOKEN: SHOP_TOKEN,
  COMMERCE_NOTIFY_TO: OWNER,
  COMMERCE_NOTIFY_ACCOUNT: 'avisos',
  MAIL_ACCOUNTS: JSON.stringify({ avisos: { provider: 'smtp2go', sender: 'web@example.test', secret: 'api-local-not-a-secret' } }),
  ...overrides
})

// The whole site, as it is published: the panel goes through `composeSiteWorker`.
function site (shop: Partial<ShopDefinition> = {}, env = mailEnv(), items = products) {
  const catalog = catalogWith(shop, items)
  const buyer = client(catalog, env)
  const worker = composeSiteWorker({ forms: manifest, shop: buyer.server }, () => new Response('site'))
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise) } } as unknown as ExecutionContext
  const settle = async () => { while (pending.length) await pending.shift() }
  const call = async (method: string, path: string, body?: unknown, { auth = `GitHub ${sessions.editor}`, origin = ORIGIN }: { auth?: string, origin?: string } = {}) => {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/commerce/admin/${path}`, {
      method,
      headers: { ...(auth ? { authorization: auth } : {}), ...(origin ? { origin } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }), env, ctx)
    const answer = { status: response.status, body: await response.json<any>() }
    await settle()
    return answer
  }
  const paid = async (items: unknown = [{ id: PLAIN, quantity: 1 }], options?: Parameters<typeof sessionEvent>[1]) => {
    const { order } = await buyer.buy(items)
    assert.equal((await buyer.webhook(sessionEvent(order, options))).status, 200)
    return order
  }
  // The shop calls its own address to send each mail in an invocation of its own.
  let turns = 0
  stripe.others['tienda.example'] = request => {
    turns++
    return worker.fetch(request, env, ctx)
  }
  const dispatch = (limit = 5, at = now()) => dispatchNotices({ env, db, catalog, now: () => at }, { limit })
  return { ...buyer, catalog, worker, ctx, settle, turns: () => turns, get: (path: string, options?: Parameters<typeof call>[3]) => call('GET', path, undefined, options), send: (path: string, body: unknown = {}, options?: Parameters<typeof call>[3]) => call('POST', path, body, options), paid, dispatch }
}

const outbox = async (id: string) => Object.fromEntries((await rows('SELECT event_type, status, last_error, next_attempt_at FROM outbox WHERE order_id = ? ORDER BY event_type', id)).map(row => [row.event_type, row.next_attempt_at === HELD && row.status === 'pending' ? `held:${row.last_error}` : row.last_error ? `${row.status}:${row.last_error}` : row.status]))
const free = async (shop: ReturnType<typeof site>, id: string) => (await shop.get('inventory')).body.products.find((product: any) => product.id === id)

describe('who enters', () => {
  test('GitHub and editors do everything; the forms role, its token and strangers nothing', async () => {
    const shop = site()
    const order = await shop.paid()
    const reads = ['orders', `orders/${order.id}`, 'export', 'inventory']
    const writes = [`orders/${order.id}/manufacture`, `orders/${order.id}/ship`, `orders/${order.id}/tracking`, `orders/${order.id}/review`, `orders/${order.id}/cancel`, `orders/${order.id}/documents`, `orders/${order.id}/refund`, `orders/${order.id}/notice`, `orders/${order.id}/sync`, 'inventory', 'reconcile', 'outbox/dispatch']
    for (const [auth, status, error] of [
      [`GitHub ${sessions.forms}`, 403, 'forbidden'],
      [`Bearer ${ADMIN_TOKEN}`, 403, 'forbidden'],
      ['Bearer another-token-of-some-length-0123456789', 401, 'unauthorized'],
      [`GitHub solea_${'x'.repeat(43)}`, 401, 'session_expired'],
      ['', 401, 'unauthorized']
    ] as const) {
      for (const path of reads) assert.deepEqual(await shop.get(path, { auth }), { status, body: { error } }, `${auth} ${path}`)
      for (const path of writes) assert.deepEqual(await shop.send(path, {}, { auth }), { status, body: { error } }, `${auth} ${path}`)
    }
    assert.equal(await stateOf(order.id), 'paid/ready')
    for (const auth of [`GitHub ${sessions.editor}`, `GitHub ${GITHUB_TOKEN}`]) for (const path of reads) assert.equal((await shop.get(path, { auth })).status, 200, path)
    assert.equal((await shop.send(`orders/${order.id}/manufacture`, {}, { auth: `GitHub ${GITHUB_TOKEN}` })).status, 200)
  })

  test('the automation token only reconciles and sends what is due', async () => {
    const shop = site()
    const order = await shop.paid()
    const auth = `Bearer ${SHOP_TOKEN}`
    for (const path of ['orders', `orders/${order.id}`, 'export', 'inventory']) assert.equal((await shop.get(path, { auth })).status, 403, path)
    for (const path of [`orders/${order.id}/manufacture`, `orders/${order.id}/refund`, 'inventory']) assert.equal((await shop.send(path, {}, { auth })).status, 403, path)
    // No browser: it names no origin.
    assert.equal((await shop.send('reconcile', {}, { auth, origin: '' })).status, 200)
    await db.prepare("UPDATE outbox SET next_attempt_at = ?, last_error = 'mail_unconfigured' WHERE event_type = 'buyer.confirmation'").bind(HELD).run()
    assert.deepEqual((await shop.send('outbox/dispatch', {}, { auth, origin: '' })).body, { released: 0, results: { sent: 1 }, due: 0 })
    assert.equal((await outbox(order.id))['buyer.confirmation'], 'held:mail_unconfigured')
    // The same value for both would open the shop with the token of the forms.
    const same = site({}, mailEnv({ COMMERCE_ADMIN_TOKEN: ADMIN_TOKEN }))
    assert.equal((await same.send('reconcile', {}, { auth: `Bearer ${ADMIN_TOKEN}` })).status, 403)
  })

  test('a change asked from another website is refused', async () => {
    const shop = site()
    const order = await shop.paid()
    for (const origin of ['https://otra.example', '']) assert.deepEqual(await shop.send(`orders/${order.id}/manufacture`, {}, { origin }), { status: 403, body: { error: 'origin_not_allowed' } })
    assert.equal(await stateOf(order.id), 'paid/ready')
  })

  test('without the site around it there is no panel', async () => {
    const shop = client(catalogWith(), mailEnv())
    assert.equal((await shop.post('admin/reconcile', {}, { authorization: `Bearer ${SHOP_TOKEN}` })).status, 503)
  })
})

describe('orders', () => {
  test('from the purchase to the shipment, each step once', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 2 }, { id: HEAVY, quantity: 1 }])
    const list = (await shop.get('orders')).body
    assert.equal(list.orders.length, 1)
    assert.deepEqual([list.orders[0].id, list.orders[0].buyer, list.orders[0].items, list.orders[0].country], [order.id, 'Persona Ficticia', '2 × Taza, 1 × Mesa', 'ES'])
    assert.deepEqual([list.counts, list.held, list.test, list.documents, list.stock], [{ ready: 1 }, { total: 0, doubtful: 0 }, true, false, true])
    const { order: detail } = (await shop.get(`orders/${order.id}`)).body
    assert.equal(detail.items.reduce((sum: number, item: any) => sum + item.total_minor, 0) + detail.shipping_minor, detail.total_minor)
    assert.equal(detail.delivery.address_line1, 'Calle Inventada 1')
    await db.prepare("UPDATE order_delivery_details SET administrative_area = 'BI' WHERE order_id = ?").bind(order.id).run()
    assert.equal((await shop.get(`orders/${order.id}`)).body.order.delivery.administrative_area, 'Vizcaya')

    assert.equal((await shop.send(`orders/${order.id}/manufacture`)).body.order.fulfillment_status, 'manufacturing')
    assert.deepEqual(await shop.send(`orders/${order.id}/manufacture`), { status: 409, body: { error: 'order_state_changed' } })
    const shipped = await Promise.all([1, 2].map(() => shop.send(`orders/${order.id}/ship`, { refunded_minor: 0, carrier: 'Correos', tracking: 'https://seguimiento.example/ABC' })))
    assert.deepEqual(shipped.map(answer => answer.status).sort(), [200, 409])
    assert.deepEqual((await rows('SELECT carrier, tracking FROM order_shipments')), [{ carrier: 'Correos', tracking: 'https://seguimiento.example/ABC' }])
    assert.equal(mails.filter(mail => mail.subject.includes('en camino')).length, 1)
    assert.equal((await shop.get('orders')).body.orders.length, 0)
    assert.equal((await shop.get('orders?view=shipped')).body.orders.length, 1)

    await shop.send(`orders/${order.id}/tracking`, { carrier: 'SEUR', tracking: 'XYZ' })
    assert.deepEqual((await shop.get(`orders/${order.id}`)).body.order.shipment.tracking, 'XYZ')
    assert.equal(mails.filter(mail => mail.subject.includes('en camino')).length, 1)
    assert.equal((await shop.get('orders?view=all&q=xyz')).body.orders.length, 1)
    for (const body of [{ tracking: 'a\nb' }, { carrier: 'x'.repeat(81) }, { tracking: 5 }]) assert.equal((await shop.send(`orders/${order.id}/tracking`, body)).body.error, 'invalid_shipment')
  })

  test('the list goes page by page and searches; strange requests are refused', async () => {
    const shop = site()
    const orders = []
    for (let index = 0; index < 5; index++) orders.push(await shop.paid())
    await db.prepare("UPDATE order_delivery_details SET buyer_name = 'Otra Ñandú' WHERE order_id = ?").bind(orders[2].id).run()
    const seen: string[] = []
    let cursor: string | null = ''
    while (cursor !== null) {
      const { body } = await shop.get(`orders?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
      seen.push(...body.orders.map((order: any) => order.id))
      cursor = body.cursor
    }
    assert.deepEqual([...seen].sort(), orders.map(order => order.id).sort())
    assert.deepEqual((await shop.get('orders?q=OTRA')).body.orders.map((order: any) => order.id), [orders[2].id])
    assert.equal((await shop.get(`orders?q=${encodeURIComponent('%'.repeat(90))}`)).body.orders.length, 0)
    assert.equal((await shop.get('orders?view=toString')).body.error, 'invalid_view')
    assert.equal((await shop.get('orders?cursor=1;drop')).body.error, 'invalid_cursor')
    assert.equal((await shop.get(`orders/${crypto.randomUUID()}`)).body.error, 'order_not_found')
    assert.equal((await shop.send(`orders/${orders[0].id}/constructor`)).body.error, 'not_found')
  })

  test('held for lack of units: it goes on only when there are', async () => {
    const shop = site()
    const { order } = await shop.buy([{ id: SCARCE, quantity: 2 }])
    await db.batch([db.prepare("UPDATE orders SET payment_status = 'expired' WHERE id = ?").bind(order.id), db.prepare("UPDATE stock_reservations SET status = 'expired' WHERE order_id = ?").bind(order.id)])
    const other = await shop.paid([{ id: SCARCE, quantity: 1 }])
    await shop.webhook(sessionEvent(order))
    assert.equal(await stateOf(order.id), 'paid/inventory_exception')
    assert.deepEqual(await shop.send(`orders/${order.id}/review`, { refunded_minor: 0 }), { status: 409, body: { error: 'out_of_stock' } })
    assert.equal((await shop.send('inventory', { product_id: SCARCE, available: 2, seen: 1 })).status, 200)
    assert.equal((await shop.send(`orders/${order.id}/review`, { refunded_minor: 0 })).body.order.fulfillment_status, 'ready')
    assert.deepEqual(await reservations(order.id), ['committed:2'])
    assert.deepEqual(await reservations(other.id), ['committed:1'])
    assert.equal((await free(shop, SCARCE)).available, 0)
    assert.equal((await shop.send(`orders/${order.id}/review`, { refunded_minor: 0 })).body.error, 'order_state_changed')
  })

  test('an address outside the zone waits for the shop', async () => {
    const shop = site()
    const order = await shop.paid([{ id: SCARCE, quantity: 1 }], { postalCode: '35001' })
    assert.equal(await stateOf(order.id), 'paid/inventory_exception')
    assert.equal((await shop.send(`orders/${order.id}/ship`, { refunded_minor: 0 })).body.error, 'order_state_changed')
    assert.equal((await shop.send(`orders/${order.id}/review`, { refunded_minor: 0 })).body.order.fulfillment_status, 'ready')
    assert.deepEqual(await reservations(order.id), ['committed:1'])
  })

  test('cancelling: an open page is closed, a paid order returns the money first', async () => {
    const shop = site()
    const { order } = await shop.buy([{ id: SCARCE, quantity: 2 }])
    assert.equal((await shop.send(`orders/${order.id}/cancel`)).body.order.payment_status, 'expired')
    assert.equal(stripe.sessions.get(order.session_id!).status, 'expired')
    assert.equal((await free(shop, SCARCE)).available, 2)

    const paid = await shop.paid([{ id: SCARCE, quantity: 1 }, { id: PLAIN, quantity: 1 }])
    assert.deepEqual(await shop.send(`orders/${paid.id}/cancel`), { status: 409, body: { error: 'refund_first' } })
    await shop.send(`orders/${paid.id}/refund`, { id: crypto.randomUUID(), refunded_minor: 0, amount_minor: 1250, items: [{ item: PLAIN, quantity: 1 }] })
    assert.equal((await shop.send(`orders/${paid.id}/cancel`)).body.order.fulfillment_status, 'cancelled')
    assert.equal((await free(shop, SCARCE)).available, 2)

    // Paid while the panel was looking at it: it is not lost.
    const late = (await shop.buy()).order
    Object.assign(stripe.sessions.get(late.session_id!), { status: 'complete', payment_status: 'paid', payment_intent: 'pi_tarde', url: null })
    assert.equal((await shop.send(`orders/${late.id}/cancel`)).body.error, 'order_state_changed')
    assert.equal((await orderRow(late.id)).payment_status, 'paid')
  })

  test('documents sent by hand are marked, only in the shops that ask for it', async () => {
    assert.equal((await site().send(`orders/${(await site().paid()).id}/documents`, { sent: true })).status, 404)
    const shop = site({ documents: true })
    const order = await shop.paid()
    assert.ok((await shop.send(`orders/${order.id}/documents`, { sent: true })).body.order.documents_sent_at)
    assert.ok(!(await shop.get('orders?view=documents')).body.orders.some((row: any) => row.id === order.id))
    assert.equal((await shop.send(`orders/${order.id}/documents`, { sent: false })).body.order.documents_sent_at, null)
    assert.equal((await shop.send(`orders/${order.id}/documents`, {})).body.error, 'invalid_body')
  })

  test('the export has every line, and they add up to the order', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 3 }])
    await shop.send(`orders/${order.id}/refund`, { id: crypto.randomUUID(), refunded_minor: 0, amount_minor: 1250, items: [{ item: PLAIN, quantity: 1 }] })
    const { orders: [row], cursor } = (await shop.get('export?view=all')).body
    assert.equal(cursor, null)
    const totals = JSON.parse(row.totals)
    assert.equal(totals.lines[0].totalMinor + totals.shippingTotalMinor, row.amount_total_minor)
    assert.deepEqual(JSON.parse(row.refunded_items), [{ item: PLAIN, amount_minor: 1250 }])
  })
})

describe('stock', () => {
  test('what is written is what can be sold, and never over a sale of a moment ago', async () => {
    const shop = site()
    assert.deepEqual(await free(shop, SCARCE), { id: SCARCE, sku: 'LAMINA-01', name: 'Lámina', active: true, available: 2, held: 0 })
    assert.ok(!(await free(shop, PLAIN)), 'made to order has no units')
    await shop.paid([{ id: SCARCE, quantity: 1 }])
    assert.deepEqual(await shop.send('inventory', { product_id: SCARCE, available: 5, seen: 2 }), { status: 409, body: { error: 'inventory_changed' } })
    assert.equal((await shop.send('inventory', { product_id: SCARCE, available: 5, seen: 1 })).body.products[0].available, 5)
    assert.equal((await rows('SELECT on_hand FROM inventory'))[0].on_hand, 6)
    for (const available of [-1, 1.5, '3', null]) assert.equal((await shop.send('inventory', { product_id: SCARCE, available, seen: 5 })).body.error, 'invalid_quantity')
    assert.equal((await shop.send('inventory', { product_id: PLAIN, available: 5, seen: 0 })).body.error, 'product_unavailable')
  })

  test('it can be set before the first sale', async () => {
    const shop = site()
    assert.equal((await shop.send('inventory', { product_id: SCARCE, available: 0, seen: 2 })).status, 200)
    assert.equal((await shop.checkout(await shop.checkoutBody([{ id: SCARCE, quantity: 1 }]))).body.error, 'out_of_stock')
  })
})

describe('refunds', () => {
  const refund = (items: unknown, amount: number, refunded = 0, id: string = crypto.randomUUID()) => ({ id, refunded_minor: refunded, amount_minor: amount, items, reason: 'Prueba' })

  test('an item, pressed twice at once: one refund, its unit back and one mail', async () => {
    const shop = site()
    const order = await shop.paid([{ id: SCARCE, quantity: 2 }, { id: PLAIN, quantity: 1 }])
    const body = refund([{ item: SCARCE, quantity: 1 }], 3000)
    const answers = await Promise.all([shop.send(`orders/${order.id}/refund`, body), shop.send(`orders/${order.id}/refund`, body)])
    for (const answer of answers) assert.equal(answer.status, 200, JSON.stringify(answer.body))
    assert.equal((await shop.send(`orders/${order.id}/refund`, { id: body.id })).body.refund.status, 'done')
    assert.equal(stripe.refunds.length, 1)
    assert.equal(stripe.refunds[0].amount, 3000)
    const row = await orderRow(order.id)
    assert.deepEqual([row.refund_amount_minor, row.payment_status, row.fulfillment_status], [3000, 'partially_refunded', 'ready'])
    assert.deepEqual(await reservations(order.id), ['committed:1'])
    assert.deepEqual(await rows('SELECT item, quantity, amount_minor FROM refund_items'), [{ item: SCARCE, quantity: 1, amount_minor: 3000 }])
    // The event of Stripe arrives later and changes nothing.
    await shop.webhook(refundEvent(row, 3000))
    assert.equal(await stateOf(order.id), 'partially_refunded/ready')
    await shop.dispatch()
    assert.equal(mails.filter(mail => mail.subject.includes('devuelto')).length, 1)
    assert.equal((await outbox(order.id))['payment.partially_refunded'], 'delivered:skipped:own_refund')
    // It can still be prepared and sent, but not from a screen that shows the unit returned.
    assert.deepEqual(await shop.send(`orders/${order.id}/ship`, { refunded_minor: 0 }), { status: 409, body: { error: 'order_state_changed' } })
    assert.equal((await shop.send(`orders/${order.id}/ship`, { refunded_minor: 3000 })).status, 200)
  })

  test('two people refunding different things at once: one of them is told', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 2 }])
    const answers = await Promise.all([shop.send(`orders/${order.id}/refund`, refund([{ item: PLAIN, quantity: 1 }], 1250)), shop.send(`orders/${order.id}/refund`, refund('all', 3100))])
    assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409])
    assert.match(answers.find(answer => answer.status === 409)!.body.error, /^refund_(in_progress|state_changed)$/)
    assert.equal(stripe.refunds.length, 1)
  })

  test('unit by unit and the shipping: it adds up to the order, which ends cancelled', async () => {
    const shop = site({}, undefined, [{ file: 'products/tercio.md', data: { id: PLAIN, sku: 'TERCIO-01', name: 'Tercio', price: 3.33, weightGrams: 100 } }])
    const order = await shop.paid([{ id: PLAIN, quantity: 3 }])
    let refunded = 0
    for (const item of [PLAIN, 'shipping', PLAIN, PLAIN]) {
      const line = (await shop.get(`orders/${order.id}`)).body.order.refundable.find((entry: any) => entry.item === item)
      assert.equal((await shop.send(`orders/${order.id}/refund`, refund([{ item, quantity: 1 }], line.steps[0], refunded))).body.refund.status, 'done')
      refunded += line.steps[0]
    }
    assert.equal(refunded, order.amount_total_minor)
    assert.equal(await stateOf(order.id), 'refunded/cancelled')
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 1, refunded))).body.error, 'order_not_refundable')
  })

  test('cents that do not divide are spread without losing any', () => {
    const snapshot = { totals: { shippingTotalMinor: 0, lines: [{ productId: 'a', quantity: 3, totalMinor: 1000 }] } } as unknown as OrderSnapshot
    assert.deepEqual(refundableLines(snapshot, [])[0].steps, [333, 667, 1000])
    assert.deepEqual(refundableLines(snapshot, [{ item: 'a', quantity: 1 }])[0].steps, [334, 667])
  })

  test('an old screen, or an invented amount, returns nothing', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 2 }])
    const send = (body: unknown) => shop.send(`orders/${order.id}/refund`, body)
    for (const [body, error] of [
      [refund([{ item: PLAIN, quantity: 1 }], 1251), 'refund_state_changed'],
      [refund([{ item: PLAIN, quantity: 1 }], 1250, 100), 'refund_state_changed'],
      [refund([{ item: PLAIN, quantity: 3 }], 3750), 'refund_state_changed'],
      [refund([{ item: PLAIN, quantity: 1 }, { item: PLAIN, quantity: 1 }], 2500), 'invalid_refund'],
      [refund([{ item: SCARCE, quantity: 1 }], 3000), 'invalid_refund'],
      [refund([], 0), 'invalid_refund'],
      [{ ...refund('all', 3100), id: 'x' }, 'invalid_refund'],
      [{ id: crypto.randomUUID() }, 'refund_not_found']
    ] as const) assert.equal((await send(body)).body.error, error, JSON.stringify(body))
    assert.equal(stripe.refunds.length, 0)
    assert.equal((await rows('SELECT COUNT(*) AS n FROM refunds'))[0].n, 0)
    const { order: pending } = await shop.buy()
    assert.equal((await shop.send(`orders/${pending.id}/refund`, refund('all', 1850))).body.error, 'order_not_refundable')
  })

  test('money already returned that this base did not know of is not returned again', async () => {
    const shop = site()
    const order = await shop.paid()
    const { payment_intent_id: intent } = (await rows('SELECT payment_intent_id FROM orders WHERE id = ?', order.id))[0]
    stripe.refunds.push({ id: 're_refused', status: 'failed', amount: 200, payment_intent: intent }, { id: 're_elsewhere', status: 'succeeded', amount: 600, payment_intent: intent })
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 1850))).body.error, 'refund_state_changed')
    assert.equal(stripe.refunds.length, 2)
    assert.deepEqual(await rows('SELECT payment_status AS state, refund_amount_minor AS back FROM orders WHERE id = ?', order.id), [{ state: 'partially_refunded', back: 600 }])
    assert.equal((await rows('SELECT COUNT(*) AS n FROM refunds'))[0].n, 0)
    // With the new figure in sight, the rest goes back.
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 1250, 600))).body.refund.status, 'done')
    assert.equal(await stateOf(order.id), 'refunded/cancelled')
  })

  test('a key that may not even look into refunds says which permission is missing', async () => {
    const shop = site()
    const order = await shop.paid()
    for (const [status, error] of [[403, 'refund_permission_missing'], [404, 'refund_rejected']] as const) {
      stripe.refusal = { status, code: 'x', reading: true }
      const answer = await shop.send(`orders/${order.id}/refund`, refund('all', 1850))
      assert.deepEqual([answer.status, answer.body.error], [409, error])
    }
    stripe.refusal = null
    assert.equal((await rows('SELECT COUNT(*) AS n FROM refunds'))[0].n, 0)
  })

  test('Stripe does not say what was returned before: nothing is asked for', async () => {
    const shop = site()
    const order = await shop.paid()
    stripe.mode = 'down'
    assert.ok((await shop.send(`orders/${order.id}/refund`, refund('all', 1850))).status >= 500)
    stripe.mode = 'ok'
    assert.equal((await rows('SELECT COUNT(*) AS n FROM refunds'))[0].n, 0)
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 1850))).body.refund.status, 'done')
    assert.equal(stripe.refunds.length, 1)
  })

  test('Stripe did it but its answer was lost: pressing again does not repeat it', async () => {
    const shop = site()
    const order = await shop.paid()
    stripe.mode = 'cut'
    const body = refund('all', 1850)
    const lost = await shop.send(`orders/${order.id}/refund`, body)
    assert.deepEqual([lost.status, lost.body.refund.status, lost.body.order.payment_status], [200, 'requested', 'paid'])
    stripe.mode = 'ok'
    // Another one waits until that one is known.
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 1850))).body.error, 'refund_in_progress')
    assert.equal((await shop.send(`orders/${order.id}/ship`, { refunded_minor: 0 })).body.error, 'order_state_changed')
    assert.equal((await shop.send(`orders/${order.id}/refund`, { id: body.id })).body.refund.status, 'done')
    assert.equal(stripe.refunds.length, 1)
    assert.equal(await stateOf(order.id), 'refunded/cancelled')
  })

  test('nobody presses again: the periodic task finds out, both ways', async () => {
    const shop = site()
    const made = await shop.paid()
    const never = await shop.paid()
    stripe.mode = 'cut'
    await shop.send(`orders/${made.id}/refund`, refund('all', 1850))
    stripe.mode = 'unsent'
    await shop.send(`orders/${never.id}/refund`, refund('all', 1850))
    stripe.mode = 'ok'
    await maintain(shop.env, db, shop.catalog, now() + 60)
    assert.equal(await stateOf(made.id), 'paid/ready')
    await maintain(shop.env, db, shop.catalog, now() + 601)
    assert.equal(await stateOf(made.id), 'refunded/cancelled')
    assert.equal(await stateOf(never.id), 'paid/ready')
    assert.deepEqual((await rows('SELECT status, error FROM refunds WHERE order_id = ?', never.id)), [{ status: 'failed', error: 'refund_not_made' }])
    assert.equal(stripe.refunds.length, 1)
    // And it can be asked again.
    assert.equal((await shop.send(`orders/${never.id}/refund`, refund('all', 1850))).body.refund.status, 'done')
  })

  test('somebody presses again while the periodic task looks: it is not given for not made', async () => {
    const shop = site()
    const order = await shop.paid()
    const body = refund('all', 1850)
    stripe.mode = 'unsent'
    await shop.send(`orders/${order.id}/refund`, body)
    const fake = globalThis.fetch
    let pressed = false
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const list = await fake(input, init)
      // Stripe has answered «none»; before the task writes it, the same refund is asked for and its answer is lost.
      if (!pressed && String(input).includes('/refunds?')) {
        pressed = true
        stripe.mode = 'cut'
        await shop.send(`orders/${order.id}/refund`, { id: body.id })
        stripe.mode = 'ok'
      }
      return list
    }) as typeof fetch
    stripe.mode = 'ok'
    await maintain(shop.env, db, shop.catalog, now() + 601)
    assert.deepEqual([pressed, stripe.refunds.length], [true, 1])
    assert.deepEqual(await rows('SELECT status FROM refunds'), [{ status: 'requested' }])
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 1850))).body.error, 'refund_in_progress')
    assert.equal((await shop.send(`orders/${order.id}/refund`, { id: body.id })).body.refund.status, 'done')
    assert.equal(stripe.refunds.length, 1)
  })

  test('Stripe is still answering the same request: it stays open, not refused', async () => {
    const shop = site()
    const order = await shop.paid()
    const body = refund('all', 1850)
    stripe.refusal = { status: 409, code: 'idempotency_key_in_use' }
    assert.equal((await shop.send(`orders/${order.id}/refund`, body)).body.refund.status, 'requested')
    stripe.refusal = null
    assert.equal((await shop.send(`orders/${order.id}/refund`, { id: body.id })).body.refund.status, 'done')
  })

  test('Stripe refuses: it says why and nothing changes', async () => {
    const shop = site()
    const order = await shop.paid()
    for (const [status, code, error] of [[403, 'more_permissions_required', 'refund_permission_missing'], [400, 'charge_already_refunded', 'charge_already_refunded'], [400, 'balance_insufficient', 'balance_insufficient'], [404, 'resource_missing', 'refund_rejected']] as const) {
      stripe.refusal = { status, code }
      assert.deepEqual((await shop.send(`orders/${order.id}/refund`, refund('all', 1850))).body.refund.error, error)
    }
    assert.equal(await stateOf(order.id), 'paid/ready')
    assert.equal((await orderRow(order.id)).refund_amount_minor, 0)
  })

  test('part was returned from Stripe: the shop looks, and the rest is returned without items', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 2 }])
    await shop.webhook(refundEvent(order, 500))
    assert.equal(await stateOf(order.id), 'partially_refunded/inventory_exception')
    await shop.dispatch()
    const told = mails.filter(mail => mail.subject.includes('Reembolso parcial'))
    assert.equal(told.length, 1)
    assert.doesNotMatch(told[0].text_body + told[0].html_body, /Calle Inventada/)
    assert.equal((await shop.send(`orders/${order.id}/review`, { refunded_minor: 0 })).body.error, 'order_state_changed')
    assert.equal((await shop.send(`orders/${order.id}/refund`, refund('all', 2600, 500))).body.refund.status, 'done')
    assert.deepEqual(await rows('SELECT item, amount_minor FROM refund_items'), [{ item: 'unassigned', amount_minor: 2600 }])
    assert.equal(await stateOf(order.id), 'refunded/cancelled')
  })

  test('two refunds from Stripe: each mail tells its own amount', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 2 }])
    for (const total of [500, 1200]) await shop.webhook(refundEvent(order, total))
    await shop.dispatch()
    await shop.settle()
    const texts = mails.filter(mail => mail.subject.includes('devuelto')).map(mail => mail.text_body)
    assert.equal(texts.length, 2)
    for (const amount of ['5,00', '7,00']) assert.equal(texts.filter(text => text.includes(`Devuelto: ${amount}`)).length, 1, amount)
  })

  test('the event of Stripe before our own answer: the units go back once', async () => {
    const shop = site()
    const order = await shop.paid([{ id: SCARCE, quantity: 2 }])
    stripe.mode = 'cut'
    const body = refund([{ item: SCARCE, quantity: 1 }], 3000)
    await shop.send(`orders/${order.id}/refund`, body)
    stripe.mode = 'ok'
    await shop.webhook(refundEvent(order, 3000))
    assert.equal(await stateOf(order.id), 'partially_refunded/ready')
    await shop.send(`orders/${order.id}/refund`, { id: body.id })
    await shop.send(`orders/${order.id}/refund`, { id: body.id })
    assert.deepEqual(await reservations(order.id), ['committed:1'])
    assert.equal((await free(shop, SCARCE)).available, 1)
  })

  test('a shipped order keeps its units: what comes back is counted by hand', async () => {
    const shop = site()
    const order = await shop.paid([{ id: SCARCE, quantity: 1 }])
    await shop.send(`orders/${order.id}/ship`, { refunded_minor: 0 })
    await shop.send(`orders/${order.id}/refund`, refund('all', 3600))
    assert.equal(await stateOf(order.id), 'refunded/shipped')
    assert.equal((await free(shop, SCARCE)).available, 1)
  })
})

describe('notices', () => {
  test('a purchase tells the shop and the buyer, once each; in test, only the shop’s mailbox', async () => {
    const shop = site()
    const order = await shop.paid()
    assert.deepEqual(await shop.dispatch(), { sent: 2 })
    assert.deepEqual(await shop.dispatch(), {})
    assert.deepEqual(mails.map(mail => mail.to), [[OWNER], [OWNER]])
    assert.ok(mails.every(mail => mail.subject.startsWith('[Prueba] ')))
    const merchant = mails.find(mail => mail.subject.includes('Nuevo pedido'))
    assert.match(merchant.text_body, new RegExp(`${ORIGIN}/admin/orders/#${order.id}`))
    // By default it says who bought and where it goes, in both versions.
    for (const body of [merchant.text_body, merchant.html_body]) for (const value of ['Persona Ficticia', 'compra@example', 'Calle Inventada 1']) assert.ok(body.includes(value), value)
    const buyer = mails.find(mail => mail.subject.includes('Hemos recibido tu pedido'))
    assert.match(buyer.text_body, /Hola, Persona Ficticia:/)
    assert.match(buyer.text_body, /1 × Taza: 12,50\u00a0€/)
    assert.match(buyer.text_body, /Total: 18,50\u00a0€/)
    assert.ok(buyer.custom_headers.some((header: any) => header.header === 'Reply-To' && header.value === OWNER))
  })

  test('with `summary` the contact and the address do not leave the panel', async () => {
    const shop = site({ notices: { merchant: 'summary', buyer: false } })
    await shop.paid()
    await shop.dispatch()
    assert.equal(mails.length, 1)
    assert.match(mails[0].text_body, /están en el panel/)
    // The whole message: also without Reply-To.
    assert.doesNotMatch(JSON.stringify(mails[0]), /Calle Inventada|compra@example|Persona Ficticia/)
  })

  test('in the live shop the buyer receives theirs, in their language and with the texts of the project', async () => {
    const order = await site().paid()
    await asReal(order.id)
    const env = mailEnv({ COMMERCE_ENV: 'live', STRIPE_SECRET_KEY: 'rk_live_local' })
    const shop = site({ notices: { senderName: 'Tienda', texts: { shipped: { subject: { es: 'Va para {name}', '*': '{order}' }, intro: 'Hola {name} <b>\n\n**Llega** pronto: [web](https://tienda.example/)' } } } }, env)
    await db.prepare("UPDATE order_delivery_details SET buyer_name = '<i>Ana</i>'").run()
    await shop.dispatch()
    assert.deepEqual(mails.map(mail => mail.to[0]).sort(), ['compra@example.invalid', OWNER])
    assert.match(mails.find(mail => mail.to[0] === OWNER).text_body, /Calle Inventada 1/)
    assert.ok(mails.every(mail => !mail.subject.includes('[Prueba]') && mail.sender === '"Tienda" <web@example.test>'))
    await shop.send(`orders/${order.id}/ship`, { refunded_minor: 0, tracking: 'https://seguimiento.example/1' })
    const mail = mails.at(-1)
    assert.equal(mail.subject, 'Va para <i>Ana</i>')
    assert.match(mail.html_body, /<p>Hola &lt;i&gt;Ana&lt;\/i&gt; &lt;b&gt;<\/p><p><strong>Llega<\/strong> pronto: <a href="https:\/\/tienda.example\/">web<\/a><\/p>/)
    assert.match(mail.html_body, /<a href="https:\/\/seguimiento.example\/1">/)
  })

  test('the mail fails and is tried again, later each time', async () => {
    const shop = site({ notices: { buyer: false } })
    const order = await shop.paid()
    mailAnswer = () => new Response('{}', { status: 429 })
    assert.deepEqual(await shop.dispatch(), { retry: 1, skipped: 1 })
    assert.equal((await outbox(order.id))['payment.paid'], 'pending:smtp2go_rate_limited')
    assert.deepEqual(await shop.dispatch(), {}, 'not before its time')
    assert.deepEqual(await shop.dispatch(5, now() + 31), { retry: 1 })
    assert.deepEqual(await shop.dispatch(5, now() + 62), {})
    mailAnswer = sent
    assert.deepEqual(await shop.dispatch(5, now() + 95), { sent: 1 })
    assert.equal(mails.length, 3)
    assert.equal(new Set(mails.map(mail => mail.custom_headers[0].value)).size, 1)
    assert.deepEqual(await outbox(order.id), { 'buyer.confirmation': 'delivered:skipped:disabled', 'payment.paid': 'delivered' })
  })

  test('it stops insisting after twelve attempts and waits for a person', async () => {
    const shop = site({ notices: { buyer: false } })
    const order = await shop.paid()
    mailAnswer = () => new Response('{}', { status: 429 })
    for (let turn = 0; turn < 14; turn++) await shop.dispatch(5, now() + turn * 3601)
    assert.equal(mails.length, 12)
    assert.equal((await outbox(order.id))['payment.paid'], 'held:smtp2go_rate_limited')
    mailAnswer = sent
    assert.deepEqual((await shop.send('outbox/dispatch')).body, { released: 1, results: { sent: 1 }, due: 0 })
  })

  test('without a mail account or an address it is kept, never given for sent', async () => {
    for (const [change, error] of [
      [{ MAIL_ACCOUNTS: undefined, COMMERCE_NOTIFY_ACCOUNT: undefined }, 'mail_unconfigured'],
      [{ COMMERCE_NOTIFY_ACCOUNT: 'otra' }, 'mail_account_missing'],
      [{ COMMERCE_NOTIFY_TO: '' }, 'notify_to_missing']
    ] as const) {
      const shop = site({}, mailEnv(change as Partial<ShopEnv>))
      const order = await shop.paid()
      await shop.dispatch()
      assert.deepEqual(await outbox(order.id), { 'buyer.confirmation': `held:${error}`, 'payment.paid': `held:${error}` })
      assert.equal(mails.length, 0)
      assert.equal((await shop.get('orders')).body.held.total, 2)
      // Once fixed, one button lets them go.
      assert.deepEqual((await site().send('outbox/dispatch')).body, { released: 2, results: { sent: 1 }, due: 1 })
      assert.deepEqual((await site().send('outbox/dispatch')).body, { released: 0, results: { sent: 1 }, due: 0 })
      mails = []
    }
  })

  test('nobody knows whether it arrived: it is not repeated alone, and a person decides', async () => {
    const shop = site({ notices: { buyer: false } })
    const order = await shop.paid()
    mailAnswer = () => new Response('', { status: 502 })
    await shop.dispatch()
    assert.match((await outbox(order.id))['payment.paid'], /^held:maybe_sent:/)
    mailAnswer = sent
    assert.deepEqual((await shop.send('outbox/dispatch')).body, { released: 0, results: {}, due: 0 })
    assert.equal(mails.length, 1)
    const { notices } = (await shop.get(`orders/${order.id}`)).body.order
    const held = notices.find((notice: any) => notice.held)
    assert.equal((await shop.send(`orders/${order.id}/notice`, { event_key: held.event_key })).status, 200)
    assert.equal(mails.length, 2)
    assert.deepEqual(await shop.send(`orders/${order.id}/notice`, { event_key: held.event_key }), { status: 409, body: { error: 'notice_not_pending' } })
  })

  test('cut in the middle: before sending it goes again, after it waits', async () => {
    const shop = site()
    const order = await shop.paid()
    await db.batch([
      db.prepare("UPDATE outbox SET status = 'processing', claimed_at = ?, last_error = NULL WHERE event_type = 'payment.paid'").bind(now() - 400),
      db.prepare("UPDATE outbox SET status = 'processing', claimed_at = ?, last_error = 'sending' WHERE event_type = 'buyer.confirmation'").bind(now() - 400)
    ])
    assert.deepEqual(await shop.dispatch(), { sent: 1 })
    assert.deepEqual(await outbox(order.id), { 'buyer.confirmation': 'held:maybe_sent:interrupted', 'payment.paid': 'delivered' })
  })

  test('cut in the last one: the periodic task picks it up, with nothing else to send', async () => {
    const shop = site()
    await shop.paid()
    await shop.dispatch()
    await db.prepare("UPDATE outbox SET status = 'processing', claimed_at = ?, last_error = NULL WHERE event_type = 'payment.paid'").bind(now() - 400).run()
    await maintain(shop.env, db, shop.catalog)
    await shop.settle()
    assert.equal(mails.length, 3)
  })

  test('a notice of a new order that waited until it was closed is not sent', async () => {
    const shop = site()
    const order = await shop.paid()
    await db.prepare("UPDATE orders SET fulfillment_status = 'shipped' WHERE id = ?").bind(order.id).run()
    await shop.dispatch()
    assert.deepEqual(await outbox(order.id), { 'buyer.confirmation': 'delivered', 'payment.paid': 'delivered:skipped:outdated' })
  })

  test('two sending at once do not repeat a mail', async () => {
    const shop = site()
    for (let index = 0; index < 3; index++) await shop.paid()
    await Promise.all([shop.dispatch(), shop.dispatch(), shop.dispatch()])
    await shop.dispatch()
    assert.equal(mails.length, 6)
    assert.equal(new Set(mails.map(mail => mail.custom_headers[0].value)).size, 6)
  })

  test('the webhook answers Stripe and each mail goes in its own invocation; the cron sends what was left', async () => {
    const shop = site()
    const { order } = await shop.buy()
    const raw = JSON.stringify(sessionEvent(order))
    const deliver = async () => shop.worker.fetch(new Request(`${ORIGIN}/api/commerce/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': await makeStripeSignature(raw, shop.env.STRIPE_WEBHOOK_SECRET!) }, body: raw }), shop.env, shop.ctx)
    assert.equal((await deliver()).status, 200)
    await shop.settle()
    assert.deepEqual([mails.length, shop.turns()], [2, 2])
    await shop.paid()
    await maintain(shop.env, db, shop.catalog)
    await shop.settle()
    assert.deepEqual([mails.length, shop.turns()], [4, 4])
  })

  test('its own address does not reach it: one mail goes anyway, and nobody else can ask', async () => {
    const shop = site()
    await shop.paid()
    stripe.others['tienda.example'] = () => new Response('old site', { status: 404 })
    await maintain(shop.env, db, shop.catalog)
    assert.equal(mails.length, 1)
    for (const turn of ['', `0.${now()}.${'0'.repeat(64)}`]) assert.equal((await shop.post('notices', {}, { 'x-shop-turn': turn })).body.error, 'forbidden')
    assert.equal(mails.length, 1)
  })
})

test('when the time of an order passes, its address and its tracking are erased', async () => {
  const shop = site({ deliveryRetentionDays: 30 })
  const order = await shop.paid()
  await shop.send(`orders/${order.id}/ship`, { refunded_minor: 0, carrier: 'Correos', tracking: 'ABC123' })
  await maintain(shop.env, db, shop.catalog, now() + 31 * 86400)
  const { order: detail } = (await shop.get(`orders/${order.id}`)).body
  assert.deepEqual([detail.delivery, detail.shipment.tracking, detail.shipment.carrier], [null, null, 'Correos'])
  // Nor does looking at Stripe bring it back, nor can it be written again.
  assert.equal((await shop.send(`orders/${order.id}/tracking`, { tracking: 'ABC123' })).body.error, 'order_state_changed')
  assert.equal((await shop.send(`orders/${order.id}/sync`)).body.error, 'order_state_changed')
})

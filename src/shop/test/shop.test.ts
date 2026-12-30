import assert from 'node:assert/strict'
import { env as bindings } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { composeSiteWorker } from '../../astro/site-worker.ts'
import { manifest } from '../../server/forms/test/helpers.ts'
import { ORDER_MARGIN_SECONDS, expirePendingCheckouts } from '../server/orders.ts'
import { maintain } from '../server/maintenance.ts'
import { settleDueOrders } from '../server/settle.ts'
import { replayEvent } from '../server/webhook.ts'
import { STRIPE_VERSION } from '../server/stripe.ts'
import type { ShopDefinition } from '../index.ts'
import { HEAVY, MADRID, ORIGIN, PLAIN, QUOTE, SCARCE, catalogWith, client, definition, fakeStripe, intentEvent, intentOf, notices, orderRow, products, refundEvent, reservations, resetDatabase, rows, sessionEvent, shopEnv, stateOf } from './helpers.ts'
import type { FakeStripe } from './helpers.ts'

let stripe: FakeStripe
const RETAIN_30 = catalogWith({ deliveryRetentionDays: 30 })
const RETAIN_2192 = catalogWith({ deliveryRetentionDays: 2192 })
const now = () => Math.floor(Date.now() / 1000)
const count = async (table: string) => (await rows(`SELECT COUNT(*) AS n FROM ${table}`))[0].n
const onHand = async (id: string) => (await rows("SELECT on_hand - COALESCE((SELECT SUM(quantity) FROM stock_reservations WHERE product_id = inventory.product_id AND status IN ('held', 'committed')), 0) AS free FROM inventory WHERE product_id = ?", id))[0]?.free

beforeEach(async () => {
  await resetDatabase()
  stripe = fakeStripe()
})
afterEach(() => stripe.restore())

describe('quote', () => {
  test('the server calculates shipping, tax and total for each place', async () => {
    const shop = client(catalogWith())
    const madrid = await shop.quote([{ id: PLAIN, quantity: 2 }])
    assert.equal(madrid.status, 200)
    assert.deepEqual(madrid.body.quote, { policy_version: '2026-12', country: 'ES', currency: 'eur', subtotal_minor: 2500, shipping_minor: 600, tax_minor: 538, added_tax_minor: 0, total_minor: 3100 })
    // Canarias: without the 21 % and by weight.
    const islands = await shop.quote([{ id: PLAIN, quantity: 2 }], { country: 'ES', postalCode: '35001' })
    assert.deepEqual(islands.body.quote, { policy_version: '2026-12', country: 'ES', zone: 'canarias', currency: 'eur', subtotal_minor: 2500, shipping_minor: 1300, tax_minor: 0, added_tax_minor: 0, removed_tax_minor: 434, total_minor: 3366 })
    assert.equal(await count('orders'), 0)
  })

  test('manipulated product, price, quantity or destination is refused', async () => {
    const shop = client(catalogWith())
    const refused: Array<[unknown, unknown, string]> = [
      [[{ id: PLAIN, quantity: 1, price: 1 }], MADRID, 'invalid_cart_item'],
      [[{ id: PLAIN, quantity: 1, priceMinor: 1 }], MADRID, 'invalid_cart_item'],
      [[{ id: 'TAZA-01', quantity: 1 }], MADRID, 'invalid_product_id'],
      [[{ id: '99999999-9999-4999-8999-999999999999', quantity: 1 }], MADRID, 'product_unavailable'],
      [[{ id: PLAIN, quantity: 1 }, { id: PLAIN, quantity: 1 }], MADRID, 'invalid_product_id'],
      [[{ id: PLAIN, quantity: 0 }], MADRID, 'invalid_quantity'],
      [[{ id: PLAIN, quantity: -1 }], MADRID, 'invalid_quantity'],
      [[{ id: PLAIN, quantity: 1.5 }], MADRID, 'invalid_quantity'],
      [[{ id: PLAIN, quantity: 11 }], MADRID, 'invalid_quantity'],
      [[{ id: PLAIN, quantity: '1' }], MADRID, 'invalid_quantity'],
      [[], MADRID, 'invalid_cart'],
      [[{ id: QUOTE, quantity: 1 }], MADRID, 'quote_only'],
      [[{ id: PLAIN, quantity: 1 }], { country: 'ES', postalCode: '99999' }, 'invalid_postal_code'],
      [[{ id: PLAIN, quantity: 1 }], { country: 'FR', postalCode: '75001' }, 'destination_not_supported'],
      [[{ id: PLAIN, quantity: 1 }], { ...MADRID, zone: 'canarias' }, 'invalid_destination'],
      [[{ id: HEAVY, quantity: 1 }], { country: 'ES', postalCode: '35001' }, 'shipping_quote_required']
    ]
    for (const [items, destination, error] of refused) assert.equal((await shop.quote(items, destination)).body.error, error, JSON.stringify([items, destination]))
    assert.equal((await shop.post('quote', { items: [{ id: PLAIN, quantity: 1 }], destination: MADRID, total_minor: 1 })).body.error, 'invalid_cart')
    assert.equal((await shop.post('quote', '{')).body.error, 'invalid_json')
    assert.equal((await shop.post('quote', 'x'.repeat(5000))).status, 413)
    assert.equal((await shop.post('quote', {}, { 'content-type': 'text/plain' })).status, 415)
  })

  test('only from the shop itself, and only while it is open', async () => {
    const items = [{ id: PLAIN, quantity: 1 }]
    const shop = client(catalogWith())
    assert.equal((await shop.post('quote', { items, destination: MADRID }, { origin: 'https://otra.example' })).status, 403)
    assert.equal((await shop.server.fetch(new Request(`${ORIGIN}/api/commerce/quote`, { method: 'POST', body: '{}' }), shop.env)).status, 403)
    assert.equal((await shop.server.fetch(new Request(`${ORIGIN}/api/commerce/quote`), shop.env)).status, 405)
    assert.equal((await shop.server.fetch(new Request(`${ORIGIN}/api/commerce/nada`), shop.env)).status, 404)
    for (const closed of [
      { COMMERCE_CHECKOUT_APPROVED: undefined }, { COMMERCE_CHECKOUT_APPROVED: 'false' }, { COMMERCE_ENV: undefined }, { COMMERCE_ENV: 'live' },
      { STRIPE_SECRET_KEY: 'sk_live_x' }, { STRIPE_SECRET_KEY: undefined }, { STRIPE_WEBHOOK_SECRET: undefined }, { COMMERCE_PROVIDER: 'otro' }
    ]) {
      const { status, body } = await client(catalogWith(), shopEnv(closed)).quote(items)
      assert.deepEqual([status, body.error], [503, 'checkout_not_approved'], JSON.stringify(closed))
    }
  })
})

describe('checkout', () => {
  test('charges what was shown: the order, the page and the request to Stripe agree', async () => {
    const shop = client(catalogWith())
    const { status, body, headers, order } = await shop.buy([{ id: PLAIN, quantity: 2 }, { id: SCARCE, quantity: 1 }])
    assert.equal(status, 201)
    assert.equal(new URL(body.checkout_url).origin, 'https://checkout.stripe.com')
    assert.match(headers.get('set-cookie')!, /^__Secure-commerce-status-[0-9a-f-]{36}=[0-9a-f]{64}; Path=\/api\/commerce; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/)
    assert.equal(order.amount_total_minor, 2500 + 3000 + 600)
    assert.equal(`${order.payment_status}/${order.fulfillment_status}`, 'pending/awaiting_payment')
    const snapshot = JSON.parse(order.snapshot_json)
    assert.equal(snapshot.stockMode, 'mixed')
    assert.deepEqual(snapshot.items.map((item: any) => [item.sku, item.quantity, item.unitAmountMinor, item.tracked]), [['TAZA-01', 2, 1250, undefined], ['LAMINA-01', 1, 3000, true]])
    assert.equal(snapshot.terms.version, 'v1')
    assert.doesNotMatch(order.snapshot_json, /28001/, 'the postal code is not stored before paying')
    assert.deepEqual(await reservations(order.id), ['held:1'])
    assert.equal(await onHand(SCARCE), 1)

    const [{ headers: sent, form }] = stripe.requests
    assert.equal(sent.get('stripe-version'), STRIPE_VERSION)
    assert.equal(sent.get('idempotency-key'), `commerce_${order.id}`)
    assert.equal(form!.get('client_reference_id'), order.id)
    assert.equal(form!.get('metadata[commerce_order_id]'), order.id)
    assert.equal(form!.get('payment_intent_data[metadata][commerce_order_id]'), order.id)
    assert.equal(form!.get('success_url'), `${ORIGIN}/?commerce=success&order_id=${order.id}`)
    assert.equal(form!.get('cancel_url'), `${ORIGIN}/?commerce=cancel&order_id=${order.id}`)
    assert.equal(form!.get('shipping_address_collection[allowed_countries][0]'), 'ES')
    assert.equal(form!.get('line_items[0][price_data][product_data][name]'), 'Taza')
    assert.equal(form!.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '600')
    // The order outlives its page.
    assert.equal(order.expires_at, stripe.sessions.get(order.session_id!).expires_at + ORDER_MARGIN_SECONDS)
  })

  test('a manipulated or old total is told, never charged', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: PLAIN, quantity: 1 }])
    const cheap = await shop.checkout({ ...body, quote: { ...body.quote, total_minor: 1 } })
    assert.deepEqual([cheap.status, cheap.body.error, cheap.body.quote.total_minor], [409, 'quote_changed', 1850])
    // Quoted for Madrid, bought for Canarias.
    assert.equal((await shop.checkout({ ...body, destination: { country: 'ES', postalCode: '35001' } })).body.error, 'quote_changed')
    // The price or the rates changed after the quote.
    const dearer = products.map(product => product.data.id === PLAIN ? { ...product, data: { ...product.data, price: 15 } } : product)
    assert.equal((await client(catalogWith({}, dearer)).checkout(body)).body.quote.total_minor, 2100)
    assert.equal((await client(catalogWith({ version: '2027-01' })).checkout(body)).body.error, 'quote_changed')
    for (const wrong of [{ ...body, quote: undefined }, { ...body, quote: { total_minor: 1850 } }, { ...body, quote: { ...body.quote, total_minor: '1850' } }, { ...body, price: 1 }]) assert.equal((await shop.checkout(wrong)).status, 400)
    assert.equal(await count('orders'), 0)
    assert.equal(await count('commerce_idempotency'), 0)
    assert.equal(stripe.requests.length, 0)
  })

  test('the terms must be accepted, unless the shop has none', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: PLAIN, quantity: 1 }], MADRID, { terms_accepted: false })
    assert.equal((await shop.checkout(body)).body.error, 'terms_required')
    assert.equal((await client(catalogWith({ terms: false })).checkout(body)).status, 201)
  })

  test('two clicks at once and a retry are one order and one page', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: SCARCE, quantity: 1 }])
    const answers = await Promise.all([shop.checkout(body, 'clave-unica-1'), shop.checkout(body, 'clave-unica-1'), shop.checkout(body, 'clave-unica-1')])
    assert.ok(answers.every(answer => [200, 201].includes(answer.status)), JSON.stringify(answers.map(answer => answer.body)))
    assert.equal(new Set(answers.map(answer => answer.body.order_id)).size, 1)
    assert.equal(new Set(answers.map(answer => answer.body.checkout_url)).size, 1)
    assert.equal(new Set(answers.map(answer => answer.headers.get('set-cookie'))).size, 1, 'one buyer, one key')
    const again = await shop.checkout(body, 'clave-unica-1')
    assert.equal(again.status, 200)
    assert.equal(await count('orders'), 1)
    assert.equal(stripe.sessions.size, 1)
    assert.equal(await onHand(SCARCE), 1)
    // The same key does not buy something else.
    const other = await shop.checkout(await shop.checkoutBody([{ id: SCARCE, quantity: 2 }]), 'clave-unica-1')
    assert.deepEqual([other.status, other.body.error], [409, 'idempotency_conflict'])
    assert.equal((await shop.checkout(body, 'corta')).body.error, 'idempotency_key_required')
  })

  test('two buyers for the last unit: one buys it, the other is told', async () => {
    const shop = client(catalogWith())
    await shop.buy([{ id: SCARCE, quantity: 1 }])
    const body = await shop.checkoutBody([{ id: SCARCE, quantity: 1 }])
    const answers = await Promise.all([shop.checkout(body), shop.checkout(body)])
    assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 409])
    assert.equal(answers.find(answer => answer.status === 409)!.body.error, 'out_of_stock')
    assert.equal(await onHand(SCARCE), 0)
    assert.equal(await count('orders'), 2, 'the refused purchase leaves no order')
    assert.equal(stripe.sessions.size, 2, 'nor a page to pay in')
    // A product without stock control keeps selling.
    assert.equal((await shop.checkout(await shop.checkoutBody([{ id: PLAIN, quantity: 10 }]))).status, 201)
  })

  test('the units of the file only count the first time: then the database does', async () => {
    const shop = client(catalogWith())
    await shop.buy([{ id: SCARCE, quantity: 2 }])
    const restocked = client(catalogWith({}, products.map(product => product.data.id === SCARCE ? { ...product, data: { ...product.data, stock: 50 } } : product)))
    assert.equal((await restocked.checkout(await restocked.checkoutBody([{ id: SCARCE, quantity: 1 }]))).body.error, 'out_of_stock')
  })

  test('Stripe down: the order waits, and the same attempt recovers it', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: SCARCE, quantity: 1 }])
    for (const [mode, error] of [['down', 'payment_provider_unavailable'], ['error', 'payment_provider_unavailable'], ['busy', 'checkout_in_progress'], ['cut', 'payment_provider_unavailable']] as const) {
      stripe.mode = mode
      const failed = await shop.checkout(body, 'clave-corte-1')
      assert.equal(failed.body.error, error)
      assert.equal(failed.body.checkout_url, undefined)
    }
    assert.equal(await count('orders'), 1)
    stripe.mode = 'ok'
    const recovered = await shop.checkout(body, 'clave-corte-1')
    assert.equal(recovered.status, 201)
    assert.equal(stripe.sessions.size, 1, 'the page created before the cut is the one used')
    assert.equal(await count('orders'), 1)
    assert.deepEqual(await reservations(recovered.body.order_id), ['held:1'])
  })

  test('the first answer lost: the buyer key given with the error still opens the order', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: PLAIN, quantity: 1 }])
    stripe.mode = 'down'
    const cookie = (await shop.checkout(body, 'clave-corte-2')).headers.get('set-cookie')!.split(';')[0]
    stripe.mode = 'ok'
    const { body: created, headers } = await shop.checkout(body, 'clave-corte-2')
    assert.equal(headers.get('set-cookie')!.split(';')[0], cookie)
    assert.equal((await shop.status(created.order_id, cookie)).body.payment_status, 'pending')
    // Also when what was lost is the answer with the page.
    assert.equal((await shop.checkout(body, 'clave-corte-2')).headers.get('set-cookie')!.split(';')[0], cookie)
  })

  test('a retry never opens a page with a catalog or a zone that are no longer the ones of the attempt', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: PLAIN, quantity: 1 }])
    stripe.mode = 'down'
    await shop.checkout(body, 'clave-catalogo-1')
    stripe.mode = 'ok'
    const changed = client(catalogWith({}, products.map(product => product.data.id === PLAIN ? { ...product, data: { ...product.data, price: 15 } } : product)))
    assert.equal((await changed.checkout(body, 'clave-catalogo-1')).body.error, 'checkout_expired')
    assert.equal((await changed.checkout(body)).body.error, 'quote_changed')
    assert.equal(stripe.sessions.size, 0)
    // The page already handed out keeps its price until it closes.
    await shop.checkout(body, 'clave-catalogo-2')
    assert.equal((await changed.checkout(body, 'clave-catalogo-2')).status, 200)
    // Same country and same total, another zone.
    assert.equal((await shop.checkout({ ...body, destination: { country: 'ES', postalCode: '08001' } }, 'clave-catalogo-2')).status, 200)
    assert.equal((await shop.checkout({ ...body, destination: { country: 'ES', postalCode: '35001' } }, 'clave-catalogo-2')).body.error, 'idempotency_conflict')
  })

  test('Stripe refuses the request: the units go back at once', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: SCARCE, quantity: 2 }])
    stripe.mode = 'reject'
    assert.equal((await shop.checkout(body, 'clave-rechazo-1')).body.error, 'payment_provider_rejected')
    const [{ id }] = await rows('SELECT id FROM orders')
    assert.equal(await stateOf(id), 'failed/awaiting_payment')
    assert.equal(await onHand(SCARCE), 2)
    stripe.mode = 'ok'
    assert.equal((await shop.checkout(body, 'clave-rechazo-1')).body.error, 'checkout_expired')
    assert.equal((await shop.checkout(body)).status, 201)
  })

  test('too many attempts from one connection stop; without its salt the shop does not sell', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: PLAIN, quantity: 1 }])
    for (let attempt = 0; attempt < 20; attempt++) assert.equal((await shop.checkout({ ...body, terms_accepted: false })).status, 400)
    assert.equal((await shop.checkout(body)).status, 429)
    assert.equal((await shop.checkout(body)).status, 429)
    assert.equal((await rows('SELECT request_count AS n FROM rate_limits'))[0].n, 20, 'over the limit nothing else is written')
    assert.equal((await shop.checkout(body, undefined, { 'cf-connecting-ip': '192.0.2.2' })).status, 201)
    assert.equal((await client(catalogWith(), shopEnv({ COMMERCE_RATE_LIMIT_SALT: 'corta' })).checkout(body)).status, 503)
    assert.doesNotMatch(JSON.stringify(await rows('SELECT * FROM rate_limits')), /192\.0\.2/)
  })
})

describe('payment events', () => {
  test('a paid order is ready once, however many times it is told', async () => {
    const shop = client(catalogWith())
    const { order, cookie } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    const event = sessionEvent(order)
    const first = await shop.webhook(event)
    assert.deepEqual([first.status, first.body], [200, { received: true }])
    assert.deepEqual((await shop.webhook(event)).body, { received: true, duplicate: true })
    // Another event for the same payment, and both at the same time.
    await Promise.all([shop.webhook(sessionEvent(order)), shop.webhook(sessionEvent(order)), shop.webhook(intentEvent(order))])
    assert.equal(await stateOf(order.id), 'paid/ready')
    assert.deepEqual(await notices(order.id), ['payment.paid'])
    assert.deepEqual(await reservations(order.id), ['committed:1'])
    assert.equal(await onHand(SCARCE), 1)
    assert.equal(await count('orders'), 1)
    assert.equal((await rows('SELECT postal_code FROM order_delivery_details'))[0].postal_code, '28001')
    assert.deepEqual((await shop.status(order.id, cookie)).body, { order_id: order.id, payment_status: 'paid' })
  })

  test('the same event twice at once is applied once', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy()
    const event = sessionEvent(order)
    const answers = await Promise.all([shop.webhook(event), shop.webhook(event), shop.webhook(event)])
    assert.ok(answers.every(answer => answer.status === 200))
    assert.equal(answers.filter(answer => answer.body.duplicate).length, 2)
    assert.deepEqual(await notices(order.id), ['payment.paid'])
  })

  test('events out of order: a late «expired» or «failed» does not undo a payment, nor a payment a refund', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    await shop.webhook(sessionEvent(order))
    await shop.webhook(sessionEvent(order, { type: 'checkout.session.expired', paymentStatus: 'unpaid' }))
    await shop.webhook(sessionEvent(order, { type: 'checkout.session.async_payment_failed', paymentStatus: 'unpaid' }))
    assert.equal(await stateOf(order.id), 'paid/ready')
    assert.deepEqual(await reservations(order.id), ['committed:1'])
    await shop.webhook(refundEvent(order, order.amount_total_minor))
    await shop.webhook(refundEvent(order, 100))
    await shop.webhook(sessionEvent(order))
    assert.equal(await stateOf(order.id), 'refunded/cancelled')
    assert.equal((await orderRow(order.id)).refund_amount_minor, order.amount_total_minor)
    assert.deepEqual(await reservations(order.id), ['released:1'])

    const other = (await shop.buy()).order
    await shop.webhook(refundEvent(other, 500))
    await shop.webhook(sessionEvent(other))
    assert.equal(await stateOf(other.id), 'partially_refunded/inventory_exception')
  })

  test('paid after its units were given back: held for the shop, not sent', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    await shop.webhook(sessionEvent(order, { type: 'checkout.session.expired', paymentStatus: 'unpaid' }))
    assert.equal(await stateOf(order.id), 'expired/awaiting_payment')
    await shop.webhook(sessionEvent(order))
    assert.equal(await stateOf(order.id), 'paid/inventory_exception')
    assert.deepEqual(await notices(order.id), ['payment.inventory_exception'])
  })

  test('a false, old or altered signature changes nothing', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy()
    const event = sessionEvent(order)
    const raw = JSON.stringify(event)
    const genuine = client(catalogWith())
    for (const options of [
      { secret: 'whsec_otra' },
      { timestamp: now() - 301 },
      { timestamp: now() + 301 },
      { signature: '' },
      { signature: `t=${now()}` },
      { signature: `t=${now()},v1=${'0'.repeat(64)}` },
      { signature: `t=${now()},v0=${'0'.repeat(64)}` }
    ]) {
      const { status, body } = await shop.webhook(event, options)
      assert.deepEqual([status, body.error], [400, 'invalid_signature'], JSON.stringify(options))
    }
    // Signed bytes and sent bytes differ.
    const { makeStripeSignature } = await import('../server/signature.ts')
    const signature = await makeStripeSignature(raw, shop.env.STRIPE_WEBHOOK_SECRET!)
    assert.equal((await genuine.webhook(null, { raw: raw.replace('"paid"', '"paid" '), signature })).status, 400)
    assert.equal(await count('webhook_events'), 0)
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
  })

  test('an event of the other environment is refused', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy()
    const { status, body } = await shop.webhook({ ...sessionEvent(order), livemode: true })
    assert.deepEqual([status, body.error], [409, 'payment_environment_mismatch'])
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
  })

  test('another amount, currency, session or order is not this payment', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy()
    const other = (await shop.buy()).order
    for (const object of [
      { amount_total: 1 }, { amount_total: order.amount_total_minor + 1 }, { currency: 'usd' }, { id: 'cs_test_otra' }, { client_reference_id: null }
    ]) {
      const { status, body } = await shop.webhook(sessionEvent(order, { object }))
      assert.deepEqual([status, body.error], [409, 'payment_event_mismatch'], JSON.stringify(object))
    }
    // Two orders named in the same event: none.
    assert.equal((await shop.webhook(sessionEvent(order, { object: { client_reference_id: other.id } }))).status, 503)
    assert.equal((await shop.webhook(intentEvent(order, { amount_received: 1 }))).status, 409)
    assert.equal((await shop.webhook(refundEvent(order, 100, { amount: 1000 }))).status, 409)
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
    assert.equal(await stateOf(other.id), 'pending/awaiting_payment')
  })

  test('payments of the same account that are not the shop’s are ignored without a retry', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy()
    const foreign = [
      sessionEvent(order, { object: { metadata: {}, client_reference_id: null } }),
      sessionEvent(order, { object: { metadata: { commerce_order_id: order.id, purpose: 'booking' } } }),
      refundEvent({ ...order, id: crypto.randomUUID() }, 500, { metadata: {} }),
      sessionEvent({ ...order, id: crypto.randomUUID() }, { object: { metadata: { commerce_order_id: crypto.randomUUID(), purpose: 'order', commerce_shop: 'https://otra.example' } } }),
      { ...sessionEvent(order), type: 'customer.created' },
      { ...sessionEvent(order), type: 'payment_intent.payment_failed' }
    ]
    for (const event of foreign) assert.deepEqual((await shop.webhook(event)).body, { received: true, ignored: true }, event.type)
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
  })

  test('a payment abandoned: the page closes, the units go back and the attempt is over', async () => {
    const shop = client(catalogWith())
    const { order, cookie } = await shop.buy([{ id: SCARCE, quantity: 2 }], MADRID, 'clave-cancelada')
    assert.equal(await onHand(SCARCE), 0)
    assert.equal((await shop.post(`cancel/${order.id}`, {})).status, 404, 'only with the buyer key')
    assert.equal((await shop.post(`cancel/${order.id}`, {}, { cookie, origin: 'https://otra.example' })).status, 403)
    const cancelled = await shop.post(`cancel/${order.id}`, {}, { cookie })
    assert.deepEqual(cancelled.body, { order_id: order.id, payment_status: 'expired' })
    assert.equal(stripe.sessions.get(order.session_id!).status, 'expired')
    assert.equal(await onHand(SCARCE), 2)
    // Stripe's own event arrives later and changes nothing.
    await shop.webhook(sessionEvent(order, { type: 'checkout.session.expired', paymentStatus: 'unpaid' }))
    assert.equal(await stateOf(order.id), 'expired/awaiting_payment')
    const body = await shop.checkoutBody([{ id: SCARCE, quantity: 2 }])
    assert.equal((await shop.checkout(body, 'clave-cancelada')).body.error, 'checkout_expired')
    assert.equal((await shop.checkout(body)).status, 201)
  })

  test('cancelling a page that was paid meanwhile does not lose the payment', async () => {
    const shop = client(catalogWith())
    const { order, cookie } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    Object.assign(stripe.sessions.get(order.session_id!), { status: 'complete', payment_status: 'paid' })
    const event = sessionEvent(order)
    Object.assign(stripe.sessions.get(order.session_id!), { payment_intent: intentOf(order), collected_information: event.data.object.collected_information, customer_details: event.data.object.customer_details })
    // Stripe is asked, so the buyer knows at once that it is paid.
    assert.equal((await shop.post(`cancel/${order.id}`, {}, { cookie })).body.payment_status, 'paid')
    assert.deepEqual(await reservations(order.id), ['committed:1'])
    await shop.webhook(event)
    assert.equal(await stateOf(order.id), 'paid/ready')
    assert.deepEqual(await notices(order.id), ['payment.paid'])
  })

  test('unpaid pages expire by time and give their units back', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 2 }])
    assert.equal(await settleDueOrders(bindings.COMMERCE_DB, shop.env, order.expires_at - 1), 0)
    // The event never came and Stripe does not answer: the units wait.
    stripe.mode = 'down'
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, order.expires_at)
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
    stripe.mode = 'ok'
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, order.expires_at + 3600)
    assert.equal(await stateOf(order.id), 'expired/awaiting_payment')
    assert.equal(stripe.sessions.get(order.session_id!).status, 'expired')
    assert.equal(await onHand(SCARCE), 2)
  })

  test('an order whose page was never handed out expires by the clock alone', async () => {
    const shop = client(catalogWith())
    const body = await shop.checkoutBody([{ id: SCARCE, quantity: 2 }])
    stripe.mode = 'down'
    await shop.checkout(body)
    const [{ id, expires_at: expires }] = await rows('SELECT * FROM orders')
    assert.equal(await expirePendingCheckouts(bindings.COMMERCE_DB, expires - 1), 0)
    assert.equal(await expirePendingCheckouts(bindings.COMMERCE_DB, expires), 1)
    assert.equal(await stateOf(id), 'expired/awaiting_payment')
    assert.equal(await onHand(SCARCE), 2)
  })

  test('paid but without its event: the periodic task finds the payment instead of selling the units again', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 2 }])
    const { object } = sessionEvent(order).data
    Object.assign(stripe.sessions.get(order.session_id!), { status: 'complete', payment_status: 'paid', payment_intent: intentOf(order), collected_information: object.collected_information, customer_details: object.customer_details })
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, order.expires_at)
    assert.equal(await stateOf(order.id), 'paid/ready')
    assert.equal(await count('order_delivery_details'), 1)
    assert.equal(await onHand(SCARCE), 0)
    // Unknown to the account: the units wait, but not for ever.
    const lost = (await shop.buy()).order
    stripe.sessions.delete(lost.session_id!)
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, lost.expires_at)
    assert.equal(await stateOf(lost.id), 'pending/awaiting_payment')
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, lost.created_at + 15 * 86400)
    assert.equal(await stateOf(lost.id), 'expired/awaiting_payment')
    // Another payment than the one agreed is not applied.
    const other = (await shop.buy()).order
    Object.assign(stripe.sessions.get(other.session_id!), { status: 'complete', payment_status: 'paid', amount_total: 1 })
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, other.expires_at)
    assert.equal(await stateOf(other.id), 'pending/awaiting_payment')
  })

  test('a deferred payment keeps the units until it is confirmed', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    await shop.webhook(sessionEvent(order, { paymentStatus: 'unpaid' }))
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
    assert.equal(await settleDueOrders(bindings.COMMERCE_DB, shop.env, now() + 13 * 86400), 0)
    // Its deadline passes and Stripe still waits for the bank; long after, it no longer does.
    Object.assign(stripe.sessions.get(order.session_id!), { status: 'complete', payment_intent: intentOf(order) })
    await settleDueOrders(bindings.COMMERCE_DB, shop.env, order.expires_at)
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
    await shop.webhook(sessionEvent(order, { type: 'checkout.session.async_payment_succeeded', postalCode: null }))
    assert.equal(await stateOf(order.id), 'paid/ready')
    const failed = (await shop.buy([{ id: SCARCE, quantity: 1 }])).order
    await shop.webhook(sessionEvent(failed, { paymentStatus: 'unpaid' }))
    await shop.webhook(sessionEvent(failed, { type: 'checkout.session.async_payment_failed', paymentStatus: 'unpaid' }))
    assert.equal(await stateOf(failed.id), 'failed/awaiting_payment')
    assert.equal(await onHand(SCARCE), 1)
  })
})

describe('delivery address', () => {
  test('outside the place it was priced for, the order is held', async () => {
    const shop = client(catalogWith())
    const cases: Array<[typeof MADRID, string, string, string]> = [
      [MADRID, 'ES', '08001', 'paid/ready'],
      [MADRID, 'ES', ' 28 001 ', 'paid/ready'],
      [MADRID, 'ES', '35001', 'paid/inventory_exception'],
      [MADRID, 'ES', '3 5-001', 'paid/inventory_exception'],
      [MADRID, 'PT', '1000-001', 'paid/inventory_exception'],
      [MADRID, 'ES', '00000', 'paid/inventory_exception'],
      [{ country: 'ES', postalCode: '35001' }, 'ES', '38400', 'paid/ready'],
      [{ country: 'ES', postalCode: '35001' }, 'ES', '28001', 'paid/inventory_exception']
    ]
    for (const [quoted, country, postalCode, expected] of cases) {
      const { order } = await shop.buy([{ id: PLAIN, quantity: 1 }], quoted)
      await shop.webhook(sessionEvent(order, { country, postalCode }))
      assert.equal(await stateOf(order.id), expected, `${quoted.postalCode} → ${country} ${postalCode}`)
      assert.deepEqual(await notices(order.id), [expected === 'paid/ready' ? 'payment.paid' : 'payment.destination_review'])
    }
  })

  test('without an address it waits; when it arrives, it is checked', async () => {
    const shop = client(catalogWith())
    const good = (await shop.buy()).order
    await shop.webhook(intentEvent(good))
    assert.equal(await stateOf(good.id), 'paid/awaiting_payment')
    await shop.webhook(sessionEvent(good))
    assert.equal(await stateOf(good.id), 'paid/ready')
    assert.deepEqual(await notices(good.id), ['payment.awaiting_address', 'payment.paid'])
    const bad = (await shop.buy()).order
    await shop.webhook(intentEvent(bad))
    await shop.webhook(sessionEvent(bad, { postalCode: '35001' }))
    assert.equal(await stateOf(bad.id), 'paid/inventory_exception')
    assert.ok(!(await notices(bad.id)).includes('payment.paid'))
  })

  // D1 admits 100 parameters per query; each prefix used to be one.
  test('200 postal prefixes, inside and outside the zone', async () => {
    const prefixes = Array.from({ length: 200 }, (_, index) => String(35000 + index))
    const destinations: ShopDefinition['destinations'] = { ES: { ...definition.destinations.ES, zones: [{ ...definition.destinations.ES.zones![0], postalPrefixes: prefixes }] } }
    const shop = client(catalogWith({ destinations }))
    for (const [quoted, arrived, expected] of [['35199', '35000', 'paid/ready'], ['35000', '35200', 'paid/inventory_exception'], ['28001', '35199', 'paid/inventory_exception'], ['28001', '35200', 'paid/ready']]) {
      const { order } = await shop.buy([{ id: PLAIN, quantity: 1 }], { country: 'ES', postalCode: quoted })
      assert.equal((await shop.webhook(sessionEvent(order, { postalCode: arrived }))).status, 200)
      assert.equal(await stateOf(order.id), expected, `${quoted} → ${arrived}`)
    }
  })

  test('company and courier fields reach the order; strange ones do not', async () => {
    const shop = client(catalogWith({ taxId: true, phone: true, fields: ['recipient_phone', 'delivery_notes'] }))
    const { order } = await shop.buy()
    const { form } = stripe.requests[0]
    // The tax ID may change the price, so the cart asks for it and Stripe does not.
    assert.equal(form!.get('tax_id_collection[enabled]'), null)
    assert.equal(form!.get('phone_number_collection[enabled]'), 'true')
    assert.equal(form!.get('custom_fields[0][key]'), 'recipientphone')
    // An order made in SanSoul still brings it from Stripe.
    await shop.webhook(sessionEvent(order, { object: {
      customer_details: { email: 'compra@example.invalid', name: 'Persona', business_name: 'Empresa Ficticia SL', tax_ids: [{ type: 'es_cif', value: 'B00000000' }] },
      custom_fields: [{ key: 'recipientphone', type: 'text', text: { value: '+34 600 000 000' } }, { key: 'deliverynotes', type: 'text', text: { value: 'Portal verde,\ntimbre 2' } }, { key: 'otro', type: 'text', text: { value: 'x' } }]
    } }))
    const [details] = await rows('SELECT buyer_business_name, buyer_tax_id, buyer_tax_id_type, recipient_phone, delivery_notes FROM order_delivery_details')
    assert.deepEqual(details, { buyer_business_name: 'Empresa Ficticia SL', buyer_tax_id: 'B00000000', buyer_tax_id_type: 'es_cif', recipient_phone: '+34 600 000 000', delivery_notes: 'Portal verde, timbre 2' })
  })
})

describe('event before its order', () => {
  // The order is written before Stripe knows the page, so this needs a restored copy or another base; the
  // money is real all the same.
  async function early (postalCode = '28001') {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    const event = sessionEvent(order, { postalCode })
    Object.assign(stripe.sessions.get(order.session_id!), { status: 'complete', payment_status: 'paid', payment_intent: intentOf(order), collected_information: event.data.object.collected_information, customer_details: event.data.object.customer_details })
    const tables = ['orders', 'stock_reservations', 'order_status_capabilities']
    const saved = await Promise.all(tables.map(table => rows(`SELECT * FROM ${table}`)))
    const db = bindings.COMMERCE_DB
    const hide = () => db.batch([...tables].reverse().map(table => db.prepare(`DELETE FROM ${table}`)))
    const show = () => db.batch(tables.flatMap((table, index) => saved[index].map(row => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)))))
    return { shop, order, event, hide, show }
  }

  test('it is kept without personal data and applied with its address when the order appears', async () => {
    const { shop, order, event, hide, show } = await early()
    await hide()
    const first = await shop.webhook(event)
    assert.deepEqual([first.status, first.body.error], [503, 'order_not_found'])
    const [stored] = await rows('SELECT * FROM webhook_events')
    assert.equal(stored.status, 'unmatched')
    assert.doesNotMatch(JSON.stringify(stored), /28001|Calle|Persona|example\.invalid/)
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_2192)
    assert.equal((await rows('SELECT status FROM webhook_events'))[0].status, 'unmatched', 'still without order')
    await show()
    // Stripe does not answer: it waits for another turn instead of losing the address.
    stripe.mode = 'down'
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_2192)
    assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
    stripe.mode = 'ok'
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_2192)
    assert.equal(await stateOf(order.id), 'paid/ready')
    const [details] = await rows('SELECT postal_code, address_line1 FROM order_delivery_details')
    assert.deepEqual(details, { postal_code: '28001', address_line1: 'Calle Inventada 1' })
    assert.deepEqual((await rows('SELECT status, recovery_json FROM webhook_events'))[0], { status: 'processed', recovery_json: null })
    assert.deepEqual((await shop.webhook(event)).body, { received: true, duplicate: true })
    assert.deepEqual(await notices(order.id), ['payment.paid'])
  })

  test('Stripe’s own retry applies it too, and an address elsewhere is held', async () => {
    const { shop, order, event, hide, show } = await early('35001')
    await hide()
    assert.equal((await shop.webhook(event)).status, 503)
    await show()
    assert.deepEqual((await shop.webhook(event)).body, { received: true })
    assert.equal(await stateOf(order.id), 'paid/inventory_exception')
    assert.deepEqual(await notices(order.id), ['payment.destination_review'])
  })
})

test('an event kept in one environment is never applied in the other', async () => {
  const shop = client(catalogWith())
  const { order } = await shop.buy()
  const gone = { ...order, id: crypto.randomUUID() }
  assert.equal((await shop.webhook(sessionEvent(gone))).status, 503)
  const [row] = await rows('SELECT * FROM webhook_events')
  row.recovery_json = row.recovery_json.replaceAll(gone.id, order.id)
  assert.equal(await replayEvent(bindings.COMMERCE_DB, shopEnv({ COMMERCE_ENV: 'live' }), row, now()), false)
  assert.equal(await stateOf(order.id), 'pending/awaiting_payment')
})

describe('refunds and retention', () => {
  test('a full refund cancels what was not sent and returns its units; a partial one is for the shop to see', async () => {
    const shop = client(catalogWith())
    const { order } = await shop.buy([{ id: SCARCE, quantity: 1 }])
    await shop.webhook(sessionEvent(order))
    await shop.webhook(refundEvent(order, 500))
    assert.equal(await stateOf(order.id), 'partially_refunded/inventory_exception')
    assert.equal(await onHand(SCARCE), 1)
    // A charge without metadata is found by its payment.
    await shop.webhook(refundEvent(order, order.amount_total_minor, { metadata: {} }))
    assert.equal(await stateOf(order.id), 'refunded/cancelled')
    assert.equal(await onHand(SCARCE), 2)

    const sent = (await shop.buy([{ id: SCARCE, quantity: 1 }])).order
    await shop.webhook(sessionEvent(sent))
    await bindings.COMMERCE_DB.prepare("UPDATE orders SET fulfillment_status = 'shipped' WHERE id = ?").bind(sent.id).run()
    await shop.webhook(refundEvent(sent, sent.amount_total_minor))
    assert.equal(await stateOf(sent.id), 'refunded/shipped')
    assert.deepEqual(await reservations(sent.id), ['committed:1'])
  })

  test('addresses of finished orders are erased after their time; the order stays', async () => {
    const shop = client(catalogWith())
    const done = (await shop.buy()).order
    const open = (await shop.buy()).order
    for (const order of [done, open]) await shop.webhook(sessionEvent(order))
    await bindings.COMMERCE_DB.prepare("UPDATE orders SET fulfillment_status = 'shipped' WHERE id = ?").bind(done.id).run()
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, now() + 29 * 86400)
    assert.equal(await count('order_delivery_details'), 2)
    await maintain(shop.env, bindings.COMMERCE_DB, RETAIN_30, now() + 31 * 86400)
    assert.deepEqual((await rows('SELECT order_id FROM order_delivery_details')).map(row => row.order_id), [open.id])
    assert.equal(await count('orders'), 2)
  })
})

describe('buyer status', () => {
  test('only the browser that bought sees its order, and only its state', async () => {
    const shop = client(catalogWith())
    const mine = await shop.buy()
    const other = await shop.buy()
    assert.deepEqual((await shop.status(mine.order.id, mine.cookie)).body, { order_id: mine.order.id, payment_status: 'pending' })
    for (const cookie of ['', other.cookie, mine.cookie.replace(/=.*/, `=${'0'.repeat(64)}`), `${mine.cookie}; ${mine.cookie}`]) {
      assert.deepEqual([(await shop.status(mine.order.id, cookie)).status], [404])
    }
    assert.equal((await shop.status('no-es-un-pedido', mine.cookie)).status, 404)
    const [{ capability_hash: stored }] = await rows('SELECT capability_hash FROM order_status_capabilities WHERE order_id = ?', mine.order.id)
    assert.ok(!mine.cookie.includes(stored))
    // The shop closes: the orders already made keep working.
    const closed = client(catalogWith(), shopEnv({ COMMERCE_CHECKOUT_APPROVED: 'false' }))
    assert.equal((await closed.status(mine.order.id, mine.cookie)).status, 200)
    assert.equal((await closed.webhook(sessionEvent(mine.order))).status, 200)
    assert.equal((await closed.status(mine.order.id, mine.cookie)).body.payment_status, 'paid')
  })
})

describe('inside the site', () => {
  const ctx = { waitUntil () {}, passThroughOnException () {} } as unknown as ExecutionContext

  test('its route and its turn in the cron exist only in a site with a shop', async () => {
    const astro = async () => new Response('astro')
    const request = () => new Request(`${ORIGIN}/api/commerce/nada`)
    const without = composeSiteWorker({ forms: manifest }, astro)
    assert.equal(await (await without.fetch(request(), shopEnv(), ctx)).text(), 'astro')
    let turns = 0
    const shop = { ...client(catalogWith()).server, scheduled: async () => { turns++ } }
    const site = composeSiteWorker({ forms: manifest, shop }, astro)
    assert.equal((await site.fetch(request(), shopEnv(), ctx)).status, 404)
    // The forms fail (no database): the shop has its turn and the failure is still seen.
    await assert.rejects(site.scheduled({ scheduledTime: Date.now(), cron: '* * * * *' } as ScheduledController, shopEnv(), ctx))
    assert.equal(turns, 1)
  })

  test('without its database it says so and does not sell', async () => {
    const shop = client(catalogWith(), shopEnv({ COMMERCE_DB: undefined }))
    const { status, body } = await shop.checkout(await shop.checkoutBody([{ id: PLAIN, quantity: 1 }]))
    assert.deepEqual([status, body.error], [503, 'database_unavailable'])
  })
})

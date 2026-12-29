import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { storefrontOf } from '../build.ts'
import { ATTEMPT_KEY, CART_KEY, createCart, readItems } from '../client/cart.ts'
import type { CartDeps } from '../client/cart.ts'
import { errorMessage, messages, messagesFor } from '../client/messages.ts'
import type { Catalog } from '../types.ts'
import { HEAVY, MADRID, ORIGIN, PLAIN, QUOTE, SCARCE, catalogWith, client, fakeStripe, products, resetDatabase, rows, sessionEvent, orderRow, stateOf } from './helpers.ts'
import type { FakeStripe } from './helpers.ts'

let stripe: FakeStripe
beforeEach(async () => {
  await resetDatabase()
  stripe = fakeStripe()
})
afterEach(() => stripe.restore())

// A browser: its storage, its cookies and its way to the server. The server is the real one.
function browser (catalog: Catalog = catalogWith(), lock?: CartDeps['lock']) {
  const disk = new Map<string, string>()
  const cookies = new Map<string, string>()
  const net = { catalog, offline: false, calls: [] as string[], lose: false }
  const visits: string[] = []
  const send = async (path: string, init: RequestInit = {}) => {
    net.calls.push(path.replace(/^\/api\/commerce\//, '').replace(/[0-9a-f-]{36}/, 'ID'))
    if (net.offline) throw new TypeError('offline')
    const shop = client(net.catalog)
    const headers = new Headers(init.headers)
    headers.set('origin', ORIGIN)
    if (cookies.size) headers.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '))
    const response = await shop.server.fetch(new Request(`${ORIGIN}${path}`, { method: init.method, headers, body: init.body }), shop.env)
    const [cookie] = (response.headers.get('set-cookie') ?? '').split(';')
    if (cookie) cookies.set(cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1))
    if (net.lose) throw new TypeError('lost')
    return response
  }
  const storage = { getItem: (key: string) => disk.get(key) ?? null, setItem: (key: string, value: string) => { disk.set(key, value) }, removeItem: (key: string) => { disk.delete(key) } }
  // Each page load is a new cart over the same disk.
  const load = () => createCart({ storefront: storefrontOf(net.catalog), locale: 'es', storage, fetch: send as typeof fetch, go: url => { visits.push(url) }, wait: async () => {}, ...(lock ? { lock } : {}) })
  return { disk, net, visits, load }
}

const orders = async () => (await rows('SELECT id FROM orders ORDER BY created_at, rowid')).map(row => row.id as string)
const back = (result: string, orderId: string) => new URLSearchParams({ commerce: result, order_id: orderId })

describe('cart', () => {
  test('add, change and remove; the total follows the place', async () => {
    const { load, disk } = browser()
    const cart = load()
    await cart.add(PLAIN)
    await cart.add(PLAIN, 2)
    await cart.add(SCARCE)
    assert.deepEqual(cart.state.lines.map(line => [line.id, line.quantity]), [[PLAIN, 3], [SCARCE, 1]])
    assert.deepEqual([cart.state.count, cart.state.subtotalMinor, cart.state.quote], [4, 6750, null])
    assert.deepEqual(cart.state.notice, { key: 'added', error: false, values: { name: 'Lámina', n: '1' } })
    await cart.setDestination(MADRID)
    assert.equal(cart.state.quote!.total_minor, 7350)
    await cart.set(PLAIN, 1)
    assert.equal(cart.state.quote!.total_minor, 4850)
    assert.equal(cart.state.notice!.key, 'updated')
    await cart.remove(SCARCE)
    assert.equal(cart.state.quote!.total_minor, 1850)
    assert.deepEqual(load().state.lines.map(line => [line.id, line.quantity]), [[PLAIN, 1]], 'it survives the page')
    assert.doesNotMatch(JSON.stringify([...disk]), /28001/)
    await cart.remove(PLAIN)
    assert.equal(disk.has(CART_KEY), false)
  })

  test('limits, damaged storage and products that are gone', async () => {
    const { load, disk } = browser()
    const cart = load()
    for (const quantity of [0, 11, 1.5, Number.NaN]) {
      await cart.add(PLAIN, quantity)
      assert.deepEqual([cart.state.count, cart.state.notice!.key], [0, 'quantity'])
    }
    await cart.add(PLAIN, 6)
    await cart.add(PLAIN, 6)
    assert.equal(cart.state.count, 6)
    for (const text of ['', '{', 'null', '[]', '{"items":{}}', `{"items":[{"id":"${PLAIN}","quantity":99}]}`]) assert.deepEqual(readItems(text), [])
    disk.set(CART_KEY, JSON.stringify({ items: [{ id: 'retirado', quantity: 1 }, { id: PLAIN, quantity: 1 }] }))
    const other = load()
    assert.equal(other.state.subtotalMinor, null)
    assert.equal(other.state.lines[0].product, null)
    await other.remove('retirado')
    assert.equal(other.state.subtotalMinor, 1250)
  })

  test('what is not sold directly asks for a quote', async () => {
    const cart = browser().load()
    await cart.add(QUOTE)
    assert.equal(cart.state.subtotalMinor, null)
    await cart.setDestination(MADRID)
    assert.deepEqual([cart.state.askForQuote, cart.state.quote], [true, null])
    await cart.remove(QUOTE)
    await cart.add(HEAVY)
    assert.equal(cart.state.askForQuote, false)
    await cart.setDestination({ country: 'ES', postalCode: '35001' })
    assert.equal(cart.state.askForQuote, true)
    assert.equal(await cart.pay({ termsAccepted: true }), 'askForQuote')
    await cart.setDestination({ country: 'ES', postalCode: '99999' })
    assert.equal(cart.state.notice!.key, 'postalCode')
  })

  test('an answer about an older cart is dropped', async () => {
    const { load } = browser()
    const cart = load()
    await cart.add(PLAIN)
    await Promise.all([cart.setDestination(MADRID), cart.set(PLAIN, 2), cart.set(PLAIN, 5)])
    assert.equal(cart.state.quote!.subtotal_minor, 6250)
    assert.equal(cart.state.busy, '')
  })
})

describe('paying from the cart', () => {
  async function ready (id = SCARCE, web = browser()) {
    const cart = web.load()
    await cart.add(id)
    await cart.setDestination(MADRID)
    return { ...web, cart }
  }

  test('the box to receive the invoice travels with the purchase, and changing it is another attempt', async () => {
    const { load, visits } = browser(catalogWith({ seller: { name: 'Titular Ficticia', taxId: '00000000T', address: ['Calle Inventada 4'] }, invoices: { issuer: 'own', series: { simplified: 'WEB', simplifiedCredit: 'RWEB', full: 'FWEB', fullCredit: 'RFWEB' }, buyer: 'requested' } }))
    const cart = load()
    await cart.add(PLAIN)
    await cart.setDestination(MADRID)
    await cart.pay({ termsAccepted: true })
    const again = load()
    await again.setDestination(MADRID)
    await again.pay({ termsAccepted: true, invoiceRequested: true })
    const snapshots = await Promise.all((await orders()).map(async id => JSON.parse((await orderRow(id)).snapshot_json).invoiceRequested))
    assert.deepEqual(snapshots, [undefined, true])
    assert.equal(visits.length, 2)
  })

  test('needs a place, a total that was seen and the terms', async () => {
    const web = browser()
    const cart = web.load()
    await cart.add(PLAIN)
    assert.equal(await cart.pay({ termsAccepted: true }), 'destinationMissing')
    await cart.setDestination(MADRID)
    assert.equal(await cart.pay({ termsAccepted: false }), 'termsRequired')
    assert.deepEqual(web.visits, [])
    await cart.pay({ termsAccepted: true })
    assert.match(web.visits[0], /^https:\/\/checkout\.stripe\.com\//)
  })

  test('two clicks are one order', async () => {
    const { cart, visits } = await ready()
    await Promise.all([cart.pay({ termsAccepted: true }), cart.pay({ termsAccepted: true })])
    assert.equal(visits.length, 1)
    assert.equal((await orders()).length, 1)
  })

  test('paid: the thank-you empties the cart, even if the event is slow', async () => {
    const { cart, load, disk } = await ready()
    await cart.pay({ termsAccepted: true })
    const [id] = await orders()
    const page = load()
    const waiting = page.comeBack(back('success', id))
    assert.equal(page.state.notice!.key, 'checking')
    await client(catalogWith()).webhook(sessionEvent(await orderRow(id)))
    await waiting
    assert.deepEqual([page.state.notice!.key, page.state.count], ['paid', 0])
    assert.deepEqual([...disk], [])
  })

  test('the event does not arrive: it says so and keeps the cart, without inviting to pay again', async () => {
    const { cart, load } = await ready()
    await cart.pay({ termsAccepted: true })
    const page = load()
    await page.comeBack(back('success', (await orders())[0]))
    assert.deepEqual([page.state.notice!.key, page.state.count], ['pending', 1])
  })

  test('cancelled: the units go back, the cart stays and the next purchase is a new one', async () => {
    const { cart, load, visits } = await ready()
    await cart.pay({ termsAccepted: true })
    const [first] = await orders()
    const page = load()
    await page.comeBack(back('cancel', first))
    assert.deepEqual([page.state.notice!.key, page.state.count], ['cancelled', 1])
    assert.equal(await stateOf(first), 'expired/awaiting_payment')
    await page.setDestination(MADRID)
    await page.pay({ termsAccepted: true })
    assert.equal(visits.length, 2)
    assert.equal((await orders()).length, 2)
  })

  test('back with the browser’s arrow: the same purchase uses the same page; another one closes it first', async () => {
    const { cart, load, visits } = await ready()
    await cart.pay({ termsAccepted: true })
    const same = load()
    await same.setDestination(MADRID)
    await same.pay({ termsAccepted: true })
    assert.equal(visits[0], visits[1])
    assert.equal((await orders()).length, 1)
    // Both units: only possible if the first page gives back the one it held.
    await same.refresh()
    await same.set(SCARCE, 2)
    await same.pay({ termsAccepted: true })
    const [first, second] = await orders()
    assert.equal(await stateOf(first), 'expired/awaiting_payment')
    assert.equal(await stateOf(second), 'pending/awaiting_payment')
  })

  test('an order already paid is not paid twice by accident', async () => {
    const { cart, load, visits } = await ready()
    await cart.pay({ termsAccepted: true })
    await client(catalogWith()).webhook(sessionEvent(await orderRow((await orders())[0])))
    const page = load()
    await page.setDestination(MADRID)
    assert.equal(await page.pay({ termsAccepted: true }), 'alreadyPaid')
    assert.equal(visits.length, 1)
    await page.pay({ termsAccepted: true })
    assert.equal(visits.length, 2, 'on purpose, yes')
  })

  test('paid without event and the cart changed: it is not charged again', async () => {
    const { cart, load, visits } = await ready()
    await cart.pay({ termsAccepted: true })
    const [id] = await orders()
    const row = await orderRow(id)
    Object.assign(stripe.sessions.get(row.session_id!), { status: 'complete', payment_status: 'paid' })
    const page = load()
    await page.setDestination(MADRID)
    await page.set(SCARCE, 2)
    assert.equal(await page.pay({ termsAccepted: true }), 'alreadyPaid')
    assert.equal(visits.length, 1)
    assert.equal((await orders()).length, 1)
  })

  test('without knowing how the previous page ended, no other one is opened', async () => {
    const { cart, load, visits, net, disk } = await ready()
    await cart.pay({ termsAccepted: true })
    const page = load()
    await page.setDestination(MADRID)
    await page.set(SCARCE, 2)
    stripe.mode = 'down'
    assert.equal(await page.pay({ termsAccepted: true }), 'offline')
    net.offline = true
    await page.comeBack(back('cancel', (await orders())[0]))
    assert.ok(disk.has(ATTEMPT_KEY))
    net.offline = false
    stripe.mode = 'ok'
    await page.setDestination(null)
    await page.setDestination(MADRID)
    await page.pay({ termsAccepted: true })
    assert.equal(visits.length, 2)
    assert.equal(await stateOf((await orders())[0]), 'expired/awaiting_payment')
  })

  test('two tabs at once pay one order', async () => {
    let turn: Promise<unknown> = Promise.resolve()
    const { load, visits } = browser(catalogWith(), work => { const mine = turn.then(work); turn = mine.catch(() => {}); return mine })
    const tabs = [load(), load()]
    await tabs[0].add(SCARCE)
    tabs[1].refresh()
    for (const tab of tabs) await tab.setDestination(MADRID)
    await Promise.all(tabs.map(tab => tab.pay({ termsAccepted: true })))
    assert.equal((await orders()).length, 1)
    assert.equal(new Set(visits).size, 1)
  })

  test('the answer is lost or Stripe is down: pressing again finds the same order', async () => {
    const { cart, net, visits, disk } = await ready()
    stripe.mode = 'cut'
    assert.equal(await cart.pay({ termsAccepted: true }), 'failed')
    assert.ok(disk.has(ATTEMPT_KEY))
    stripe.mode = 'ok'
    net.lose = true
    assert.equal(await cart.pay({ termsAccepted: true }), 'offline')
    net.lose = false
    await cart.pay({ termsAccepted: true })
    assert.equal(visits.length, 1)
    assert.equal((await orders()).length, 1)
  })

  test('a price that changed meanwhile is shown before paying', async () => {
    const web = await ready(PLAIN)
    web.net.catalog = catalogWith({}, products.map(product => product.data.id === PLAIN ? { ...product, data: { ...product.data, price: 15 } } : product))
    assert.equal(await web.cart.pay({ termsAccepted: true }), 'quoteChanged')
    assert.equal(web.cart.state.quote!.total_minor, 2100)
    assert.deepEqual(web.visits, [])
    await web.cart.pay({ termsAccepted: true })
    assert.equal(web.visits.length, 1)
  })

  test('without enough units it says so', async () => {
    const { cart, visits } = await ready()
    await client(catalogWith()).buy([{ id: SCARCE, quantity: 2 }])
    assert.equal(await cart.pay({ termsAccepted: true }), 'outOfStock')
    assert.deepEqual([visits.length, cart.state.count, cart.state.busy], [0, 1, ''])
  })
})

describe('quotes, the reminder and the promotions', () => {
  const withReminder = () => catalogWith({ recovery: { consentVersion: 'r1' }, contacts: { consentVersion: 'c1' } })

  test('one product on request makes the whole cart one, and the form carries what it needs', async () => {
    const { load, visits } = browser()
    const cart = load()
    await cart.setDestination(MADRID)
    await cart.add(PLAIN)
    assert.equal(cart.state.askForQuote, false)
    await cart.add(QUOTE, 2)
    assert.deepEqual([cart.state.askForQuote, cart.state.notice!.key], [true, 'askForQuote'])
    assert.equal(await cart.pay({ termsAccepted: true }), 'askForQuote')
    assert.deepEqual(visits, [])
    assert.deepEqual(JSON.parse(cart.request()), { items: [{ id: PLAIN, quantity: 1 }, { id: QUOTE, quantity: 2 }], ...MADRID })
    await cart.remove(QUOTE)
    assert.equal(cart.state.askForQuote, false)
    assert.ok(cart.state.quote)
  })

  test('the address of the reminder reaches the server and never the disk', async () => {
    const { load, disk, visits } = browser(withReminder())
    const cart = load()
    await cart.add(PLAIN)
    await cart.setDestination(MADRID)
    assert.equal(await cart.pay({ termsAccepted: true, reminderEmail: 'ana@' }), 'reminderEmail')
    assert.equal(visits.length, 0)
    await cart.pay({ termsAccepted: true, reminderEmail: 'ana@example.com', promotions: true })
    assert.equal(visits.length, 1)
    assert.deepEqual((await rows('SELECT email FROM checkout_recoveries')).map(row => row.email), ['ana@example.com'])
    assert.ok(![...disk.values()].join().includes('ana@'))
  })

  test('the link of the reminder brings the cart back, and never replaces another one', async () => {
    const { load } = browser()
    const link = (cart: string) => new URLSearchParams({ commerce: 'cart', cart })
    const cart = load()
    await cart.comeBack(link(`${PLAIN}.2_${SCARCE}.1_nada.3`))
    assert.deepEqual(cart.state.lines.map(line => [line.id, line.quantity]), [[PLAIN, 2], [SCARCE, 1]])
    assert.equal(cart.state.notice!.key, 'restored')
    await cart.comeBack(link(`${HEAVY}.1`))
    assert.equal(cart.state.lines.length, 2)
    // Filled in another tab after this one opened empty.
    const { load: open } = browser()
    const [late, other] = [open(), open()]
    await other.add(PLAIN)
    await late.comeBack(link(`${HEAVY}.1`))
    assert.deepEqual([late.state.lines.map(line => line.id), open().state.lines.map(line => line.id)], [[PLAIN], [PLAIN]])
  })
})

test('texts: every language has all of them, and an unknown error is not blamed on the buyer', () => {
  for (const [lang, texts] of Object.entries(messages)) assert.deepEqual(Object.keys(texts), Object.keys(messages.es), lang)
  assert.equal(messagesFor('es-AR').free, 'Gratis')
  assert.equal(messagesFor('de').free, 'Free')
  assert.equal(messagesFor('es', { free: 'Incluido' }).free, 'Incluido')
  assert.equal(errorMessage('internal_error'), 'failed')
  assert.equal(errorMessage('constructor'), 'failed')
})

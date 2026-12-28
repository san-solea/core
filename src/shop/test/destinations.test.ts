import assert from 'node:assert/strict'
import { env as bindings } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { composeSiteWorker } from '../../astro/site-worker.ts'
import { ADMIN_TOKEN, manifest as formsManifest } from '../../server/forms/test/helpers.ts'
import { openSession } from '../../server/access/people.ts'
import type { Manifest } from '../../server/types.ts'
import { storefrontOf } from '../build.ts'
import { createCart } from '../client/cart.ts'
import type { ShopDefinition } from '../index.ts'
import { ASK_LIMIT, KEEP_SECONDS } from '../server/external.ts'
import { maintain, purgeDeliveryDetails, purgeUnpaid } from '../server/maintenance.ts'
import { dispatchNotices } from '../server/notices.ts'
import { yearStart } from '../server/time-zones.ts'
import { POSTAL_CODE_FORMATS, normalizePostalCode, writtenPostalCode } from '../server/totals.ts'
import type { ShopEnv } from '../types.ts'
import { HEAVY, ORIGIN, catalogWith, client, fakeStripe, orderRow, products, refundEvent, resetDatabase, rows, sessionEvent, shopEnv, stateOf } from './helpers.ts'
import type { FakeStripe } from './helpers.ts'
// Real answers of 28/12/2026 for one box of 43 × 33 × 15 cm and 2 kg from Murcia, with the fields that are used.
import packlink from './packlink-answers.json' with { type: 'json' }

const db = bindings.COMMERCE_DB
const now = () => Math.floor(Date.now() / 1000)
const BOX = '66666666-6666-4666-8666-666666666666'
const FRAMED = '77777777-7777-4777-8777-777777777777'
const LIGHT = '88888888-8888-4888-8888-888888888888'
const OWNER = 'tienda@example.test'
const EXPORT_NOTE = 'Exenta: texto inventado para un envío fuera del territorio del impuesto.'
const UNION_NOTE = 'Exenta: texto inventado para una empresa de otro país de la UE.'
const DNI = '12345678Z'
const IVA = { mode: 'inclusive', ratePercent: 21 } as const
const items = [
  ...products,
  { file: 'products/caja.md', data: { id: BOX, sku: 'CAJA-01', name: 'Caja', price: 22.9, weightGrams: 2000 } },
  { file: 'products/cuadro.md', data: { id: FRAMED, sku: 'CUADRO-01', name: 'Cuadro', price: 22.9, weightGrams: 2000, dimensionsCm: [80, 60, 5] } },
  { file: 'products/ovillo.md', data: { id: LIGHT, sku: 'OVILLO-01', name: 'Ovillo', price: 8.5, weightGrams: 350, dimensionsCm: [40, 30, 15] } }
]
const MEMBER_STATES = Object.keys(POSTAL_CODE_FORMATS).filter(code => code !== 'ES')
const definition: Partial<ShopDefinition> = {
  country: 'ES',
  taxId: true,
  faceInvoices: true,
  euSalesLimit: 100,
  seller: { name: 'Titular Ficticia', taxId: '00000000T', address: ['Calle Inventada 4', '30000 Ciudad (Provincia)'] },
  invoices: { issuer: 'own', series: { simplified: 'WEB', simplifiedCredit: 'RWEB', full: 'FWEB', fullCredit: 'RFWEB' } },
  carrier: { provider: 'packlink', company: 'Correos', from: { country: 'ES', postalCode: '30140' }, boxCm: [43, 33, 15] },
  destinations: {
    ES: {
      tax: IVA,
      shipping: { amount: 7, tax: IVA },
      zones: [{
        name: 'islas-ceuta-melilla',
        postalPrefixes: ['35', '38', '51', '52'],
        tax: { mode: 'exempt', removeIncludedPercent: 21, note: EXPORT_NOTE },
        shipping: { tiers: [{ upToKg: 2, amount: 14 }, { upToKg: 5, amount: 38 }, { upToKg: 10, amount: 47 }], tax: { mode: 'exempt' } },
        idDocument: true
      }]
    },
    ...Object.fromEntries(MEMBER_STATES.map(code => [code, {
      tax: IVA,
      shipping: { carrier: { surcharge: 1, fallback: [{ upToKg: 2, amount: 25 }, { upToKg: 5, amount: 40 }] }, maxKg: 10, tax: IVA },
      business: { exemptNote: UNION_NOTE }
    }]))
  }
}

let stripe: FakeStripe
// How each service behaves, and what it was asked.
let carrier: { mode: 'ok' | 'down' | 'error', extra: number, asked: URLSearchParams[] }
let vies: { mode: 'ok' | 'down', asked: any[] }
let mails: any[]
let session: string

beforeEach(async () => {
  await resetDatabase()
  await applyD1Migrations(bindings.FORMS_DB, bindings.MIGRATIONS)
  await bindings.FORMS_DB.batch(['admin_sessions', 'admin_people'].map(table => bindings.FORMS_DB.prepare(`DELETE FROM ${table}`)))
  const person = { email: 'editor@example.test', name: 'Editor', role: 'editor' as const }
  await bindings.FORMS_DB.prepare('INSERT INTO admin_people (email, name, role, created_at) VALUES (?, ?, ?, 1)').bind(person.email, person.name, person.role).run()
  session = await openSession(bindings.FORMS_DB, person, Date.now())
  stripe = fakeStripe()
  carrier = { mode: 'ok', extra: 0, asked: [] }
  vies = { mode: 'ok', asked: [] }
  mails = []
  stripe.others['api.packlink.com'] = request => {
    const { pathname, searchParams } = new URL(request.url)
    assert.equal(pathname, '/v1/services/unregistered-user-pricing')
    carrier.asked.push(searchParams)
    if (carrier.mode === 'down') throw new TypeError('network')
    if (carrier.mode === 'error') return new Response('<h1>502</h1>', { status: 502 })
    // As it does: a code written in another way, or one it does not have, is a bad request.
    const known = (packlink as Record<string, any[]>)[`${searchParams.get('to[country]')} ${searchParams.get('to[zip]')}`]
    if (!known) return Response.json({ messages: [{ message: 'Bad Request' }] }, { status: 400 })
    return Response.json(known.map(service => ({ ...service, price: { ...service.price, base_price: service.price.base_price + carrier.extra } })))
  }
  // The test service of VIES, as it answered on 28/12/2026.
  stripe.others['ec.europa.eu'] = async request => {
    const body = await request.json<any>()
    assert.ok(request.url.endsWith('/vies/rest-api/check-vat-test-service'))
    vies.asked.push(body)
    if (vies.mode === 'down') throw new TypeError('network')
    if (body.vatNumber === '300') return Response.json({ actionSucceed: false, errorWrappers: [{ error: 'SERVICE_UNAVAILABLE' }] })
    return Response.json({ countryCode: body.countryCode, vatNumber: body.vatNumber, requestDate: '2026-12-28T12:00:00.000Z', valid: body.vatNumber === '100', requestIdentifier: body.vatNumber === '100' ? 'WAPIAAAAinventado' : '', name: body.vatNumber === '100' ? 'John Doe' : '---', address: body.vatNumber === '100' ? '123 Main St, Anytown, UK' : '---' })
  }
  stripe.others['api.smtp2go.com'] = async request => {
    mails.push(await request.json())
    return Response.json({ data: { succeeded: 1, failed: 0, email_id: `m${mails.length}` } })
  }
  stripe.others['tienda.example'] = () => new Response(null, { status: 204 })
})
afterEach(() => stripe.restore())

const billing = { name: 'Firma Inventada GmbH', address: ['Beispielweg 1', '10115 Berlin'] }

function shop (overrides: Partial<ShopEnv> = {}, changes: Partial<ShopDefinition> = {}) {
  const env = shopEnv({ FORMS_DB: bindings.FORMS_DB, FORMS_ADMIN_TOKEN: ADMIN_TOKEN, COMMERCE_NOTIFY_TO: OWNER, COMMERCE_NOTIFY_ACCOUNT: 'avisos', MAIL_ACCOUNTS: JSON.stringify({ avisos: { provider: 'smtp2go', sender: 'web@example.test', secret: 'api-local-not-a-secret' } }), ...overrides })
  const catalog = catalogWith({ ...definition, ...changes }, items)
  const buyer = client(catalog, env)
  const manifest: Manifest = { ...formsManifest, repo: 'acme/web', access: { branch: 'main', paths: ['src/content'], extensions: ['md'] } }
  const worker = composeSiteWorker({ forms: manifest, shop: buyer.server }, () => new Response('site'))
  const panel = async (path: string) => {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/commerce/admin/${path}`, { headers: { authorization: `GitHub ${session}`, origin: ORIGIN } }), env, { waitUntil: () => {} } as unknown as ExecutionContext)
    return { status: response.status, body: await response.json<any>() }
  }
  const ask = (country: string, postalCode: string, { quantity = 1, id = BOX, taxId }: Ask = {}) => buyer.post('quote', { items: [{ id, quantity }], destination: { country, postalCode }, ...(taxId ? { tax_id: taxId } : {}) })
  const pay = (country: string, postalCode: string, total: number, { quantity = 1, id = BOX, taxId, key, extra }: Ask & { key?: string, extra?: Record<string, unknown> } = {}) => buyer.checkout({
    items: [{ id, quantity }],
    destination: { country, postalCode },
    quote: { policy_version: '2026-12', total_minor: total },
    terms_accepted: true,
    ...(taxId ? { tax_id: taxId, billing } : {}),
    ...extra
  }, key)
  // The whole way: what the cart shows, what Stripe charges and what the order keeps.
  const sell = async (country: string, postalCode: string, options: Ask & { extra?: Record<string, unknown>, object?: Record<string, unknown>, arrives?: string } = {}) => {
    const shown = await ask(country, postalCode, options)
    assert.equal(shown.status, 200, JSON.stringify(shown.body))
    const paid = await pay(country, postalCode, shown.body.quote.total_minor, options)
    assert.equal(paid.status, 201, JSON.stringify(paid.body))
    const order = await orderRow(paid.body.order_id)
    await buyer.webhook(sessionEvent(order, { country, postalCode: options.arrives ?? postalCode, object: options.object }))
    return { order: await orderRow(order.id), quote: shown.body.quote, session: stripe.sessions.get(order.session_id!), form: stripe.requests.findLast(request => request.path === '/v1/checkout/sessions')!.form! }
  }
  return { ...buyer, env, catalog, ask, pay, sell, panel, dispatch: () => dispatchNotices({ env, db, catalog, now }, { limit: 40 }) }
}
interface Ask { quantity?: number, id?: string, taxId?: string }

// Total, shipping and tax in cents. A string is the refusal.
const CASES: Array<[string, { to: [string, string], quantity?: number, taxId?: string, down?: 'packlink' | 'vies' }, [number, number, number] | string]> = [
  ['mainland', { to: ['ES', '28001'] }, [2990, 700, 518]],
  ['Balearic Islands', { to: ['ES', '07001'] }, [2990, 700, 518]],
  ['Canary Islands, up to 2 kg', { to: ['ES', '35001'] }, [3293, 1400, 0]],
  ['Canary Islands, up to 5 kg', { to: ['ES', '38001'], quantity: 2 }, [7586, 3800, 0]],
  ['Canary Islands, up to 10 kg', { to: ['ES', '35001'], quantity: 4 }, [12272, 4700, 0]],
  ['Ceuta, up to 2 kg', { to: ['ES', '51001'] }, [3293, 1400, 0]],
  ['Canary Islands, over 10 kg', { to: ['ES', '35001'], quantity: 6 }, 'shipping_quote_required'],
  ['a person in France', { to: ['FR', '75001'] }, [4607, 2317, 799]],
  ['a company with a valid number', { to: ['FR', '75001'], taxId: 'FR100' }, [3808, 1915, 0]],
  ['a company with a number that is not valid', { to: ['FR', '75001'], taxId: 'FR200' }, [4607, 2317, 799]],
  ['VIES does not answer for that country', { to: ['FR', '75001'], taxId: 'FR300' }, [4607, 2317, 799]],
  ['VIES is down', { to: ['FR', '75001'], taxId: 'FR100', down: 'vies' }, [4607, 2317, 799]],
  ['the carrier is down', { to: ['FR', '75001'], down: 'packlink' }, [4790, 2500, 831]],
  ['the carrier is down, up to 5 kg', { to: ['FR', '75001'], quantity: 2, down: 'packlink' }, [8580, 4000, 1489]],
  ['the carrier is down and it weighs more than its reserve', { to: ['FR', '75001'], quantity: 3, down: 'packlink' }, 'shipping_quote_required'],
  ['a postal code the carrier does not have', { to: ['PL', '00-001'] }, [4790, 2500, 831]],
  ['a country without that service', { to: ['CY', '1010'] }, 'shipping_quote_required'],
  ['more than what is sent by carrier', { to: ['FR', '75001'], quantity: 6 }, 'shipping_quote_required'],
  ['outside the EU', { to: ['US', '10001'] }, 'destination_not_supported']
]

describe('what each destination pays', () => {
  test.each(CASES)('%s', async (_name, { to: [country, postalCode], quantity, taxId, down }, expected) => {
    const web = shop()
    if (down === 'packlink') carrier.mode = 'down'
    if (down === 'vies') vies.mode = 'down'
    if (typeof expected === 'string') {
      assert.equal((await web.ask(country, postalCode, { quantity, taxId })).body.error, expected)
      assert.equal((await web.pay(country, postalCode, 4607, { quantity, taxId })).body.error, expected)
      assert.equal(stripe.requests.length, 0)
      return
    }
    const { quote, order, session, form } = await web.sell(country, postalCode, { quantity, taxId })
    const [total, shipping, tax] = expected
    assert.deepEqual([quote.total_minor, quote.tax_minor], [total, tax], 'cart')
    // The cart lists the prices of the page and takes the tax out apart; its lines add up to the total.
    assert.equal(quote.subtotal_minor - (quote.removed_tax_minor ?? 0) + quote.shipping_minor + quote.added_tax_minor, total, 'cart, line by line')
    assert.equal(session.amount_total, total, 'Stripe')
    assert.equal(Number(form.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]')), shipping, 'Stripe, shipping')
    const { totals } = JSON.parse(order.snapshot_json)
    assert.deepEqual([order.amount_total_minor, totals.shippingBaseMinor, totals.taxMinor], [total, shipping, tax], 'order')
    assert.equal(await stateOf(order.id), 'paid/ready')
    // With one answer of each service, asked once.
    assert.ok(carrier.asked.length <= 1 && vies.asked.length <= 1)
  })
})

describe('the carrier', () => {
  test('all the countries: each postal code as its country writes it', async () => {
    const written = Object.keys(packlink).filter(place => !['IE D02', 'NL 1012'].includes(place))
    assert.deepEqual([...new Set(written.map(place => place.slice(0, 2)))].sort(), [...MEMBER_STATES].sort())
    for (const place of written) {
      const [country, code] = [place.slice(0, 2), place.slice(3)]
      assert.equal(writtenPostalCode(country, normalizePostalCode(country, code)!), code, place)
    }
    const web = shop()
    const none: string[] = []
    // As a buyer may write them: without spaces.
    for (const [index, place] of written.entries()) {
      const [country, code] = [place.slice(0, 2), place.slice(3)]
      const { status, body } = await web.post('quote', { items: [{ id: BOX, quantity: 1 }], destination: { country, postalCode: code.replace(/[ -]/g, '') } }, { 'cf-connecting-ip': `192.0.2.${index}` })
      if (body.error === 'shipping_quote_required') none.push(country)
      else {
        assert.equal(status, 200, place)
        const { price } = (packlink as Record<string, any[]>)[place].find(service => service.carrier_name === 'Correos' && service.dropoff && !service.delivery_to_parcelshop)
        assert.equal(body.quote.shipping_minor, Math.round(price.total_price * 100) + 100, place)
      }
    }
    assert.deepEqual(none, ['CY', 'LV', 'MT', 'SK'])
    assert.ok(carrier.asked.every(query => !query.has('key')))
  })

  test('it is asked with the box and the weight, and once per question', async () => {
    const web = shop()
    await web.ask('FR', '75001')
    await web.ask('FR', '75001')
    assert.equal(carrier.asked.length, 1)
    const said = (name: string) => carrier.asked.at(-1)!.get(name)
    const parcel = () => ['length', 'width', 'height', 'weight'].map(side => Number(said(`packages[0][${side}]`)))
    assert.deepEqual([said('from[zip]'), said('to[country]'), said('to[zip]'), ...parcel()], ['30140', 'FR', '75001', 43, 33, 15, 2])
    await web.ask('FR', '75001', { quantity: 3 })
    assert.deepEqual(parcel(), [43, 33, 15, 6], 'the weights are added')
    await web.ask('FR', '75001', { id: FRAMED })
    assert.deepEqual(parcel(), [80, 60, 5, 2], 'one with its own box')
    await web.ask('ES', '28001')
    await web.ask('FR', '75001', { id: HEAVY })
    assert.equal(carrier.asked.length, 3, 'nobody asks when it is not needed')
    // The place is not kept in the clear.
    assert.doesNotMatch(JSON.stringify(await rows('SELECT * FROM external_quotes')), /75001/)
  })

  test('an answer is good only for who asked: another account or another seller asks again', async () => {
    await shop().ask('FR', '75001', { taxId: 'FR100' })
    await shop({}, { seller: { ...definition.seller!, taxId: '12345678Z' } }).ask('FR', '75001', { taxId: 'FR100' })
    assert.deepEqual([carrier.asked.length, vies.asked.map(body => body.requesterNumber)], [1, ['00000000T', '12345678Z']])
    const real = stripe.others['api.packlink.com']
    stripe.others['api.packlink.com'] = request => {
      assert.deepEqual([new URL(request.url).pathname, request.headers.get('authorization')], ['/v1/services', 'local-not-a-key'])
      return real(new Request(request.url.replace('/services', '/services/unregistered-user-pricing')))
    }
    assert.equal((await shop({ PACKLINK_API_KEY: 'local-not-a-key' }).ask('FR', '75001')).status, 200)
    assert.equal(carrier.asked.length, 2)
  })

  test('the cheapest of the company is used: a light parcel goes as such', async () => {
    // Real answer of 28/12/2026 for 350 g in a box of 40 × 30 × 15 cm.
    stripe.others['api.packlink.com'] = request => {
      const said = new URL(request.url).searchParams
      assert.deepEqual(['length', 'width', 'height', 'weight'].map(side => Number(said.get(`packages[0][${side}]`))), [40, 30, 15, 0.35])
      return Response.json([
        { id: 21263, name: 'Internacional Paq Standard', carrier_name: 'Correos', dropoff: true, delivery_to_parcelshop: false, currency: 'EUR', price: { base_price: 18.32, tax_price: 3.85, total_price: 22.17 } },
        { name: 'Paq Light Oficina-Domicilio', carrier_name: 'Correos', dropoff: true, delivery_to_parcelshop: false, currency: 'EUR', price: { base_price: 7.02, tax_price: 1.47, total_price: 8.49 } }
      ])
    }
    const web = shop()
    const { order, quote, session } = await web.sell('FR', '75001', { id: LIGHT })
    assert.deepEqual([quote.shipping_minor, session.amount_total, order.amount_total_minor], [949, 850 + 949, 850 + 949])
    assert.match((await web.panel(`orders/${order.id}`)).body.order.rate.service, /Paq Light/)
  })

  test('each country has its own reserve, and without one it goes to a quote', async () => {
    const reserve = (amounts?: number[]) => ({ ...definition.destinations!.FR, shipping: { carrier: { surcharge: 1, ...(amounts ? { fallback: [1, 2, 5, 10].map((upToKg, index) => ({ upToKg, amount: amounts[index] })) } : {}) }, maxKg: 10, tax: IVA } })
    const web = shop({}, { destinations: { ...definition.destinations!, FR: reserve([12, 16, 25, 31]), FI: reserve([31, 41, 44, 64]), CY: reserve() } })
    carrier.mode = 'down'
    // The surcharge is already in the reserve.
    for (const [country, code, id, quantity, expected] of [
      ['FR', '75001', LIGHT, 1, 1200], ['FR', '75001', BOX, 1, 1600], ['FR', '75001', BOX, 2, 2500], ['FR', '75001', BOX, 5, 3100],
      ['FI', '00100', LIGHT, 1, 3100], ['FI', '00100', BOX, 1, 4100], ['FI', '00100', BOX, 2, 4400], ['FI', '00100', BOX, 5, 6400]
    ] as const) {
      const { order, quote, session } = await web.sell(country, code, { id, quantity })
      const total = (id === LIGHT ? 850 : 2290) * quantity + expected
      assert.deepEqual([quote.shipping_minor, session.amount_total, order.amount_total_minor], [expected, total, total], `${country} × ${quantity}`)
    }
    assert.equal((await web.ask('CY', '1010')).body.error, 'shipping_quote_required')
  })

  test('without an account there is a price only in the test shop', async () => {
    const live = shop({ COMMERCE_ENV: 'live', STRIPE_SECRET_KEY: 'rk_live_local' })
    const { body } = await live.ask('FR', '75001')
    assert.equal(body.quote?.shipping_minor, 2500, JSON.stringify(body))
    assert.equal(carrier.asked.length, 0)
  })

  test('another code of the same zone pays its own price, and the address must have the one that was priced', async () => {
    const web = shop()
    const { order, form } = await web.sell('PL', '30-001')
    assert.match(form.get('custom_text[shipping_address][message]')!, /30-001/)
    assert.equal(await stateOf(order.id), 'paid/ready')
    const moved = (await web.sell('PL', '30-001', { arrives: '02-001' })).order
    assert.equal(await stateOf(moved.id), 'paid/inventory_exception')
    const { body } = await web.panel(`orders/${moved.id}`)
    assert.deepEqual([body.order.rate.postal_code, body.order.delivery.postal_code], ['30001', '02001'])
    assert.deepEqual((await rows("SELECT event_type FROM outbox WHERE order_id = ? AND event_type LIKE 'payment.%'", moved.id)).map(row => row.event_type), ['payment.destination_review'])
    // With a fixed rate any code of the zone is good.
    assert.equal(await stateOf((await web.sell('ES', '28001', { arrives: '08001' })).order.id), 'paid/ready')
    assert.equal(await stateOf((await web.sell('ES', '35001', { arrives: '38001' })).order.id), 'paid/ready')
    assert.equal(await stateOf((await web.sell('ES', '28001', { arrives: '35001' })).order.id), 'paid/inventory_exception')
  })

  test('a rate that expired is asked again: the same price goes on, another one is told', async () => {
    const web = shop()
    const { total_minor: total } = (await web.ask('FR', '75001')).body.quote
    const expire = () => db.prepare('UPDATE external_quotes SET expires_at = 0').run()
    await expire()
    assert.equal((await web.pay('FR', '75001', total)).status, 201)
    assert.equal(carrier.asked.length, 2)
    await expire()
    carrier.extra = 5
    const changed = await web.pay('FR', '75001', total)
    assert.deepEqual([changed.status, changed.body.error, changed.body.quote.total_minor], [409, 'quote_changed', 4607 + 605])
    assert.equal((await rows('SELECT 1 FROM orders')).length, 1)
    // The one shown is charged while it lasts, though the carrier has raised it since.
    carrier.extra = 50
    const paid = await web.pay('FR', '75001', 4607 + 605)
    assert.equal(stripe.sessions.get((await orderRow(paid.body.order_id)).session_id!).amount_total, 5212)
  })

  test('a cart cannot be used to ask without end', async () => {
    const web = shop()
    // Answers that are kept do not count.
    for (let turn = 0; turn < 3; turn++) await web.ask('FR', '75001')
    await db.prepare("UPDATE rate_limits SET request_count = ?").bind(ASK_LIMIT).run()
    assert.equal((await web.ask('DE', '10115')).body.error, 'rate_limited')
    assert.equal((await web.ask('FR', '75001')).status, 200)
    assert.equal(carrier.asked.length, 1)
    // Two services are two questions.
    await db.prepare('UPDATE rate_limits SET request_count = ?').bind(ASK_LIMIT - 1).run()
    assert.equal((await web.ask('DE', '10115', { taxId: 'DE100' })).body.error, 'rate_limited')
    assert.equal(vies.asked.length, 0)
  })
})

describe('what the browser cannot change', () => {
  test('total, place, tax ID and whatever it invents', async () => {
    const web = shop()
    await web.ask('FR', '75001')
    await web.ask('FR', '75001', { taxId: 'FR100' })
    const refused = async (total: number, options: Parameters<typeof web.pay>[3], place: [string, string] = ['FR', '75001']) => (await web.pay(...place, total, options)).body.error
    assert.equal(await refused(1, {}), 'quote_changed')
    assert.equal(await refused(3808, {}), 'quote_changed', 'the price of a company without its number')
    assert.equal(await refused(3808, { taxId: 'FR200' }), 'quote_changed', 'or with one that is not valid')
    assert.equal(await refused(3808, { taxId: 'FR300' }), 'quote_changed')
    assert.equal(await refused(2990, {}), 'quote_changed', 'the price of another place')
    assert.equal(await refused(3293, {}, ['ES', '28001']), 'quote_changed')
    for (const extra of [{ rate_id: 'x' }, { shipping_minor: 0 }, { business: true }, { vat_valid: true }]) assert.equal(await refused(4607, { extra }), 'invalid_cart')
    assert.equal(await refused(4607, { taxId: 'no' }), 'invalid_tax_id')
    assert.equal(await refused(3808, { taxId: 'FR100', extra: { billing: undefined } }), 'invalid_name')
    assert.equal(stripe.requests.length, 0)
    assert.equal((await rows('SELECT 1 FROM orders')).length, 0)
  })

  test('a retry with something changed is another purchase', async () => {
    const web = shop()
    const total = (await web.ask('PL', '30-001')).body.quote.total_minor
    const key = crypto.randomUUID()
    assert.equal((await web.pay('PL', '30-001', total, { key })).status, 201)
    assert.equal((await web.pay('PL', '30-001', total, { key })).status, 200)
    assert.equal((await web.pay('PL', '02-001', total, { key })).body.error, 'idempotency_conflict')
    assert.equal((await web.pay('PL', '30-001', total, { key, taxId: 'PL200' })).body.error, 'idempotency_conflict')
    assert.equal((await web.pay('PL', '30-001', total, { key, extra: { face_invoice: true } })).body.error, 'idempotency_conflict')
    assert.equal((await rows('SELECT 1 FROM orders')).length, 1)
  })

  test('a retry after a cut sends Stripe the same request', async () => {
    const web = shop()
    await web.ask('FR', '75001', { taxId: 'FR100' })
    const key = crypto.randomUUID()
    stripe.mode = 'cut'
    assert.equal((await web.pay('FR', '75001', 3808, { key, taxId: 'FR100' })).status, 502)
    stripe.mode = 'ok'
    assert.equal((await web.pay('FR', '75001', 3808, { key, taxId: 'FR100' })).status, 201)
    const [first, second] = stripe.requests.map(request => String(request.form))
    assert.equal(first, second)
    assert.equal(stripe.sessions.size, 1)
  })

  test('a shop that asks for no tax ID refuses one, and asks nobody', async () => {
    const { invoices: _invoices, seller: _seller, ...rest } = definition
    const web = shop({}, { ...rest, taxId: false, seller: undefined, invoices: undefined, destinations: { ES: definition.destinations!.ES } })
    assert.equal((await web.ask('ES', '28001', { taxId: 'FR100' })).body.error, 'invalid_cart')
    assert.equal((await web.ask('ES', '28001')).body.quote.total_minor, 2990)
    assert.equal((await rows('SELECT 1 FROM external_quotes')).length, 0)
  })
})

describe('companies of other member states', () => {
  test('the proof stays with the order, and the invoice says why there is no tax', async () => {
    const web = shop()
    const { order } = await web.sell('FR', '75001', { taxId: 'fr 100' })
    assert.deepEqual(vies.asked, [{ countryCode: 'FR', vatNumber: '100', requesterMemberStateCode: 'ES', requesterNumber: '00000000T' }])
    const [proof] = await rows('SELECT country, tax_id, result, request_identifier, name FROM order_tax_evidence WHERE order_id = ?', order.id)
    assert.deepEqual(proof, { country: 'FR', tax_id: 'FR100', result: 'valid', request_identifier: 'WAPIAAAAinventado', name: 'John Doe' })
    // Nothing of who buys in what cannot be erased.
    assert.doesNotMatch(order.snapshot_json, /FR100|Firma|Beispiel|75001/)
    await web.dispatch()
    const [invoice] = (await rows('SELECT data_json FROM invoices WHERE order_id = ?', order.id)).map(row => JSON.parse(row.data_json))
    assert.deepEqual(invoice.customer, { name: billing.name, address: billing.address, taxId: 'FR100' })
    assert.deepEqual([invoice.exemptNote, invoice.totalMinor, invoice.taxes.map((group: any) => group.taxMinor)], [UNION_NOTE, 3808, [0]])
    const { body } = await web.panel(`orders/${order.id}`)
    assert.deepEqual([body.order.vat_check.request_identifier, body.order.company], ['WAPIAAAAinventado', { tax_id: 'FR100', ...billing }])
  })

  test('without a valid number there is tax and no proof, and the cart says which of the two it was', async () => {
    const web = shop()
    for (const [taxId, said] of [['FR200', 'invalid'], ['FR300', 'unavailable']]) {
      const { order, quote } = await web.sell('FR', '75001', { taxId })
      assert.deepEqual([quote.tax_id, quote.business, quote.total_minor], [said, undefined, 4607])
      assert.equal((await rows('SELECT 1 FROM order_tax_evidence WHERE order_id = ?', order.id)).length, 0)
    }
  })

  test('it stopped being valid between the cart and the payment', async () => {
    const web = shop()
    await web.ask('FR', '75001', { taxId: 'FR100' })
    await db.prepare("UPDATE external_quotes SET expires_at = 0 WHERE kind = 'vat'").run()
    vies.mode = 'down'
    const { status, body } = await web.pay('FR', '75001', 3808, { taxId: 'FR100' })
    assert.deepEqual([status, body.error, body.quote.total_minor, body.quote.tax_id], [409, 'quote_changed', 4607, 'unavailable'])
  })

  test('a number of the country of the shop, or a sale inside it, has its tax and nobody is asked', async () => {
    const web = shop()
    assert.equal((await web.ask('FR', '75001', { taxId: 'B12345674' })).body.quote.total_minor, 4607)
    assert.equal((await web.ask('FR', '75001', { taxId: 'ESB12345674' })).body.quote.total_minor, 4607)
    assert.equal((await web.ask('ES', '28001', { taxId: 'FR100' })).body.quote.total_minor, 2990)
    assert.equal(vies.asked.length, 0)
  })

  test('the numbers of the test service are not good in the live shop', async () => {
    const live = shop({ COMMERCE_ENV: 'live', STRIPE_SECRET_KEY: 'rk_live_local' })
    assert.equal((await live.ask('FR', '75001', { taxId: 'FR100' })).body.error, 'invalid_tax_id')
  })
})

describe('customs, public bodies and the shop', () => {
  const document = (value: string) => ({ custom_fields: [{ key: 'iddocument', type: 'text', text: { value } }] })

  test('the identity document is asked where it is needed, and a wrong one is told', async () => {
    const web = shop()
    const good = await web.sell('ES', '35001', { object: document('12.345.678-z') })
    assert.deepEqual([good.form.get('custom_fields[0][key]'), good.form.get('custom_fields[0][optional]')], ['iddocument', null])
    assert.deepEqual((await web.panel(`orders/${good.order.id}`)).body.order.id_document, { value: DNI, ok: true })
    const bad = await web.sell('ES', '35001', { object: document('12345678A') })
    assert.equal(await stateOf(bad.order.id), 'paid/ready')
    assert.deepEqual((await web.panel(`orders/${bad.order.id}`)).body.order.id_document, { value: '12345678A', ok: false })
    await web.dispatch()
    const [invoice] = (await rows('SELECT data_json FROM invoices WHERE order_id = ?', good.order.id)).map(row => JSON.parse(row.data_json))
    assert.equal(invoice.exemptNote, EXPORT_NOTE)
    const about = (id: string) => mails.filter(mail => mail.to[0] === OWNER && mail.html_body.includes(id.slice(0, 8)) && /DNI/.test(mail.text_body)).map(mail => /lo exige la aduana/.test(mail.text_body))
    assert.ok(!about(good.order.id).includes(true))
    assert.ok(about(bad.order.id).includes(true))
    const plain = await web.sell('ES', '28001')
    assert.equal(plain.form.get('custom_fields[0][key]'), null)
    assert.equal((await web.panel(`orders/${plain.order.id}`)).body.order.id_document, null)
  })

  test('FACe and the reserve reach the order and its notice', async () => {
    const web = shop()
    carrier.mode = 'error'
    const { order } = await web.sell('FR', '75001', { extra: { face_invoice: true } })
    const { body } = await web.panel(`orders/${order.id}`)
    assert.deepEqual([body.order.face_invoice, body.order.rate.status, body.order.rate.reason], [true, 'failed', 'carrier_unavailable'])
    await web.dispatch()
    const mail = mails.find(({ text_body: text }) => /FACe/.test(text))
    assert.match(mail.text_body, /tarifa de reserva/)
    // Only where it is offered.
    const other = shop({}, { faceInvoices: false })
    await other.ask('ES', '28001')
    const plain = await other.pay('ES', '28001', 2990, { extra: { face_invoice: true } })
    assert.equal(JSON.parse((await orderRow(plain.body.order_id)).snapshot_json).faceInvoice, undefined)
  })

  test('sales to consumers of the rest of the EU in the year, without tax and with their shipping', async () => {
    const web = shop()
    const year = new Date().getFullYear()
    const start = yearStart(year, 'Europe/Madrid')
    // 46,07 € with 7,99 € of tax: 38,08 €.
    const [first, half, before] = [(await web.sell('FR', '75001')).order, (await web.sell('FR', '75001')).order, (await web.sell('FR', '75001')).order]
    // These do not count: a company without tax, the own country, an unpaid one.
    await web.sell('FR', '75001', { taxId: 'FR100' })
    await web.sell('ES', '28001')
    await web.pay('FR', '75001', 4607)
    await web.webhook(refundEvent(half, 2304))
    await db.exec('DROP TRIGGER orders_snapshot_immutable')
    await db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').bind(start - 1, before.id).run()
    await db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').bind(start, first.id).run()
    const { status, body } = await web.panel('eu-sales')
    assert.equal(status, 200)
    assert.deepEqual(body, { year, current_minor: 3808 + 1904, previous_minor: 3808, limit_minor: 10000, currency: 'eur', minor_unit: 2 })
    assert.equal((await web.panel('orders')).body.eu_sales, true)
    assert.equal((await shop({}, { euSalesLimit: undefined }).panel('eu-sales')).status, 404)
  })
})

describe('what is kept', () => {
  test('the place and the company go with the address; the proof stays', async () => {
    const web = shop()
    const { order } = await web.sell('FR', '75001', { taxId: 'FR100' })
    const open = await web.sell('FR', '75001', { taxId: 'FR100' })
    await db.prepare("UPDATE orders SET fulfillment_status = 'shipped', updated_at = 1 WHERE id = ?").bind(order.id).run()
    assert.equal(await purgeDeliveryDetails(db, 90, now()), 1)
    const left = async (id: string) => (await rows('SELECT (SELECT postal_code FROM order_rates WHERE order_id = ?1) AS place, (SELECT COUNT(*) FROM order_billing WHERE order_id = ?1) AS company, (SELECT COUNT(*) FROM order_tax_evidence WHERE order_id = ?1) AS proof', id))[0]
    assert.deepEqual(await left(order.id), { place: null, company: 0, proof: 1 })
    assert.deepEqual(await left(open.order.id), { place: '75001', company: 1, proof: 1 })
  })

  test('of a purchase nobody paid, nothing after a month', async () => {
    const web = shop()
    await web.ask('FR', '75001', { taxId: 'FR100' })
    const { body } = await web.pay('FR', '75001', 3808, { taxId: 'FR100' })
    const set = (state: string, at: number) => db.prepare('UPDATE orders SET payment_status = ?, updated_at = ? WHERE id = ?').bind(state, at, body.order_id).run()
    await set('pending', 1)
    assert.equal(await purgeUnpaid(db, 90, now()), 0)
    await set('expired', now() - 29 * 86400)
    assert.equal(await purgeUnpaid(db, 90, now()), 0)
    // The bank refused days later: Stripe had already given the address and the document.
    await db.prepare("INSERT INTO order_delivery_details (order_id, source, address_line1, id_document, updated_at) VALUES (?, 'stripe_checkout', 'Calle Inventada 1', ?, 1)").bind(body.order_id, DNI).run()
    await set('failed', now() - 31 * 86400)
    assert.equal(await purgeUnpaid(db, 90, now()), 4)
    assert.equal((await rows('SELECT 1 FROM order_delivery_details')).length, 0)
    assert.deepEqual(await rows('SELECT postal_code FROM order_rates'), [{ postal_code: null }])
    await db.prepare('UPDATE external_quotes SET expires_at = ?').bind(now() - KEEP_SECONDS - 5).run()
    await maintain(web.env, db, web.catalog, now())
    assert.equal((await rows('SELECT 1 FROM external_quotes')).length, 0)
  })
})

describe('the cart', () => {
  test('the company changes the total, is said why, and is never written on the disk', async () => {
    const web = shop()
    const disk = new Map<string, string>()
    let cookie = ''
    const visits: string[] = []
    const send = async (path: string, init: RequestInit = {}) => {
      const response = await web.server.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), origin: ORIGIN, ...(cookie ? { cookie } : {}) } }), web.env)
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
      return response
    }
    const storefront = storefrontOf(web.catalog)
    assert.deepEqual([storefront.taxId, storefront.faceInvoices, storefront.businessCountries.length], [true, true, 26])
    const load = () => createCart({ storefront, locale: 'es', storage: { getItem: key => disk.get(key) ?? null, setItem: (key, value) => { disk.set(key, value) }, removeItem: key => { disk.delete(key) } }, fetch: send as typeof fetch, go: url => { visits.push(url) }, wait: async () => {} })
    let cart = load()
    await cart.add(BOX)
    await cart.setDestination({ country: 'PL', postalCode: '30-001' })
    const withTax = cart.state.quote!.total_minor
    await cart.setCompany({ taxId: 'PL200', name: '', address: [] })
    assert.deepEqual([cart.state.quote!.total_minor, cart.state.notice!.key], [withTax, 'taxIdNotValid'])
    await cart.setCompany({ taxId: 'PL100', name: '', address: [] })
    assert.equal(cart.state.notice!.key, 'taxIdValid')
    assert.ok(cart.state.quote!.total_minor < withTax && cart.state.quote!.business)
    assert.equal(await cart.pay({ termsAccepted: true }), 'companyMissing')
    await cart.setCompany({ taxId: 'PL100', ...billing })
    assert.equal(await cart.pay({ termsAccepted: true, faceInvoice: true }), null)
    assert.equal(visits.length, 1)
    assert.doesNotMatch(JSON.stringify([...disk]), /PL100|Firma|Beispiel|30-?001/)
    // Back to the shop without paying, with another postal code of the same country: the first page is closed.
    cart = load()
    await cart.setCompany({ taxId: 'PL100', ...billing })
    await cart.setDestination({ country: 'PL', postalCode: '02-001' })
    assert.equal(await cart.pay({ termsAccepted: true, faceInvoice: true }), null)
    assert.equal(visits.length, 2)
    assert.deepEqual([...stripe.sessions.values()].map(entry => entry.status), ['expired', 'open'])
    // Without the company, its tax is back.
    cart = load()
    await cart.setDestination({ country: 'PL', postalCode: '30-001' })
    assert.equal(cart.state.quote!.total_minor, withTax)
    // Where nobody is sold to directly, the way to ask is shown.
    await cart.setDestination({ country: 'CY', postalCode: '1010' })
    assert.equal(cart.state.askForQuote, true)
  })
})

describe('the cart after a cut', () => {
  test('the answer was lost and the company is corrected: the first order gives its unit back', async () => {
    const web = shop()
    const [LAST, disk, visits] = [products[1].data.id as string, new Map<string, string>(), [] as string[]]
    let cookie = ''
    let lose = true
    const send = async (path: string, init: RequestInit = {}) => {
      const response = await web.server.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), origin: ORIGIN, ...(cookie ? { cookie } : {}) } }), web.env)
      if (lose && path.endsWith('/checkout')) throw new TypeError('lost')
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
      return response
    }
    const cart = createCart({ storefront: storefrontOf(web.catalog), locale: 'es', storage: { getItem: key => disk.get(key) ?? null, setItem: (key, value) => { disk.set(key, value) }, removeItem: key => { disk.delete(key) } }, fetch: send as typeof fetch, go: url => { visits.push(url) }, wait: async () => {} })
    await cart.add(LAST, 2)
    await cart.setDestination({ country: 'ES', postalCode: '28001' })
    await cart.setCompany({ taxId: 'B12345674', name: 'Empresa Mal Escrita', address: ['Calle 1'] })
    assert.notEqual(await cart.pay({ termsAccepted: true }), null)
    lose = false
    await cart.setCompany({ taxId: 'B12345674', name: 'Empresa Inventada', address: ['Calle 1'] })
    assert.equal(await cart.pay({ termsAccepted: true }), null)
    assert.equal(visits.length, 1)
    assert.deepEqual((await rows('SELECT status FROM stock_reservations ORDER BY rowid')).map(row => row.status).sort(), ['expired', 'held'])
  })
})

describe('the definition', () => {
  const broken = (changes: Partial<ShopDefinition>, message: RegExp) => assert.throws(() => shop({}, changes), message)
  const { destinations, carrier: packages } = definition as Required<ShopDefinition>
  test('what does not fit is said when building', () => {
    broken({ carrier: undefined }, /transportista/)
    broken({ carrier: { ...packages, provider: 'otro' as 'packlink' } }, /packlink/)
    broken({ carrier: { ...packages, from: { country: 'ES', postalCode: '99' } } }, /código postal/)
    broken({ carrier: { ...packages, boxCm: [1, 2] as unknown as [number, number, number] } }, /centímetros/)
    broken({ taxId: false }, /taxId: true/)
    broken({ country: undefined, euSalesLimit: undefined }, /country/)
    broken({ destinations: { ES: { ...destinations.ES, business: { exemptNote: 'x' } } } }, /otros países/)
    broken({ destinations: { ES: { tax: { ...IVA, note: 'x' }, shipping: { amount: 7, tax: IVA } } } }, /exempt/)
    broken({ destinations: { ES: { tax: IVA, shipping: { amount: 7, carrier: {}, tax: IVA } } } }, /uno de los tres/)
    broken({ euSalesLimit: 0 }, /mayor que cero/)
    broken({ country: 'XX' }, /dada de alta/)
  })
})

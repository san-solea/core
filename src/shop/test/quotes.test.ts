import assert from 'node:assert/strict'
import { applyD1Migrations } from 'cloudflare:test'
import { env as bindings } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { composeSiteWorker } from '../../astro/site-worker.ts'
import { buildManifest } from '../../astro/define.ts'
import { ADMIN_TOKEN } from '../../server/forms/test/helpers.ts'
import { openSession } from '../../server/access/people.ts'
import type { ShopDefinition } from '../index.ts'
import { maintain } from '../server/maintenance.ts'
import { HELD, dispatchNotices } from '../server/notices.ts'
import type { ShopEnv } from '../types.ts'
import { ORIGIN, PLAIN, QUOTE, SCARCE, catalogWith, client, definition, fakeStripe, orderRow, refundEvent, resetDatabase, rows, sessionEvent, shopEnv, stateOf } from './helpers.ts'
import type { FakeStripe } from './helpers.ts'

const db = bindings.COMMERCE_DB
const now = () => Math.floor(Date.now() / 1000)
const OWNER = 'tienda@example.test'
const DAY = 24 * 60 * 60
const seller = { name: 'Titular Ficticia', taxId: '00000000T', address: ['Calle Inventada 4', '30000 Ciudad (Provincia)'] }
const quoting: Partial<ShopDefinition> = { seller, quotes: { termsPath: '/condiciones/', transfer: { iban: 'ES9121000418450200051332' } } }
const invoicing: Partial<ShopDefinition> = { invoices: { issuer: 'own', series: { simplified: 'WEB', simplifiedCredit: 'RWEB', full: 'FWEB', fullCredit: 'RFWEB' }, buyer: 'always' } }

let stripe: FakeStripe
let mails: any[]
let session: string

beforeEach(async () => {
  await resetDatabase()
  await applyD1Migrations(bindings.FORMS_DB, bindings.MIGRATIONS)
  await bindings.FORMS_DB.batch(['admin_sessions', 'admin_people', 'forms_jobs', 'forms_submissions'].map(table => bindings.FORMS_DB.prepare(`DELETE FROM ${table}`)))
  await bindings.FORMS_DB.prepare("INSERT INTO admin_people (email, name, role, created_at) VALUES ('editor@example.test', 'editor', 'editor', 1)").run()
  session = await openSession(bindings.FORMS_DB, { email: 'editor@example.test', name: 'editor', role: 'editor' }, Date.now())
  mails = []
  stripe = fakeStripe()
  stripe.others['api.smtp2go.com'] = async request => {
    mails.push(await request.json())
    return Response.json({ data: { succeeded: 1, failed: 0, email_id: `m${mails.length}` } })
  }
})
afterEach(() => stripe.restore())

const quoteEnv = (overrides: Partial<ShopEnv> = {}) => shopEnv({
  FORMS_DB: bindings.FORMS_DB,
  FORMS_ADMIN_TOKEN: ADMIN_TOKEN,
  COMMERCE_NOTIFY_TO: OWNER,
  COMMERCE_NOTIFY_ACCOUNT: 'avisos',
  MAIL_ACCOUNTS: JSON.stringify({ avisos: { provider: 'smtp2go', sender: 'web@example.test', secret: 'api-local-not-a-secret' } }),
  ...overrides
})

const manifest = buildManifest({
  site: 'tienda.example',
  repo: 'acme/web',
  access: true,
  forms: [{ id: 'presupuesto', lang: 'es', subject: 'Presupuesto', to: [OWNER], enrich: { type: 'commerce_quote', cart: 'Carrito', fields: { name: 'Nombre', email: 'Correo' } }, fields: [{ name: 'Nombre', type: 'text' }, { name: 'Correo', type: 'email' }, { name: 'Mensaje', type: 'area' }, { name: 'Carrito', type: 'hidden' }] }]
}, { branch: 'main', paths: ['src/content'], extensions: ['md'] })

const customer = { name: 'Persona Ficticia', email: 'compra@example.invalid', line1: 'Calle Inventada 1', locality: 'Ciudad', postal_code: '28001', country: 'ES' }
const draft = (extra: Record<string, unknown> = {}) => ({ customer, lines: [{ product_id: QUOTE, description: 'Mural a medida', quantity: 1, unit_minor: 50000 }], ...extra })

function site (shop: Partial<ShopDefinition> = {}, env = quoteEnv()) {
  const catalog = catalogWith({ ...quoting, ...shop })
  const buyer = client(catalog, env)
  const worker = composeSiteWorker({ forms: manifest, enrichers: buyer.server.enrichers, shop: buyer.server }, () => new Response('site'))
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise) } } as unknown as ExecutionContext
  const settle = async () => { while (pending.length) await pending.shift() }
  stripe.others['tienda.example'] = request => worker.fetch(request, env, ctx)
  const call = async (path: string, body?: unknown) => {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/commerce/admin/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `GitHub ${session}`, origin: ORIGIN, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }), env, ctx)
    const answer = { status: response.status, body: await response.json<any>() }
    await settle()
    return answer
  }
  const save = async (body: Record<string, unknown> = draft(), id: string = crypto.randomUUID(), seen?: number) => call('quotes', { id, ...(seen ? { seen } : {}), ...body })
  const act = async (id: string, action: string, extra: Record<string, unknown> = {}) => call(`quotes/${id}/${action}`, { seen: (await call(`quotes/${id}`)).body.quote.updated_at, ...(action === 'send' ? { id: crypto.randomUUID() } : {}), ...extra })
  const sent = async (body?: Record<string, unknown>) => {
    const { body: { quote } } = await save(body)
    const answer = await act(quote.id, 'send')
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return answer.body.quote as any
  }
  const open = async (link: string) => {
    const response = await worker.fetch(new Request(link), env, ctx)
    return { status: response.status, html: await response.text(), headers: response.headers }
  }
  const pay = async (link: string, { terms = true, origin = ORIGIN }: { terms?: boolean, origin?: string } = {}) => {
    const response = await worker.fetch(new Request(`${link}/pay`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '192.0.2.1' }, body: terms ? 'terms=1' : '' }), env, ctx)
    return { status: response.status, location: response.headers.get('location'), html: await response.text(), cookie: response.headers.get('set-cookie') }
  }
  const attempt = async (id: string) => orderRow((await rows('SELECT order_id FROM quotes WHERE id = ?', id))[0].order_id)
  // The buyer finishes on Stripe's page; its event may not have arrived.
  const charge = async (id: string, tell = true) => {
    const order = await attempt(id)
    Object.assign(stripe.sessions.get(order.session_id!), { status: 'complete', payment_status: 'paid', payment_intent: `pi_${order.id.replaceAll('-', '')}` })
    if (tell) assert.equal((await buyer.webhook(sessionEvent(order))).status, 200)
    await settle()
    return order
  }
  return { ...buyer, catalog, worker, settle, call, save, act, sent, open, pay, attempt, charge, dispatch: (limit = 5) => dispatchNotices({ env, db, catalog }, { limit }) }
}

const openPages = () => [...stripe.sessions.values()].filter(page => page.status === 'open').length
const charged = async () => (await rows("SELECT COUNT(*) AS n FROM orders WHERE payment_status = 'paid'"))[0].n

describe('from the panel to the payment', () => {
  test('it is saved, sent, paid by card and becomes an order', async () => {
    const shop = site()
    const { body: { quote } } = await shop.save(draft({ shipping_minor: 2000, discount: { type: 'percent', value: 1000 } }))
    assert.deepEqual([quote.status, quote.reference, quote.total_minor, quote.missing, quote.link], ['draft', `P-${new Date().getFullYear()}-0001`, 47000, [], null])
    const answer = await shop.act(quote.id, 'send')
    const { link } = answer.body.quote
    assert.deepEqual([answer.body.quote.status, answer.body.quote.version], ['sent', 1])
    assert.equal(mails.length, 1)
    assert.deepEqual(mails[0].to, [OWNER])
    assert.match(mails[0].subject, /^\[Prueba\] Tu presupuesto P-\d{4}-0001/)
    assert.ok(mails[0].text_body.includes(link) && mails[0].text_body.includes('ES91 2100 0418 4502 0005 1332'))
    assert.equal(mails[0].attachments[0].filename, `${quote.reference}.pdf`)
    assert.equal(answer.body.quote.mails[0].last_error, null)

    const page = await shop.open(link)
    assert.equal(page.status, 200)
    for (const text of ['Mural a medida', '470,00', 'Descuento (10', 'condiciones de compra']) assert.ok(page.html.includes(text), text)
    assert.match(page.headers.get('x-robots-tag')!, /noindex/)
    // Reading it opens no payment.
    assert.equal(stripe.requests.length, 0)
    assert.equal((await shop.pay(link, { terms: false })).status, 400)
    assert.equal((await shop.pay(link, { origin: 'https://otra.example' })).status, 403)
    assert.equal(stripe.requests.length, 0)

    const paid = await shop.pay(link)
    assert.equal(paid.status, 303)
    assert.match(paid.location!, /^https:\/\/checkout\.stripe\.com\//)
    const { form } = stripe.requests.at(-1)!
    assert.deepEqual([form!.get('line_items[0][price_data][unit_amount]'), form!.get('customer_email'), form!.get('cancel_url'), form!.get('line_items[1][quantity]')], ['47000', customer.email, link, null])
    const order = await shop.charge(quote.id)
    assert.equal(await stateOf(order.id), 'paid/ready')
    const after = (await shop.call(`quotes/${quote.id}`)).body.quote
    assert.deepEqual([after.status, after.order_id, after.payment_method], ['paid', order.id, 'card'])
    assert.match((await shop.open(link)).html, /ya está pagado/)
    // The browser that paid can ask for its state.
    assert.equal((await shop.status(order.id, paid.cookie!.split(';')[0])).body.payment_status, 'paid')
    const detail = (await shop.call(`orders/${order.id}`)).body.order
    assert.deepEqual([detail.quote.reference, detail.discount_minor, detail.items[0].id, detail.terms.version], [quote.reference, 5000, 'line-1', 'v1'])
  })

  test('a shop without invoices of its own issues none; one with them, in the name of the company and with the discount', async () => {
    const plain = site()
    const first = await plain.sent()
    await plain.pay(first.link)
    await plain.charge(first.id)
    assert.equal((await rows('SELECT COUNT(*) AS n FROM invoices'))[0].n, 0)

    const shop = site(invoicing)
    const quote = await shop.sent(draft({ customer: { ...customer, tax_id: '12345678Z', business_name: 'Empresa Ficticia' }, discount: { type: 'amount', value: 1000 }, lines: [{ product_id: null, description: 'Diseño', quantity: 2, unit_minor: 3333 }, { product_id: PLAIN, description: 'Taza', quantity: 1, unit_minor: 1250 }] }))
    await shop.pay(quote.link)
    const order = await shop.charge(quote.id)
    await shop.dispatch(10)
    const [invoice] = await rows('SELECT series, total_minor, data_json FROM invoices WHERE order_id = ?', order.id)
    const data = JSON.parse(invoice.data_json)
    assert.deepEqual([invoice.series, invoice.total_minor, data.customer.taxId, data.customer.name, data.discount.totalMinor], [`PRUEBA-FWEB-${new Date().getFullYear()}`, 6916, '12345678Z', 'Empresa Ficticia', -1000])
    // Item by item it adds up to what was charged.
    let refunded = 0
    for (const item of ['line-1', 'line-1', 'line-2']) {
      const line = (await shop.call(`orders/${order.id}`)).body.order.refundable.find((entry: any) => entry.item === item)
      assert.equal((await shop.call(`orders/${order.id}/refund`, { id: crypto.randomUUID(), items: [{ item, quantity: 1 }], amount_minor: line.steps[0], refunded_minor: refunded })).body.refund.status, 'done')
      refunded += line.steps[0]
    }
    assert.equal(refunded, 6916)
    await shop.dispatch(10)
    const notes = (await rows("SELECT total_minor, data_json FROM invoices WHERE order_id = ? AND reference <> 'order' ORDER BY rowid", order.id)).map(row => ({ ...JSON.parse(row.data_json), total: row.total_minor }))
    assert.equal(notes.length, 3)
    // Each note takes its part of the discount, to the cent in base and tax.
    const all = (list: any[], key: string) => list.reduce((sum, entry) => sum + entry[key], 0)
    for (const note of notes) assert.deepEqual([note.discount.totalMinor > 0, all(note.lines, 'totalMinor') + note.discount.totalMinor, all(note.taxes, 'baseMinor') + all(note.taxes, 'taxMinor')], [true, note.total, note.total])
    assert.deepEqual([all(notes, 'total'), all(notes.flatMap(note => note.taxes), 'baseMinor'), all(notes.flatMap(note => note.taxes), 'taxMinor')], [-6916, -all(data.taxes, 'baseMinor'), -all(data.taxes, 'taxMinor')])
  })

  test('what is missing is said box by box, and an exemption needs a reason of the accountant', async () => {
    const shop = site({ quotes: { ...quoting.quotes, exemptNotes: ['Operación exenta de prueba'] } })
    const { body: { quote } } = await shop.save({ customer: { name: 'Persona Ficticia' }, lines: [] })
    assert.deepEqual((await shop.act(quote.id, 'send')).body, { error: 'quote_incomplete', fields: ['lines', 'customer.email', 'customer.postal_code'] })
    assert.equal((await shop.save(draft({ tax: { mode: 'exempt', rate_bps: 0 } }))).body.error, 'quote_tax_note')
    assert.equal((await shop.save(draft({ tax: { mode: 'exempt', rate_bps: 0, note: 'Inventada' } }))).body.error, 'quote_tax_note')
    assert.equal((await shop.save(draft({ tax: { mode: 'inclusive', rate_bps: 700 } }))).body.error, 'invalid_quote')
    assert.equal((await shop.save(draft({ tax: { mode: 'exempt', rate_bps: 0, note: 'Operación exenta de prueba' } }))).status, 200)
  })
})

describe('one payment for each version', () => {
  test('two clicks at once open one page, and later ones the same', async () => {
    const shop = site()
    const { link, id } = await shop.sent()
    const both = await Promise.all([shop.pay(link), shop.pay(link)])
    assert.deepEqual(both.map(answer => answer.status), [303, 303])
    assert.equal(both[0].location, both[1].location)
    assert.equal((await shop.pay(link)).location, both[0].location)
    assert.equal(stripe.sessions.size, 1)
    await shop.charge(id)
    assert.equal((await shop.pay(link)).status, 200)
    assert.deepEqual([stripe.sessions.size, await charged()], [1, 1])
  })

  test('editing closes the page that was open; if it was already paid, it cannot be edited', async () => {
    const shop = site()
    const quote = await shop.sent()
    await shop.pay(quote.link)
    const dearer = draft({ lines: [{ product_id: null, description: 'Mural', quantity: 1, unit_minor: 60000 }] })
    const edited = await shop.save(dearer, quote.id, quote.updated_at)
    assert.deepEqual([edited.body.quote.status, openPages()], ['draft', 0])
    assert.match((await shop.open(quote.link)).html, /Estamos actualizando/)
    assert.equal((await shop.pay(quote.link)).status, 409)
    const again = (await shop.act(quote.id, 'send')).body.quote
    assert.notEqual(again.link, quote.link)
    assert.equal((await shop.open(quote.link)).status, 404)
    await shop.pay(again.link)
    assert.equal(openPages(), 1)
    // Charged a moment ago, and its event has not come.
    const order = await shop.charge(quote.id, false)
    assert.equal((await shop.save(draft(), quote.id, again.updated_at)).body.error, 'quote_payment_received')
    // Now it is known.
    assert.equal((await shop.act(quote.id, 'transfer')).body.error, 'quote_locked')
    assert.equal(await stateOf(order.id), 'paid/awaiting_payment')
    assert.equal(await charged(), 1)
  })

  test('a transfer noted while somebody pays by card never makes two sales', async () => {
    const shop = site()
    for (let turn = 0; turn < 4; turn++) {
      const quote = await shop.sent()
      if (turn % 2) await shop.pay(quote.link)
      const [card, transfer] = await Promise.all([shop.pay(quote.link), shop.call(`quotes/${quote.id}/transfer`, { seen: quote.updated_at })])
      const paid = (await rows("SELECT COUNT(*) AS n FROM orders WHERE snapshot_json ->> '$.quote.id' = ? AND payment_status = 'paid'", quote.id))[0].n
      // Either the transfer is noted and no page can be paid, or it is refused and there is one page.
      if (transfer.status === 200) assert.deepEqual([paid, openPages()], [1, 0], `turn ${turn}`)
      else {
        assert.ok(['quote_changed', 'quote_payment_unknown'].includes(transfer.body.error), transfer.body.error)
        assert.deepEqual([paid, card.status, openPages()], [0, 303, 1])
        await shop.act(quote.id, 'cancel')
      }
      assert.equal(openPages(), 0)
    }
  })

  test('closed while Stripe was opening its page, that page is never handed out', async () => {
    const shop = site()
    const quote = await shop.sent()
    const real = globalThis.fetch
    let cancelled: any
    globalThis.fetch = (async (input: any, init: any) => {
      const response = await real(input, init)
      if (!cancelled && String(input).endsWith('/checkout/sessions')) cancelled = await shop.act(quote.id, 'cancel')
      return response
    }) as typeof fetch
    const answer = await shop.pay(quote.link)
    globalThis.fetch = real
    assert.equal(cancelled.body.quote.status, 'cancelled')
    assert.deepEqual([answer.status, answer.location, openPages()], [410, null, 0])
  })

  test('without an answer from Stripe nothing is replaced', async () => {
    const shop = site()
    const quote = await shop.sent()
    await shop.pay(quote.link)
    stripe.mode = 'down'
    for (const answer of [await shop.save(draft({ note: 'Otra' }), quote.id, quote.updated_at), await shop.act(quote.id, 'cancel'), await shop.act(quote.id, 'transfer')]) assert.deepEqual([answer.status, answer.body.error], [503, 'quote_payment_unknown'])
    stripe.mode = 'ok'
    assert.equal((await shop.open(quote.link)).status, 200)
    assert.equal((await shop.act(quote.id, 'cancel')).body.quote.status, 'cancelled')
    assert.equal(openPages(), 0)
  })

  test('a page Stripe does not know is never replaced: it may have been paid in another account', async () => {
    const shop = site()
    const quote = await shop.sent()
    await shop.pay(quote.link)
    const order = await shop.attempt(quote.id)
    stripe.sessions.clear()
    await maintain(shop.env, db, shop.catalog, now() + 15 * DAY)
    assert.equal(await stateOf(order.id), 'expired/awaiting_payment')
    for (const action of ['cancel', 'transfer']) assert.equal((await shop.act(quote.id, action)).body.error, 'quote_payment_unknown')
    assert.equal((await shop.pay(quote.link)).status, 503)
    assert.equal(stripe.sessions.size, 0)
  })

  test('the stored page is only handed out again if this account of Stripe still has it open', async () => {
    const shop = site()
    const quote = await shop.sent()
    const { location } = await shop.pay(quote.link)
    const order = await shop.attempt(quote.id)
    const page = stripe.sessions.get(order.session_id!)!
    stripe.sessions.delete(order.session_id!)
    assert.deepEqual([(await shop.pay(quote.link)).status, stripe.sessions.size], [503, 0])
    stripe.sessions.set(order.session_id!, page)
    assert.equal((await shop.pay(quote.link)).location, location)
    // Closed there by hand: another one takes its place.
    page.status = 'expired'
    const other = await shop.pay(quote.link)
    assert.deepEqual([other.status, other.location === location, openPages()], [303, false, 1])
  })

  test('a bank payment that never ends gives the units back, and the quote stays blocked', async () => {
    const shop = site()
    const quote = await shop.sent()
    await shop.pay(quote.link)
    const order = await shop.attempt(quote.id)
    Object.assign(stripe.sessions.get(order.session_id!)!, { status: 'complete' })
    await maintain(shop.env, db, shop.catalog, now() + 40 * DAY)
    assert.deepEqual([await stateOf(order.id), (await shop.attempt(quote.id)).session_closed_at], ['expired/awaiting_payment', null])
    assert.notEqual((await shop.act(quote.id, 'transfer')).status, 200)
    assert.notEqual((await shop.pay(quote.link)).status, 303)
    assert.deepEqual([stripe.sessions.size, await charged()], [1, 0])
  })

  test('a transfer noted over an older screen is refused, though the quote says the same again', async () => {
    const shop = site()
    const quote = await shop.sent()
    const prepare = db.prepare.bind(db)
    // Between reading the quote and writing the sale, somebody edits it, puts it back and sends it.
    let meddled = false
    const slow = new Proxy(db, {
      get (target, key) {
        if (key === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            if (!meddled) {
              meddled = true
              await prepare("UPDATE quotes SET version = version + 1, updated_at = updated_at + 5 WHERE id = ?").bind(quote.id).run()
            }
            return target.batch(statements)
          }
        }
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
    const other = site({}, quoteEnv({ COMMERCE_DB: slow }))
    assert.equal((await other.call(`quotes/${quote.id}/transfer`, { seen: quote.updated_at })).body.error, 'quote_changed')
    assert.deepEqual([meddled, await charged()], [true, 0])
  })

  test('a cut while opening the page is retried with the same one; a refusal starts over', async () => {
    const shop = site()
    const { link } = await shop.sent()
    stripe.mode = 'cut'
    assert.equal((await shop.pay(link)).status, 503)
    stripe.mode = 'ok'
    assert.equal((await shop.pay(link)).status, 303)
    assert.equal(stripe.sessions.size, 1)
    const other = await shop.sent()
    stripe.mode = 'reject'
    assert.equal((await shop.pay(other.link)).status, 503)
    stripe.mode = 'ok'
    assert.equal((await shop.pay(other.link)).status, 303)
    assert.equal(openPages(), 2)
  })

  test('a bank payment on its way blocks everything until it ends', async () => {
    const shop = site()
    const quote = await shop.sent()
    await shop.pay(quote.link)
    const order = await shop.attempt(quote.id)
    Object.assign(stripe.sessions.get(order.session_id!), { status: 'complete' })
    assert.equal((await shop.act(quote.id, 'cancel')).body.error, 'quote_payment_processing')
    await shop.webhook(sessionEvent(order, { type: 'checkout.session.async_payment_failed', paymentStatus: 'unpaid' }))
    assert.equal((await shop.pay(quote.link)).status, 303)
    assert.notEqual((await shop.attempt(quote.id)).id, order.id)
  })
})

describe('sending', () => {
  test('the link is stored before the mail leaves, and works if the mail is cut', async () => {
    const shop = site()
    let stored: any
    stripe.others['api.smtp2go.com'] = async () => {
      stored = (await rows('SELECT status, token_hash FROM quotes'))[0]
      throw new TypeError('network')
    }
    const { body: { quote } } = await shop.save()
    const answer = (await shop.act(quote.id, 'send')).body.quote
    assert.deepEqual([stored.status, stored.token_hash.length], ['sent', 64])
    assert.match(answer.mails[0]?.last_error ?? (await shop.call(`quotes/${quote.id}`)).body.quote.mails[0].last_error, /^maybe_sent/)
    assert.equal((await shop.pay(answer.link)).status, 303)
    // No link, whole or in part, in the database.
    const token = answer.link.split('/').at(-1)
    for (const table of ['quotes', 'quote_outbox', 'orders']) assert.ok(!JSON.stringify(await rows(`SELECT * FROM ${table}`)).includes(token), table)
  })

  test('repeating the request is one mail; sending again without changes keeps the link and renews the days', async () => {
    const shop = site()
    const { body: { quote } } = await shop.save()
    const body = { id: crypto.randomUUID(), seen: quote.updated_at }
    await Promise.all([shop.call(`quotes/${quote.id}/send`, body), shop.call(`quotes/${quote.id}/send`, body)])
    await shop.call(`quotes/${quote.id}/send`, body)
    assert.equal(mails.length, 1)
    const first = (await shop.call(`quotes/${quote.id}`)).body.quote
    await shop.pay(first.link)
    await db.prepare('UPDATE quotes SET valid_until = ?').bind(now() - 2 * DAY).run()
    assert.equal((await shop.open(first.link)).status, 410)
    assert.equal((await shop.pay(first.link)).status, 410)
    assert.equal((await shop.call('quotes')).body.quotes[0].status, 'expired')
    const again = (await shop.act(quote.id, 'send')).body.quote
    assert.deepEqual([again.link, again.version, again.status, mails.length], [first.link, 1, 'sent', 2])
    assert.equal((await shop.pay(first.link)).status, 303)
    assert.equal(stripe.sessions.size, 1)
  })

  test('the day it expires is good until it ends', async () => {
    const shop = site()
    const { link } = await shop.sent()
    await db.prepare('UPDATE quotes SET valid_until = ?').bind(now() - 1).run()
    // Unless midnight has just passed in Madrid.
    if ((now() + 3600) % DAY > 7300) assert.equal((await shop.open(link)).status, 200)
  })

  test('one sent while testing goes to the shop, though its mail leaves once the shop is live', async () => {
    const shop = site()
    const answer = stripe.others['api.smtp2go.com']
    stripe.others['api.smtp2go.com'] = async () => Response.json({}, { status: 503 })
    await shop.sent()
    stripe.others['api.smtp2go.com'] = answer
    await db.prepare("UPDATE quote_outbox SET status = 'pending', next_attempt_at = 0, last_error = NULL").run()
    mails.length = 0
    await site({}, quoteEnv({ COMMERCE_ENV: 'live', STRIPE_SECRET_KEY: 'rk_live_local' })).dispatch()
    assert.deepEqual(mails.map(mail => mail.to), [[OWNER]])
  })

  test('a mail that waited while the quote changed is not sent', async () => {
    const shop = site({}, quoteEnv({ MAIL_ACCOUNTS: '', COMMERCE_NOTIFY_ACCOUNT: '' }))
    const quote = await shop.sent()
    assert.equal((await rows('SELECT next_attempt_at FROM quote_outbox'))[0].next_attempt_at, HELD)
    assert.equal((await shop.call('orders')).body.held.total, 1)
    await shop.act(quote.id, 'cancel')
    const fixed = site()
    assert.equal((await fixed.call('outbox/dispatch', {})).body.results.skipped, 1)
    assert.equal(mails.length, 0)
  })

  test('an old screen changes nothing', async () => {
    const shop = site()
    const { body: { quote } } = await shop.save()
    await shop.save(draft({ note: 'Primera' }), quote.id, quote.updated_at)
    for (const answer of [await shop.save(draft({ note: 'Segunda' }), quote.id, quote.updated_at), await shop.act(quote.id, 'send', { seen: quote.updated_at }), await shop.act(quote.id, 'transfer', { seen: quote.updated_at })]) assert.equal(answer.body.error, 'quote_changed')
  })
})

describe('transfers', () => {
  test('noted once, they are a paid order; their refund is only written down', async () => {
    const shop = site(invoicing)
    const quote = await shop.sent()
    const answers = await Promise.all([1, 2].map(() => shop.call(`quotes/${quote.id}/transfer`, { seen: quote.updated_at })))
    assert.ok(answers.some(({ status }) => status === 200))
    const { order_id: id, payment_method: method } = (await shop.call(`quotes/${quote.id}`)).body.quote
    assert.deepEqual([method, await stateOf(id), await charged()], ['transfer', 'paid/ready', 1])
    await shop.dispatch(10)
    assert.match((await rows('SELECT data_json FROM invoices WHERE order_id = ?', id))[0].data_json, /transferencia/i)
    const before = stripe.requests.length
    const refund = { id: crypto.randomUUID(), items: 'all', amount_minor: 50000, refunded_minor: 0 }
    const { body } = await shop.call(`orders/${id}/refund`, refund)
    assert.deepEqual([body.refund.status, await stateOf(id), stripe.requests.length], ['done', 'refunded/cancelled', before])
    assert.equal((await shop.call(`orders/${id}/refund`, refund)).body.order.refunded_minor, 50000)
  })
})

describe('the cart asks for it', () => {
  const submit = async (shop: ReturnType<typeof site>, cart: unknown) => {
    const data = new FormData()
    const id = crypto.randomUUID()
    for (const [name, value] of Object.entries({ _submission_id: id, _page: '/', _form: 'presupuesto', _started: String(Date.now() - 60_000), Nombre: 'Persona Ficticia', Correo: 'compra@example.invalid', Mensaje: 'Para una pared de 3 m', Carrito: JSON.stringify(cart) })) data.append(name, value)
    const packed = new Response(data)
    const body = await packed.arrayBuffer()
    const response = await shop.worker.fetch(new Request(`${ORIGIN}/api/forms/submit`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json', 'content-type': packed.headers.get('content-type')!, 'content-length': String(body.byteLength) }, body }), quoteEnv(), { waitUntil () {} } as any)
    return { id, status: response.status, body: await response.json<any>() }
  }

  test('the form keeps names and prices of the catalog, and the panel starts the quote from them', async () => {
    const shop = site()
    const sent = await submit(shop, { items: [{ id: QUOTE, quantity: 1 }, { id: PLAIN, quantity: 3 }], country: 'ES', postalCode: '35001' })
    assert.equal(sent.status, 200, JSON.stringify(sent.body))
    const [row] = await bindings.FORMS_DB.prepare('SELECT fields FROM forms_submissions WHERE id = ?').bind(sent.id).all<any>().then(answer => answer.results)
    assert.match(row.fields, /3 × Taza \(TAZA-01\) · 37,50/)
    const { requests, setup } = (await shop.call('quotes')).body
    assert.deepEqual([requests[0].id, requests[0].customer, requests[0].country, requests[0].postal_code], [sent.id, { name: 'Persona Ficticia', email: 'compra@example.invalid' }, 'ES', '35001'])
    assert.deepEqual(requests[0].lines, [{ product_id: PLAIN, description: 'Taza', quantity: 3, unit_minor: 1250 }, { product_id: QUOTE, description: 'Mural', quantity: 1, unit_minor: 0 }])
    assert.deepEqual([setup.transfer, setup.card, setup.taxes.length], [true, true, 2])
    const { status } = await shop.save(draft({ submission_id: sent.id }))
    assert.equal(status, 200)
    assert.deepEqual((await shop.call('quotes')).body.requests, [])
    // One quote for each request.
    assert.equal((await shop.save(draft({ submission_id: sent.id }))).body.error, 'quote_exists')
  })

  test('a cart that is not one is refused', async () => {
    const shop = site()
    for (const cart of [{}, { items: [] }, { items: [{ id: 'x', quantity: 1 }] }, 'texto']) assert.equal((await submit(shop, cart)).body.error, 'invalid_cart')
  })
})

describe('an unfinished purchase', () => {
  const recovery: Partial<ShopDefinition> = { recovery: { consentVersion: 'r1', delayMinutes: 0 } }
  const buy = async (shop: ReturnType<typeof site>, extra: Record<string, unknown> = { recovery_email: ' Compra@Example.invalid ' }) => {
    const created = await shop.checkout(await shop.checkoutBody([{ id: PLAIN, quantity: 2 }], undefined, extra))
    assert.equal(created.status, 201, JSON.stringify(created.body))
    return orderRow(created.body.order_id)
  }
  const expire = (shop: ReturnType<typeof site>, order: any) => shop.webhook(sessionEvent(order, { type: 'checkout.session.expired', paymentStatus: 'unpaid' }))
  const state = async () => (await rows('SELECT status, skip_reason FROM checkout_recoveries ORDER BY created_at, rowid')).map(row => row.skip_reason ?? row.status)

  test('one mail with the way back to the cart, and its address is erased after a month', async () => {
    const shop = site(recovery)
    const order = await buy(shop)
    assert.ok(!order.snapshot_json.toLowerCase().includes('compra@'))
    await expire(shop, order)
    await expire(shop, order)
    assert.deepEqual(await shop.dispatch(), { sent: 1 })
    assert.deepEqual(await shop.dispatch(), {})
    assert.equal(mails.length, 1)
    assert.ok(mails[0].text_body.includes(`${ORIGIN}/?commerce=cart&cart=${PLAIN}.2`), mails[0].text_body)
    assert.deepEqual(await state(), ['sent'])
    const at = now() + 31 * DAY
    await maintain(shop.env, db, shop.catalog, at)
    assert.equal((await rows('SELECT email FROM checkout_recoveries'))[0].email, null)
  })

  test('none to whoever bought, came back to it, was reminded this week, left, or did not ask', async () => {
    const shop = site({ ...recovery, contacts: { consentVersion: 'c1' } })
    await expire(shop, await buy(shop, {}))
    assert.deepEqual(await shop.dispatch(), {})
    // Bought later, with the same address in Stripe.
    const first = await buy(shop)
    await expire(shop, first)
    const second = await buy(shop, { promotions_accepted: true })
    await shop.webhook(sessionEvent(second))
    await db.prepare("UPDATE outbox SET status = 'delivered' WHERE event_type NOT LIKE 'buyer.recovery'").run()
    assert.deepEqual(await shop.dispatch(), { skipped: 1 })
    // A later attempt has its own turn.
    const third = await buy(shop, { recovery_email: 'otra@example.invalid' })
    await expire(shop, third)
    await db.prepare('UPDATE checkout_recoveries SET created_at = created_at - 5 WHERE order_id = ?').bind(third.id).run()
    const fourth = await buy(shop, { recovery_email: 'otra@example.invalid' })
    assert.deepEqual(await shop.dispatch(), { skipped: 1 })
    await expire(shop, fourth)
    assert.deepEqual(await shop.dispatch(), { sent: 1 })
    await expire(shop, await buy(shop, { recovery_email: 'otra@example.invalid' }))
    assert.deepEqual(await shop.dispatch(), { skipped: 1 })
    await db.prepare("INSERT INTO contacts (email, source, unsubscribed_at, created_at, updated_at) VALUES ('baja@example.invalid', 'order', 1, 1, 1)").run()
    await expire(shop, await buy(shop, { recovery_email: 'baja@example.invalid' }))
    assert.deepEqual(await shop.dispatch(), { skipped: 1 })
    assert.equal(mails.length, 1)
    assert.deepEqual((await state()).sort(), ['bought', 'later_attempt', 'recent_reminder', 'sent', 'unsubscribed'])
  })

  test('none when an older page is paid after leaving a newer one, nor when one may have arrived', async () => {
    const shop = site(recovery)
    const older = await buy(shop, {})
    const newer = await buy(shop)
    await expire(shop, newer)
    await shop.webhook(sessionEvent(older))
    // First opened, then left the other one, then paid.
    await db.prepare('UPDATE checkout_recoveries SET created_at = created_at + 5 WHERE order_id = ?').bind(newer.id).run()
    await db.prepare("UPDATE outbox SET created_at = created_at + 10 WHERE event_key LIKE ? || ':payment.%'").bind(older.id).run()
    await db.prepare("UPDATE outbox SET status = 'delivered' WHERE event_type NOT LIKE 'buyer.recovery'").run()
    assert.deepEqual(await shop.dispatch(), { skipped: 1 })
    // The provider took it and its answer was lost.
    const answer = stripe.others['api.smtp2go.com']
    stripe.others['api.smtp2go.com'] = async request => { await answer(request); throw new TypeError('network') }
    await expire(shop, await buy(shop, { recovery_email: 'duda@example.invalid' }))
    assert.deepEqual(await shop.dispatch(), { held: 1 })
    stripe.others['api.smtp2go.com'] = answer
    await expire(shop, await buy(shop, { recovery_email: 'duda@example.invalid' }))
    assert.deepEqual(await shop.dispatch(), { skipped: 1 })
    assert.equal(mails.length, 1)
  })

  test('bought while the mail was leaving: it stays', async () => {
    const shop = site(recovery)
    await expire(shop, await buy(shop))
    const second = await buy(shop, {})
    const { createMailer } = await import('../../server/mail/index.ts')
    const mailer = createMailer()
    // The provider hides the reason, like SMTP does.
    const send: typeof mailer.send = async request => {
      await shop.webhook(sessionEvent(second))
      await request.beforeSend!().catch(() => { throw new TypeError('connection lost') })
      throw new Error('it left')
    }
    const row = "SELECT status, last_error FROM outbox WHERE event_type = 'buyer.recovery'"
    assert.deepEqual(await dispatchNotices({ env: shop.env, db, catalog: shop.catalog, mailer: { ...mailer, send } }, { limit: 1 }), { skipped: 1 })
    assert.deepEqual(await rows(row), [{ status: 'delivered', last_error: 'skipped:bought' }])
  })

  test('another address is another purchase, and a wrong one is said', async () => {
    const shop = site(recovery)
    const body = await shop.checkoutBody([{ id: PLAIN, quantity: 1 }], undefined, { recovery_email: 'una@example.invalid' })
    const key = crypto.randomUUID()
    assert.equal((await shop.checkout(body, key)).status, 201)
    assert.equal((await shop.checkout({ ...body, recovery_email: 'otra@example.invalid' }, key)).body.error, 'idempotency_conflict')
    assert.equal((await shop.checkout({ ...body, recovery_email: 'no es' })).body.error, 'invalid_email')
  })
})

describe('contacts', () => {
  const secret = 'brevo-webhook-local-not-a-secret'
  const contacts: Partial<ShopDefinition> = { contacts: { consentVersion: 'c1', brevoListId: 7 } }
  const accept = async (shop: ReturnType<typeof site>, extra: Record<string, unknown> = { promotions_accepted: true }) => {
    const created = await shop.checkout(await shop.checkoutBody([{ id: PLAIN, quantity: 1 }], undefined, extra))
    const order = await orderRow(created.body.order_id)
    await shop.webhook(sessionEvent(order))
    await shop.settle()
    return order
  }
  const list = async (shop: ReturnType<typeof site>) => (await shop.call('contacts')).body.contacts.map((contact: any) => [contact.email, Boolean(contact.unsubscribed_at)])
  const hook = (shop: ReturnType<typeof site>, s: string, body: unknown = { event: 'unsubscribe', email: 'Compra@example.invalid' }) => shop.post(`audience/brevo?s=${s}`, body, { origin: '' })

  test('only who accepts, once paid; whoever left is not signed up again by the same order', async () => {
    const shop = site(contacts, quoteEnv({ BREVO_WEBHOOK_SECRET: secret }))
    await accept(shop, {})
    assert.deepEqual(await list(shop), [])
    const order = await accept(shop)
    assert.deepEqual(await list(shop), [['compra@example.invalid', false]])
    assert.equal((await hook(shop, 'otro-secreto-que-no-es-el-bueno')).status, 403)
    assert.equal((await hook(shop, secret)).status, 200)
    assert.deepEqual(await list(shop), [['compra@example.invalid', true]])
    await shop.webhook(sessionEvent(order))
    assert.deepEqual(await list(shop), [['compra@example.invalid', true]])
    // Accepting again later, in another purchase, does.
    await db.prepare('UPDATE contacts SET unsubscribed_at = unsubscribed_at - 100').run()
    await accept(shop)
    assert.deepEqual(await list(shop), [['compra@example.invalid', false]])
    // The first unsubscription again, late: it is older than the consent.
    assert.equal((await hook(shop, secret, { event: 'unsubscribe', email: 'compra@example.invalid', ts_event: now() - 50 })).status, 200)
    assert.deepEqual(await list(shop), [['compra@example.invalid', false]])
    assert.equal((await shop.call('contacts/unsubscribe', { email: 'compra@example.invalid' })).status, 200)
    assert.deepEqual(await list(shop), [['compra@example.invalid', true]])
    assert.equal((await shop.call('contacts/unsubscribe', { email: 'nadie@example.invalid' })).body.error, 'contact_not_found')
  })

  test('whoever left Brevo between ticking the box and paying is not signed up', async () => {
    const shop = site(contacts, quoteEnv({ BREVO_WEBHOOK_SECRET: secret }))
    const created = await shop.checkout(await shop.checkoutBody([{ id: PLAIN, quantity: 1 }], undefined, { promotions_accepted: true }))
    const order = await orderRow(created.body.order_id)
    assert.equal((await hook(shop, secret, { event: 'unsubscribe', email: 'compra@example.invalid', ts_event: now() + 5 })).status, 200)
    // Whoever never accepted here is not a contact.
    assert.deepEqual(await list(shop), [])
    await shop.webhook(sessionEvent(order))
    await shop.settle()
    assert.equal((await rows('SELECT unsubscribed_at FROM contacts'))[0].unsubscribed_at > 0, true)
    assert.ok((await list(shop)).every(([, left]: [string, boolean]) => left))
    await db.prepare('UPDATE contacts SET unsubscribed_at = unsubscribed_at - 100').run()
    await accept(shop)
    assert.deepEqual(await list(shop), [['compra@example.invalid', false]])
  })

  test('Brevo learns both, and never of a test order', async () => {
    const calls: Array<[string, any]> = []
    stripe.others['api.brevo.com'] = async request => {
      calls.push([new URL(request.url).pathname, await request.json()])
      return Response.json({}, { status: 201 })
    }
    const test_ = site(contacts, quoteEnv({ BREVO_API_KEY: 'local-not-a-secret' }))
    const order = await accept(test_)
    await test_.dispatch(10)
    assert.equal(calls.length, 0)
    // The same order in the live shop.
    await db.exec('DROP TRIGGER IF EXISTS orders_snapshot_immutable')
    await db.prepare("UPDATE orders SET snapshot_json = json_remove(snapshot_json, '$.test')").run()
    await db.prepare("UPDATE outbox SET status = 'pending', next_attempt_at = 0 WHERE event_type = 'audience.sync'").run()
    const env = quoteEnv({ COMMERCE_ENV: 'live', STRIPE_SECRET_KEY: 'rk_live_local', BREVO_API_KEY: 'local-not-a-secret' })
    await dispatchNotices({ env, db, catalog: test_.catalog }, { limit: 5 })
    assert.deepEqual([calls.length, ...calls.map(([path, body]) => [path, body.email, body.listIds])], [1, ['/v3/contacts', 'compra@example.invalid', [7]]])
    const live = site(contacts, env)
    await live.call('contacts/unsubscribe', { email: 'compra@example.invalid' })
    await live.dispatch(5)
    assert.deepEqual(calls[1], ['/v3/contacts/lists/7/contacts/remove', { emails: ['compra@example.invalid'] }])
    assert.ok(!JSON.stringify(await rows("SELECT * FROM outbox WHERE order_id = ? AND event_type LIKE 'audience.%'", order.id)).includes('@'))
    // Unsubscribed while Brevo was still adding it: the last call takes it out.
    await db.prepare('UPDATE contacts SET unsubscribed_at = NULL').run()
    await db.prepare("UPDATE outbox SET status = 'pending', next_attempt_at = 0 WHERE event_type = 'audience.sync'").run()
    calls.length = 0
    const brevo = stripe.others['api.brevo.com']
    stripe.others['api.brevo.com'] = async request => {
      if (!calls.length) await db.prepare('UPDATE contacts SET unsubscribed_at = ?').bind(now()).run()
      return brevo(request)
    }
    assert.deepEqual(await live.dispatch(1), { synced: 1 })
    assert.deepEqual(calls.map(([path]) => path), ['/v3/contacts', '/v3/contacts/lists/7/contacts/remove'])
  })
})

test('the buyer of an old quote is erased, and the quote stays', async () => {
  const shop = site({ deliveryRetentionDays: 30 })
  const unpaid = await shop.sent()
  const paid = await shop.sent()
  await shop.pay(paid.link)
  await shop.charge(paid.id)
  await maintain(shop.env, db, shop.catalog, now() + 60 * DAY)
  const { data, total_minor: total } = (await shop.call(`quotes/${unpaid.id}`)).body.quote
  assert.deepEqual([data.customer.name, data.customer.email, data.customer.country, total], ['', '', 'ES', 50000])
})

test('a shop without quotes answers so everywhere, and its products of finite stock are untouched', async () => {
  const buyer = client(catalogWith(definition), quoteEnv())
  const response = await buyer.server.fetch(new Request(`${ORIGIN}/api/commerce/quote/${'a'.repeat(43)}`), quoteEnv())
  assert.equal(response.status, 404)
  const shop = site()
  const quote = await shop.sent(draft({ lines: [{ product_id: SCARCE, description: 'Lámina', quantity: 9, unit_minor: 3000 }] }))
  await shop.pay(quote.link)
  const order = await shop.charge(quote.id)
  assert.equal(await stateOf(order.id), 'paid/ready')
  assert.deepEqual(await rows('SELECT * FROM stock_reservations'), [])
  await shop.webhook(refundEvent(order, 27000))
  assert.equal(await stateOf(order.id), 'refunded/cancelled')
})

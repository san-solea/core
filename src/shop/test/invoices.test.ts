import assert from 'node:assert/strict'
import { applyD1Migrations } from 'cloudflare:test'
import { env as bindings } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { composeSiteWorker } from '../../astro/site-worker.ts'
import { ADMIN_TOKEN, manifest as formsManifest } from '../../server/forms/test/helpers.ts'
import { openSession } from '../../server/access/people.ts'
import type { Manifest } from '../../server/types.ts'
import { storefrontOf } from '../build.ts'
import type { InvoicesDefinition, ShopDefinition } from '../index.ts'
import { qrToPdf } from '../qr.ts'
import { validTaxId } from '../server/fiscal-buyer.ts'
import { buildAmountCreditNoteData, buildCreditNoteData, buildInvoiceData, buildReplacementCreditData, buildReplacementData, openTaxes } from '../server/invoice-data.ts'
import { renderInvoicePdf } from '../server/invoice-pdf.ts'
import type { InvoiceData, InvoiceRow } from '../server/invoice-pdf.ts'
import { issueInvoice, issueOrderInvoice } from '../server/invoices.ts'
import type { OwnInvoices } from '../server/invoices.ts'
import { HELD, dispatchNotices } from '../server/notices.ts'
import { svgToPdf } from '../svg-pdf.ts'
import type { InvoicesConfig, ShopEnv } from '../types.ts'
import { ORIGIN, PLAIN, asReal, catalogWith, client, fakeStripe, orderRow, products, refundEvent, resetDatabase, rows, sessionEvent, shopEnv } from './helpers.ts'
import type { FakeStripe } from './helpers.ts'
import sansoul from './sansoul-invoices.json' with { type: 'json' }

const db = bindings.COMMERCE_DB
const now = () => Math.floor(Date.now() / 1000)
const OWNER = 'tienda@example.test'
const BOOK = '55555555-5555-4555-8555-555555555555'
const NIF = '12345678Z'
const seller = { name: 'Titular Ficticia', taxId: '00000000T', address: ['Calle Inventada 4', '30000 Ciudad (Provincia)'] }
const own: InvoicesDefinition = { issuer: 'own', series: { simplified: 'WEB', simplifiedCredit: 'RWEB', full: 'FWEB', fullCredit: 'RFWEB' } }
// One product at another rate, to tell the taxes of each line apart.
const items = [...products, { file: 'products/libro.md', data: { id: BOOK, sku: 'LIBRO-01', name: 'Libro', price: 19.95, weightGrams: 300, tax: 'books' } }]
const iva = (ratePercent: number) => ({ mode: 'inclusive', ratePercent }) as const
const destinations: ShopDefinition['destinations'] = { ES: { tax: iva(21), taxClasses: { books: iva(4) }, shipping: { amount: 6, tax: iva(21) }, excludedPostalPrefixes: ['35', '38'] } }
const manifest: Manifest = { ...formsManifest, repo: 'acme/web', access: { branch: 'main', paths: ['src/content'], extensions: ['md'] } }
const year = String(new Date().getFullYear())

let stripe: FakeStripe
let mails: any[]
let sessions: Record<'editor' | 'forms', string>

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
  stripe = fakeStripe()
  stripe.others['api.smtp2go.com'] = async request => {
    mails.push(await request.json())
    return Response.json({ data: { succeeded: 1, failed: 0, email_id: `m${mails.length}` } })
  }
})
afterEach(() => stripe.restore())

function site (invoices: InvoicesDefinition | null = own, overrides: Partial<ShopEnv> = {}, shop: Partial<ShopDefinition> = {}) {
  const env = shopEnv({
    FORMS_DB: bindings.FORMS_DB,
    FORMS_ADMIN_TOKEN: ADMIN_TOKEN,
    COMMERCE_NOTIFY_TO: OWNER,
    COMMERCE_NOTIFY_ACCOUNT: 'avisos',
    MAIL_ACCOUNTS: JSON.stringify({ avisos: { provider: 'smtp2go', sender: 'web@example.test', secret: 'api-local-not-a-secret' } }),
    ...overrides
  })
  const catalog = catalogWith({ destinations, seller, ...(invoices && { invoices }), ...shop }, items) as OwnInvoices
  const buyer = client(catalog, env)
  const worker = composeSiteWorker({ forms: manifest, shop: buyer.server }, () => new Response('site'))
  const request = async (method: string, path: string, body?: unknown, auth = `GitHub ${sessions.editor}`) => {
    const pending: Promise<unknown>[] = []
    const response = await worker.fetch(new Request(`${ORIGIN}/api/commerce/admin/${path}`, {
      method,
      headers: { authorization: auth, origin: ORIGIN, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }), env, { waitUntil: (promise: Promise<unknown>) => { pending.push(promise) } } as unknown as ExecutionContext)
    await Promise.all(pending)
    return response
  }
  const answer = async (response: Response) => ({ status: response.status, body: await response.json<any>() })
  // Not by its own address here: each test decides when the outbox moves.
  stripe.others['tienda.example'] = () => new Response(null, { status: 204 })
  const dispatch = (at = now()) => dispatchNotices({ env, db, catalog, now: () => at }, { limit: 40 })
  const paid = async (cart: unknown = [{ id: PLAIN, quantity: 1 }], options?: Parameters<typeof sessionEvent>[1]) => {
    const { order } = await buyer.buy(cart)
    assert.equal((await buyer.webhook(sessionEvent(order, options))).status, 200)
    return order
  }
  const sold = async (...args: Parameters<typeof paid>) => {
    const order = await paid(...args)
    await dispatch()
    return order
  }
  const get = async (path: string, auth?: string) => answer(await request('GET', path, undefined, auth))
  // As the panel does: with the amounts it has just read.
  const refund = async (id: string, units: Array<[string, number]> | 'all') => {
    const { order } = (await get(`orders/${id}`)).body
    const amount = units === 'all' ? order.total_minor - order.refunded_minor : units.reduce((sum, [item, quantity]) => sum + order.refundable.find((line: any) => line.item === item).steps[quantity - 1], 0)
    const { status, body } = await answer(await request('POST', `orders/${id}/refund`, { id: crypto.randomUUID(), refunded_minor: order.refunded_minor, amount_minor: amount, items: units === 'all' ? units : units.map(([item, quantity]) => ({ item, quantity })), reason: 'Prueba' }))
    assert.equal(status, 200, JSON.stringify(body))
    await dispatch()
    return amount
  }
  return { ...buyer, env, catalog, request, dispatch, paid, sold, get, send: async (path: string, body: unknown = {}, auth?: string) => answer(await request('POST', path, body, auth)), refund }
}

const documents = async (orderId: string): Promise<Array<InvoiceRow & { data: InvoiceData, text: string }>> => (await rows('SELECT * FROM invoices WHERE order_id = ? ORDER BY id', orderId)).map(row => ({ ...row, data: JSON.parse(row.data_json), text: `${row.series}-${row.number}` }))
const pending = async (orderId: string) => Object.fromEntries((await rows("SELECT event_type, status, last_error, next_attempt_at FROM outbox WHERE order_id = ? AND event_type LIKE 'invoice.%' ORDER BY event_type, event_key", orderId)).map(row => [row.event_type, row.status === 'pending' && row.next_attempt_at === HELD ? `held:${row.last_error}` : row.last_error ? `${row.status}:${row.last_error}` : row.status]))
const taxes = (data: InvoiceData) => Object.fromEntries(data.taxes.map(group => [group.rateBps / 100, [group.baseMinor, group.taxMinor]]))
const sum = (list: InvoiceRow[]) => list.reduce((total, row) => total + row.total_minor, 0)
const latin1 = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), byte => String.fromCharCode(byte)).join('')

describe('the same documents as SanSoul', () => {
  const { series, itemLabel, exemptNote, footer } = sansoul.config
  const config: InvoicesConfig = {
    language: 'es',
    timezone: 'Europe/Madrid',
    series: { simplified: series.prefix, simplifiedCredit: series.creditPrefix, full: series.fullPrefix, fullCredit: series.fullCreditPrefix },
    yearly: true,
    digits: 4,
    start: 1,
    itemLabel,
    exemptNote,
    footer,
    countries: { ES: 'España' },
    buyer: 'always',
    logo: svgToPdf(sansoul.logo),
    qr: qrToPdf(sansoul.address)
  }
  const { sold, later, buyer } = sansoul
  const theirs = sansoul.documents as unknown as Record<string, Omit<InvoiceRow, 'data_json'> & { data: InvoiceData, sha256: string, plain: string }>
  const rowOf = (name: string): InvoiceRow => ({ ...theirs[name], data_json: JSON.stringify(theirs[name].data) })
  // Up to its index, which only counts bytes.
  const print = async (row: InvoiceRow, config?: InvoicesConfig) => {
    const [drawing] = latin1(renderInvoicePdf(row, config)).split('\nxref\n')
    const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(drawing, letter => letter.charCodeAt(0)))
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  }

  test('say the same', () => {
    const context = (name: string, issuedAt: number) => ({ invoice: rowOf(name), config, issuedAt })
    const ours: Record<string, InvoiceData> = {
      ...Object.fromEntries(Object.entries(sansoul.orders).map(([name, order]) => [name, buildInvoiceData({ order, seller: sansoul.config.seller, config, issuedAt: sold })])),
      creditPlain: buildCreditNoteData(context('plain', later)),
      creditCompany: buildCreditNoteData(context('company', sold)),
      amountMixed: buildAmountCreditNoteData(context('mixed', sold), 1001, openTaxes(rowOf('mixed'), [])),
      replacement: buildReplacementData(rowOf('plain'), buyer, config, later),
      replacementCredit: buildReplacementCreditData(rowOf('creditPlain'), rowOf('replacement'), config, later)
    }
    ours.draft = ours.replacement
    assert.deepEqual(Object.keys(ours).sort(), Object.keys(theirs).sort())
    for (const [name, data] of Object.entries(ours)) assert.deepEqual(data, theirs[name].data, name)
  })

  test('and are drawn the same, with and without logo and QR', async () => {
    for (const [name, document] of Object.entries(theirs)) {
      assert.equal(await print(rowOf(name), config), document.sha256, name)
      assert.equal(await print(rowOf(name)), document.plain, `${name}, plain`)
    }
  })
})

describe('issuing', () => {
  test('a sale gives its invoice, in the mail to the buyer', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 2 }, { id: BOOK, quantity: 1 }])
    const [invoice, ...rest] = await documents(order.id)
    assert.equal(rest.length, 0)
    assert.equal(invoice.text, `PRUEBA-WEB-${year}-1`)
    assert.equal(invoice.total_minor, order.amount_total_minor)
    assert.equal(invoice.data.simplified, true)
    assert.deepEqual(taxes(invoice.data), { 21: [2562, 538], 4: [1918, 77] })
    const mail = mails.find(({ subject }) => subject.includes('actura'))
    assert.deepEqual(mail.to, [OWNER], 'a test shop writes to nobody else')
    assert.deepEqual(mail.attachments.map((file: any) => [file.filename, file.mimetype]), [[`PRUEBA-WEB-${year}-0001.pdf`, 'application/pdf']])
    assert.ok(atob(mail.attachments[0].fileblob).startsWith('%PDF-1.'))
    assert.deepEqual(await pending(order.id), { 'invoice.buyer': 'delivered', 'invoice.issue': 'delivered' })
    assert.deepEqual((await rows('SELECT invoice_id, destination, link FROM invoice_deliveries')), [{ invoice_id: invoice.id, destination: 'buyer', link: null }])
    // Repeating the event of Stripe gives nothing else.
    await shop.webhook(sessionEvent(order))
    await shop.dispatch()
    assert.equal((await documents(order.id)).length, 1)
  })

  test('a company that gave its tax ID when paying gets a full one, in its own series', async () => {
    const shop = site(own, {}, { taxId: true })
    const order = await shop.sold(undefined, { object: { customer_details: { email: 'compra@example.invalid', name: 'Persona Ficticia', business_name: 'Empresa Inventada, S. L.', tax_ids: [{ type: 'es_cif', value: 'B12345674' }], address: { line1: 'Calle Falsa 1', city: 'Ciudad', postal_code: '28001', country: 'ES' } } } })
    const [invoice] = await documents(order.id)
    assert.equal(invoice.text, `PRUEBA-FWEB-${year}-1`)
    assert.equal(invoice.data.customer.taxId, 'B12345674')
    assert.equal(invoice.data.netPrices, true)
    assert.equal((await shop.get(`orders/${order.id}`)).body.order.can_add_tax_id, null)
  })

  test('many at once neither repeat nor skip a number', async () => {
    const shop = site()
    const orders = []
    for (let index = 0; index < 8; index++) orders.push(await shop.paid())
    // The same one twice too, as two invocations attending the same order.
    await Promise.all([...orders, ...orders].map(order => issueOrderInvoice(db, shop.catalog, order.id, now())))
    const numbers = (await rows('SELECT number FROM invoices ORDER BY number')).map(row => row.number)
    assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8])
    assert.equal((await rows("SELECT 1 FROM outbox WHERE event_type = 'invoice.buyer'")).length, 8)
    // One that is not written takes no number.
    const [{ data }] = await documents(orders[0].id)
    assert.equal(await issueInvoice(db, shop.catalog, { orderId: orders[0].id, kind: 'invoice', reference: 'other', data, issuedAt: now(), when: '0' }), null)
    const next = await issueInvoice(db, shop.catalog, { orderId: orders[0].id, kind: 'invoice', reference: 'other', data, issuedAt: now() })
    assert.equal(next!.number, 9)
  })

  test('cannot be edited nor deleted', async () => {
    const shop = site()
    const order = await shop.sold()
    for (const sql of ['UPDATE invoices SET total_minor = 1', "UPDATE invoices SET data_json = '{}'", 'UPDATE invoices SET number = 50', 'DELETE FROM invoices']) await assert.rejects(db.prepare(sql).run(), /invoice_immutable/, sql)
    for (const method of ['PUT', 'PATCH', 'DELETE']) assert.ok((await shop.request(method, `orders/${order.id}/invoices/1`)).status >= 400, method)
    assert.equal((await documents(order.id)).length, 1)
  })

  test('starts each year and where the shop says', async () => {
    const shop = site({ ...own, start: 41, digits: 6 })
    const [first, second, third] = [await shop.paid(), await shop.paid(), await shop.paid()]
    // Still 2026 in UTC, already 2027 in Madrid.
    const eve = Date.UTC(2026, 11, 31, 23, 30) / 1000
    const numbers = []
    for (const [order, at] of [[first, eve - 3600], [second, eve], [third, eve + 60]] as const) {
      const row = await issueOrderInvoice(db, shop.catalog, order.id, at)
      numbers.push([row.series, row.number, JSON.parse(row.data_json).date])
    }
    assert.deepEqual(numbers, [['PRUEBA-WEB-2026', 41, '2026-12-31'], ['PRUEBA-WEB-2027', 41, '2027-01-01'], ['PRUEBA-WEB-2027', 42, '2027-01-01']])
    const plain = site({ ...own, yearly: false, series: { simplified: 'A', simplifiedCredit: 'B', full: 'C', fullCredit: 'D' } })
    const [row] = await documents((await plain.sold()).id)
    assert.equal(row.text, 'PRUEBA-A-1')
  })

  test('an order to review waits for the shop', async () => {
    const shop = site()
    const order = await shop.sold(undefined, { postalCode: '35001' })
    assert.equal((await documents(order.id)).length, 0)
    assert.equal((await shop.send(`orders/${order.id}/review`, { refunded_minor: 0 })).status, 200)
    await shop.dispatch()
    assert.equal((await documents(order.id)).length, 1)
  })

  test("with 'none', or without saying it, nothing is issued", async () => {
    for (const invoices of [null, { issuer: 'none' } as const, { ...own, issuer: 'none' } as const]) {
      const shop = site(invoices)
      const order = await shop.sold([{ id: PLAIN, quantity: 2 }])
      await shop.refund(order.id, [[PLAIN, 1]])
      await shop.webhook(refundEvent(order, order.amount_total_minor))
      await shop.dispatch()
      const { body } = await shop.get(`orders/${order.id}`)
      assert.deepEqual([body.order.invoices, body.order.can_invoice, body.order.can_add_tax_id], [[], false, null])
      for (const [action, payload] of [['invoice', {}], ['taxid', { tax_id: NIF }]] as const) assert.deepEqual(await shop.send(`orders/${order.id}/${action}`, payload), { status: 409, body: { error: 'invoices_not_issued' } })
    }
    assert.deepEqual([(await rows('SELECT 1 FROM invoices')).length, (await rows("SELECT 1 FROM outbox WHERE event_type LIKE 'invoice.%'")).length], [0, 0])
  })

  test('sales from before are only invoiced by hand', async () => {
    const before = site(null)
    const order = await before.sold([{ id: PLAIN, quantity: 2 }])
    const shop = site()
    await shop.refund(order.id, [[PLAIN, 1]])
    assert.equal((await documents(order.id)).length, 0)
    assert.equal((await shop.get(`orders/${order.id}`)).body.order.can_invoice, true)
    const pressed = await Promise.all([shop.send(`orders/${order.id}/invoice`), shop.send(`orders/${order.id}/invoice`)])
    assert.deepEqual(pressed.map(({ status }) => status), [200, 200])
    await shop.dispatch()
    // With the note of what had been returned before.
    assert.deepEqual((await documents(order.id)).map(row => row.total_minor), [3100, -1250])
    await shop.refund(order.id, [[PLAIN, 1]])
    const list = await documents(order.id)
    assert.deepEqual(list.map(row => [row.kind, row.total_minor]), [['invoice', 3100], ['credit_note', -1250], ['credit_note', -1250]])
    const unpaid = (await shop.buy()).order
    assert.deepEqual(await shop.send(`orders/${unpaid.id}/invoice`), { status: 409, body: { error: 'invoice_order_not_paid' } })
  })
})

describe('refunds', () => {
  test('by item: each line with its own tax, until it adds up to the invoice', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 3 }, { id: BOOK, quantity: 2 }])
    const [invoice] = await documents(order.id)
    await shop.refund(order.id, [[BOOK, 1]])
    await shop.refund(order.id, [[PLAIN, 2], ['shipping', 1]])
    let notes = (await documents(order.id)).slice(1)
    assert.deepEqual(notes.map(note => note.text), [`PRUEBA-RWEB-${year}-1`, `PRUEBA-RWEB-${year}-2`])
    assert.deepEqual(notes[0].data.lines.map(line => [line.description, line.quantity, line.totalMinor]), [['Libro', 1, -1995]])
    assert.deepEqual(taxes(notes[0].data), { 4: [-1918, -77] })
    assert.deepEqual(notes[1].data.lines.map(line => [line.description, line.quantity, line.totalMinor]), [['Taza', 2, -2500]])
    assert.equal(notes[1].data.shipping!.totalMinor, -600)
    assert.deepEqual(Object.keys(taxes(notes[1].data)), ['21'])
    for (const note of notes) assert.deepEqual(note.data.rectifies, { number: `PRUEBA-WEB-${year}-0001`, date: invoice.data.date })
    await shop.refund(order.id, 'all')
    notes = (await documents(order.id)).slice(1)
    assert.equal(sum(notes), -invoice.total_minor)
    // To the cent in each rate.
    for (const [index, group] of invoice.data.taxes.entries()) {
      const returned = notes.flatMap(note => note.data.taxes).filter(({ rateBps }) => rateBps === group.rateBps)
      assert.deepEqual([returned.reduce((total, { baseMinor }) => total + baseMinor, 0), returned.reduce((total, { taxMinor }) => total + taxMinor, 0)], [-group.baseMinor, -group.taxMinor], String(index))
    }
  })

  test('everything at once: the invoice, in negative', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 1 }, { id: BOOK, quantity: 1 }])
    await shop.refund(order.id, 'all')
    const [invoice, note] = await documents(order.id)
    assert.equal(note.total_minor, -invoice.total_minor)
    assert.deepEqual(note.data.lines.map(line => line.description), ['Taza', 'Libro'])
    assert.ok(mails.some(({ attachments }) => attachments?.[0]?.filename === `PRUEBA-RWEB-${year}-0001.pdf`))
  })

  test('from Stripe, by amount; from then on the rest is only returned whole', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 2 }, { id: BOOK, quantity: 1 }])
    await shop.refund(order.id, [[PLAIN, 1]])
    await shop.webhook(refundEvent(order, 2250))
    await shop.dispatch()
    assert.deepEqual(await shop.send(`orders/${order.id}/refund`, { id: crypto.randomUUID(), refunded_minor: 2250, amount_minor: 1995, items: [{ item: BOOK, quantity: 1 }] }), { status: 409, body: { error: 'refund_only_whole' } })
    await shop.refund(order.id, 'all')
    const [invoice, first, second, last] = await documents(order.id)
    assert.deepEqual([first.total_minor, second.total_minor], [-1250, -1000])
    assert.equal(first.data.lines[0].description, 'Taza')
    assert.equal(second.data.lines.length, 2, 'one line per rate')
    assert.equal(sum([first, second, last]), -invoice.total_minor)
    for (const { rateBps, baseMinor, taxMinor } of invoice.data.taxes) {
      const returned = [first, second, last].flatMap(note => note.data.taxes).filter(group => group.rateBps === rateBps)
      assert.deepEqual([returned.reduce((total, group) => total + group.baseMinor, 0), returned.reduce((total, group) => total + group.taxMinor, 0)], [-baseMinor, -taxMinor])
    }
  })

  test('two attended the other way round, or twice, give one note each', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 3 }])
    await shop.webhook(refundEvent(order, 500))
    await shop.webhook(refundEvent(order, 1200))
    const yesterday = now() - 86400
    await db.prepare("UPDATE outbox SET created_at = ? WHERE event_key LIKE '%:payment.refund:500'").bind(yesterday).run()
    await db.prepare("UPDATE outbox SET next_attempt_at = ? WHERE event_key LIKE '%:invoice.credit:500'").bind(now() + 60).run()
    await shop.dispatch()
    await Promise.all([shop.dispatch(now() + 120), shop.dispatch(now() + 120)])
    const [, ...notes] = await documents(order.id)
    assert.deepEqual(notes.map(note => [note.number, note.total_minor]), [[1, -500], [2, -700]])
    // Each one with the day its money went back, if it was not the day of the note.
    assert.deepEqual(notes.map(note => Boolean(note.data.operationDate)), [true, false])
    assert.deepEqual((await rows("SELECT status FROM outbox WHERE event_type = 'invoice.credit'")).map(row => row.status), ['delivered', 'delivered'])
  })

  test('one of the panel still without confirmation is not taken for another of the same amount', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 1 }, { id: BOOK, quantity: 1 }])
    stripe.mode = 'unsent'
    await shop.send(`orders/${order.id}/refund`, { id: crypto.randomUUID(), refunded_minor: 0, amount_minor: 1995, items: [{ item: BOOK, quantity: 1 }] })
    stripe.mode = 'ok'
    assert.deepEqual((await rows('SELECT status FROM refunds')).map(row => row.status), ['requested'])
    // Nor can the invoice be replaced meanwhile.
    assert.equal((await shop.get(`orders/${order.id}`)).body.order.can_add_tax_id, null)
    assert.equal((await shop.send(`orders/${order.id}/taxid`, { tax_id: NIF })).body.error, 'replacement_after_refund')
    await shop.webhook(refundEvent(order, 1995))
    await shop.dispatch()
    assert.equal((await documents(order.id)).length, 1)
    assert.equal((await pending(order.id))['invoice.credit'], 'pending:refund_unconfirmed')
    await db.prepare("UPDATE refunds SET status = 'failed', error = 'refund_not_made'").run()
    await shop.dispatch(now() + 60)
    const [, note] = await documents(order.id)
    assert.deepEqual([note.total_minor, note.data.lines.length], [-1995, 2], 'by amount: nobody knows what for')
  })

  test('before the notice of the payment: they wait to know whose they are', async () => {
    const shop = site({ ...own, buyer: 'requested' }, {}, { taxId: true })
    const { order } = await shop.buy()
    await shop.webhook(refundEvent(order, order.amount_total_minor))
    await shop.dispatch()
    assert.deepEqual(await documents(order.id), [])
    assert.equal((await pending(order.id))['invoice.credit'], 'pending:buyer_unknown')
    // Hours later it stops trying, but not for good.
    await db.prepare("UPDATE outbox SET attempts = 11, next_attempt_at = 0 WHERE event_type = 'invoice.credit'").run()
    await shop.dispatch()
    assert.equal((await pending(order.id))['invoice.credit'], 'held:buyer_unknown')
    await shop.webhook(sessionEvent(order, { object: { customer_details: { email: 'compra@example.invalid', name: 'Persona Ficticia', business_name: 'Empresa Inventada, S. L.', tax_ids: [{ type: 'es_cif', value: 'B12345674' }], address: { line1: 'Calle Falsa 1', city: 'Ciudad', postal_code: '28001', country: 'ES' } } } }))
    await shop.dispatch()
    assert.deepEqual((await documents(order.id)).map(row => [row.series, row.data.customer.taxId, row.total_minor]), [[`PRUEBA-FWEB-${year}`, 'B12345674', order.amount_total_minor], [`PRUEBA-RFWEB-${year}`, 'B12345674', -order.amount_total_minor]])
    assert.equal(mails.filter(mail => mail.attachments?.length).length, 2)
  })

  test('before the invoice: both come out, in order', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 1 }])
    await shop.webhook(refundEvent(order, order.amount_total_minor))
    await shop.dispatch()
    assert.deepEqual((await documents(order.id)).map(row => row.total_minor), [order.amount_total_minor, -order.amount_total_minor])
  })
})

describe('a tax ID given later', () => {
  const buyer = { tax_id: '12345678-z', name: 'Empresa Inventada, S. L.', address: ['Calle Nueva 3', '28002 Madrid'] }

  test('issues the full invoice that takes its place', async () => {
    const shop = site()
    const order = await shop.sold()
    const { body } = await shop.get(`orders/${order.id}`)
    assert.deepEqual(body.order.can_add_tax_id, { name: 'Persona Ficticia', address: ['Calle Inventada 1', '28001 Ciudad', 'España'] })
    const draft = await shop.request('POST', `orders/${order.id}/taxid`, { ...buyer, draft: true })
    assert.equal(draft.headers.get('content-type'), 'application/pdf')
    assert.match(latin1(await draft.arrayBuffer()), /BORRADOR/)
    assert.equal((await documents(order.id)).length, 1, 'looking takes no number')
    const pressed = await Promise.all([shop.send(`orders/${order.id}/taxid`, buyer), shop.send(`orders/${order.id}/taxid`, buyer)])
    assert.deepEqual(pressed.map(({ status }) => status), [200, 200])
    await shop.dispatch()
    const [simplified, full, ...rest] = await documents(order.id)
    assert.equal(rest.length, 0)
    assert.equal(full.text, `PRUEBA-FWEB-${year}-1`)
    assert.deepEqual(full.data.replaces, { number: `PRUEBA-WEB-${year}-0001`, date: simplified.data.date })
    assert.deepEqual(full.data.customer, { name: buyer.name, address: buyer.address, taxId: NIF })
    assert.deepEqual([full.total_minor, taxes(full.data)], [simplified.total_minor, taxes(simplified.data)])
    assert.equal(simplified.data.customer.taxId, undefined)
    const after = (await shop.get(`orders/${order.id}`)).body.order
    assert.deepEqual(after.invoices.map((row: any) => [row.number, row.replaced_by, row.deliveries.length]), [[`PRUEBA-WEB-${year}-0001`, `PRUEBA-FWEB-${year}-0001`, 1], [`PRUEBA-FWEB-${year}-0001`, null, 1]])
    assert.equal(after.can_add_tax_id, null)
    // Another buyer would be a correction of a full invoice.
    assert.deepEqual(await shop.send(`orders/${order.id}/taxid`, { ...buyer, name: 'Otra Empresa' }), { status: 409, body: { error: 'replacement_exists' } })
  })

  test('a refund after that corrects the first and replaces its note', async () => {
    const shop = site()
    const order = await shop.sold([{ id: PLAIN, quantity: 2 }])
    await shop.send(`orders/${order.id}/taxid`, buyer)
    await shop.dispatch()
    mails = []
    await shop.refund(order.id, [[PLAIN, 1]])
    const [, full, note, negative, ...rest] = await documents(order.id)
    assert.equal(rest.length, 0)
    assert.deepEqual([note.text, negative.text], [`PRUEBA-RWEB-${year}-1`, `PRUEBA-FWEB-${year}-2`])
    assert.deepEqual([note.total_minor, negative.total_minor], [-1250, -1250])
    assert.deepEqual(negative.data.replaces, { number: `PRUEBA-RWEB-${year}-0001`, date: note.data.date, credit: true })
    assert.deepEqual(negative.data.customer, full.data.customer)
    // The buyer only receives the one with the tax ID.
    assert.deepEqual(mails.flatMap(mail => mail.attachments ?? []).map((file: any) => file.filename), [`PRUEBA-FWEB-${year}-0002.pdf`])
  })

  test('not after a refund, nor before the invoice, nor with a wrong number', async () => {
    const shop = site()
    const order = await shop.paid([{ id: PLAIN, quantity: 2 }])
    const send = async (body: unknown) => (await shop.send(`orders/${order.id}/taxid`, body)).body.error
    assert.equal(await send(buyer), 'invoice_not_issued')
    await shop.dispatch()
    assert.equal(await send({ ...buyer, tax_id: '12345678A' }), 'invalid_tax_id')
    assert.equal(await send({ ...buyer, name: ' ' }), 'invalid_name')
    assert.equal(await send({ ...buyer, address: [] }), 'invalid_address')
    assert.equal(await send({ ...buyer, address: ['uno\ndos'] }), 'invalid_address')
    await shop.webhook(refundEvent(order, 500))
    assert.equal(await send(buyer), 'replacement_after_refund')
    assert.equal((await documents(order.id)).length, 1)
  })

  test('at the same time as a refund, never both', async () => {
    const shop = site()
    for (let round = 0; round < 4; round++) {
      const order = await shop.sold([{ id: PLAIN, quantity: 2 }])
      const [asked] = await Promise.all([shop.send(`orders/${order.id}/taxid`, buyer), shop.webhook(refundEvent(order, 500))])
      await shop.dispatch()
      const list = await documents(order.id)
      // Replaced and then returned (four documents), or returned and refused (two).
      assert.deepEqual([asked.status, list.length], asked.status === 200 ? [200, 4] : [409, 2])
    }
  })

  test('checks the number of each kind of buyer', () => {
    for (const id of [NIF, 'ES12345678Z', 'X1234567L', 'Y1234567X', 'B12345674', 'ESB12345674', 'DE123456789', 'FR12345678901']) assert.ok(validTaxId(id), id)
    for (const id of ['', '12345678', '12345678A', 'X1234567A', 'B12345670', 'ES123', 'HOLA', 'DEABCDEFG', '1234567Z']) assert.ok(!validTaxId(id), id)
  })
})

describe('copies', () => {
  test('one more to the buyer: two clicks are one', async () => {
    const shop = site()
    const order = await shop.sold()
    const [{ id }] = await documents(order.id)
    mails = []
    const body = { id: crypto.randomUUID(), invoice_id: id, to: 'buyer' }
    await Promise.all([shop.send(`orders/${order.id}/resend`, body), shop.send(`orders/${order.id}/resend`, body)])
    await shop.dispatch()
    assert.equal(mails.length, 1)
    assert.equal((await shop.get(`orders/${order.id}`)).body.order.invoices[0].deliveries.length, 2)
    const other = await shop.sold()
    for (const [change, status, error] of [
      [{ invoice_id: 999 }, 404, 'invoice_not_found'],
      [{ to: 'drive' }, 409, 'drive_not_configured'],
      [{ to: 'nobody' }, 400, 'invalid_body'],
      [{ id: 'x' }, 400, 'invalid_body']
    ] as const) assert.deepEqual(await shop.send(`orders/${order.id}/resend`, { ...body, id: crypto.randomUUID(), ...change }), { status, body: { error } })
    assert.equal((await shop.send(`orders/${other.id}/resend`, { ...body, id: crypto.randomUUID() })).body.error, 'invoice_not_found', 'of another order')
  })

  test('the shop chooses which ones the buyer receives', async () => {
    for (const [buyer, count] of [['always', 2], ['full', 1], ['never', 0]] as const) {
      const shop = site({ ...own, buyer })
      const order = await shop.sold()
      await shop.send(`orders/${order.id}/taxid`, { tax_id: NIF })
      await shop.dispatch()
      assert.equal((await rows("SELECT 1 FROM outbox WHERE order_id = ? AND event_type = 'invoice.buyer'", order.id)).length, count, buyer)
      assert.equal((await documents(order.id)).length, 2)
    }
  })

  test('on request: only to whoever asked for it in the cart or gave a tax ID', async () => {
    const shop = site({ ...own, buyer: 'requested' }, {}, { taxId: true })
    const sent = async (id: string) => (await rows("SELECT 1 FROM outbox WHERE order_id = ? AND event_type = 'invoice.buyer'", id)).length
    const pay = async (extra: Record<string, unknown>, options?: Parameters<typeof sessionEvent>[1], web = shop) => {
      const { body, status } = await web.checkout(await web.checkoutBody([{ id: PLAIN, quantity: 1 }], undefined, extra))
      assert.equal(status, 201, JSON.stringify(body))
      const order = await orderRow(body.order_id)
      await web.webhook(sessionEvent(order, options))
      await web.dispatch()
      return order
    }
    const silent = await pay({})
    const declined = await pay({ invoice_requested: false })
    const asked = await pay({ invoice_requested: true })
    const company = await pay({}, { object: { customer_details: { email: 'compra@example.invalid', name: 'Persona Ficticia', business_name: 'Empresa Inventada, S. L.', tax_ids: [{ type: 'es_cif', value: 'B12345674' }], address: { line1: 'Calle Falsa 1', city: 'Ciudad', postal_code: '28001', country: 'ES' } } } })
    for (const [order, count] of [[silent, 0], [declined, 0], [asked, 1], [company, 1]] as const) {
      assert.equal((await documents(order.id)).length, 1, 'the shop has them all')
      assert.equal(await sent(order.id), count)
    }
    // Its credit note follows the same rule.
    for (const { id } of [silent, asked]) await shop.refund(id, 'all')
    assert.deepEqual([await sent(silent.id), await sent(asked.id)], [0, 2])
    // Whoever gives a tax ID later has asked for it.
    await shop.send(`orders/${declined.id}/taxid`, { tax_id: NIF })
    assert.equal(await sent(declined.id), 1)
    assert.equal((await shop.checkout(await shop.checkoutBody([{ id: PLAIN, quantity: 1 }], undefined, { invoice_requested: 'yes' }))).body.error, 'invalid_cart')
    // Kept only where it decides something.
    const always = site()
    assert.doesNotMatch((await pay({ invoice_requested: true }, undefined, always)).snapshot_json, /invoiceRequested/)
    assert.deepEqual([shop, always].map(web => storefrontOf(web.catalog).invoiceOnRequest), [true, false])
  })

  test('the PDF opens for whoever runs the shop, and nobody else', async () => {
    const shop = site()
    const order = await shop.sold()
    const [{ id }] = await documents(order.id)
    const path = `orders/${order.id}/invoices/${id}`
    const response = await shop.request('GET', path)
    assert.deepEqual([response.status, response.headers.get('content-type'), response.headers.get('content-disposition'), response.headers.get('cache-control')], [200, 'application/pdf', `attachment; filename="PRUEBA-WEB-${year}-0001.pdf"`, 'no-store'])
    assert.ok(latin1(await response.arrayBuffer()).startsWith('%PDF-1.'))
    for (const [auth, status] of [[`GitHub ${sessions.forms}`, 403], [`Bearer ${ADMIN_TOKEN}`, 403], ['', 401]] as const) {
      assert.equal((await shop.request('GET', path, undefined, auth)).status, status)
      for (const action of ['invoice', 'taxid', 'resend']) assert.equal((await shop.send(`orders/${order.id}/${action}`, { tax_id: NIF }, auth)).status, status, action)
    }
    const other = await shop.sold()
    assert.deepEqual(await shop.get(`orders/${other.id}/invoices/${id}`), { status: 404, body: { error: 'invoice_not_found' } })
  })
})

describe('Drive', () => {
  interface DriveFile { id: string, name: string, parent: string, folder: boolean, key?: string, text?: string }
  const SHARED = 'carpeta-compartida-01'
  const google = { FORMS_GMAIL_CREDENTIALS: JSON.stringify({ main: { account: 'web@example.test', client_id: 'cid', client_secret: 'cs', refresh_token: 'rt' } }), FORMS_GMAIL_DEFAULT: 'main', MAIL_FALLBACK: 'main' }
  const scope = 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.file'
  let files: DriveFile[]

  beforeEach(async () => {
    await bindings.FORMS_DB.prepare('DELETE FROM forms_drive_folders').run()
    files = []
    stripe.others['oauth2.googleapis.com'] = request => Response.json(request.url.includes('tokeninfo')
      ? { email: 'web@example.test', scope }
      : { access_token: 'at', expires_in: 3600, scope })
    stripe.others['www.googleapis.com'] = async request => {
      const url = new URL(request.url)
      if (request.method === 'GET') {
        const [, name, parent, key] = url.searchParams.get('q')!.match(/^name = '(.*?)' and '(.*?)' in parents(?:.* value='(.*?)')?/)!
        return Response.json({ files: files.filter(file => file.name === name && file.parent === parent && file.key === key).map(({ id }) => ({ id, webViewLink: `https://drive.example/${id}` })) })
      }
      const text = latin1(await request.arrayBuffer())
      const upload = url.pathname.startsWith('/upload/')
      const { name, parents: [parent], appProperties } = JSON.parse(upload ? text.split('\r\n\r\n')[1].split('\r\n--')[0] : text)
      if (parent !== 'root' && !files.some(file => file.id === parent)) return Response.json({ error: { code: 404 } }, { status: 404 })
      const id = `f${files.length + 1}`
      files.push({ id, name, parent, folder: !upload, key: appProperties?.document, ...(upload ? { text } : {}) })
      return Response.json({ id, webViewLink: `https://drive.example/${id}` })
    }
  })
  const where = (file: DriveFile): string => file.parent === 'root' ? file.name : `${where(files.find(({ id }) => id === file.parent) ?? { id: '', name: file.parent, parent: 'root', folder: true })}/${file.name}`
  const paths = () => files.filter(file => !file.folder).map(where).sort()

  test('each document in the two folders of the shop, by year, once', async () => {
    files.push({ id: SHARED, name: 'De la gestoría', parent: 'root', folder: true })
    const invoices: InvoicesDefinition = { ...own, drive: 'Facturas de la web', advisor: { id: SHARED } }
    const order = await site(invoices, google).paid()
    await asReal(order.id)
    const live = site(invoices, { ...google, COMMERCE_ENV: 'live' })
    await live.dispatch()
    const [{ id }] = await documents(order.id)
    assert.deepEqual(mails.filter(mail => mail.attachments).map(mail => mail.to), [['compra@example.invalid']])
    assert.deepEqual(paths(), [`De la gestoría/${year}/WEB-${year}-0001.pdf`, `Facturas de la web/${year}/WEB-${year}-0001.pdf`])
    assert.ok(files.find(file => file.text)!.text!.includes('%PDF-1.'))
    assert.deepEqual((await rows("SELECT destination, link LIKE 'https://drive.example/f%' AS linked FROM invoice_deliveries WHERE destination <> 'buyer' ORDER BY destination")), [{ destination: 'advisor', linked: 1 }, { destination: 'drive', linked: 1 }])
    // Again: the file is there already.
    await live.send(`orders/${order.id}/resend`, { id: crypto.randomUUID(), invoice_id: id, to: 'drive' })
    await live.dispatch()
    assert.equal(paths().length, 2)
    assert.equal((await rows("SELECT 1 FROM invoice_deliveries WHERE destination = 'drive'")).length, 2)
  })

  test('two shops with the same folder and series do not take the document of the other', async () => {
    const order = await site({ ...own, drive: 'Facturas' }, google).sold()
    const [file] = files.filter(({ text }) => text)
    file.key = file.key!.replace('tienda.example', 'otra.example')
    const shop = site({ ...own, drive: 'Facturas' }, google)
    await shop.send(`orders/${order.id}/resend`, { id: crypto.randomUUID(), invoice_id: (await documents(order.id))[0].id, to: 'drive' })
    await shop.dispatch()
    assert.deepEqual(files.filter(({ text }) => text).map(({ key }) => key!.split(':')[0]), ['otra.example', 'tienda.example'])
  })

  test('what was bought in test stays so when the same database goes live', async () => {
    files.push({ id: SHARED, name: 'De la gestoría', parent: 'root', folder: true })
    const invoices: InvoicesDefinition = { ...own, drive: 'Facturas de la web', advisor: { id: SHARED } }
    const order = await site(invoices, google).paid()
    await site(invoices, { ...google, COMMERCE_ENV: 'live' }).dispatch()
    assert.equal((await documents(order.id))[0].text, `PRUEBA-WEB-${year}-1`)
    assert.deepEqual(paths(), [`Facturas de la web/Pruebas/PRUEBA-WEB-${year}-0001.pdf`])
    assert.ok(mails.length && mails.every(mail => String([...mail.to, ...(mail.bcc ?? [])]) === OWNER), 'nor is its buyer written to')
  })

  test('a test shop files apart and tells the accountant nothing', async () => {
    const shop = site({ ...own, drive: 'Facturas de la web', advisor: 'Gestoría' }, google)
    const order = await shop.sold()
    assert.deepEqual(paths(), [`Facturas de la web/Pruebas/PRUEBA-WEB-${year}-0001.pdf`])
    assert.equal((await pending(order.id))['invoice.advisor'], 'delivered:skipped:test_shop')
  })

  test('a folder that cannot be opened, or no account, waits for a person without stopping the rest', async () => {
    const lost = site({ ...own, drive: { id: 'carpeta-de-otra-cuenta' } }, google)
    const order = await lost.sold()
    assert.deepEqual(await pending(order.id), { 'invoice.buyer': 'delivered', 'invoice.drive': 'held:drive_root_missing', 'invoice.issue': 'delivered' })
    const nobody = await site({ ...own, drive: 'Facturas' }).sold()
    assert.equal((await pending(nobody.id))['invoice.drive'], 'held:drive_unconfigured')
  })
})

describe('shop.ts', () => {
  test('a currency Stripe counts in another way is refused', () => {
    for (const currency of ['isk', 'ugx', 'huf', 'kwd']) assert.throws(() => catalogWith({ currency }), /currency/)
    for (const currency of ['usd', 'gbp']) catalogWith({ currency })
    // Accepted; what it does not take is the 12.5 of the product.
    assert.throws(() => catalogWith({ currency: 'jpy' }), /decimales/)
  })

  const fails = (invoices: unknown, message: RegExp, shop: Partial<ShopDefinition> = {}) => assert.throws(() => catalogWith({ seller, invoices: invoices as InvoicesDefinition, ...shop }), message)

  test('what decides the accountant has no value by itself', () => {
    fails({ issuer: 'own' }, /invoices\.series/)
    fails({ ...own, series: { ...own.series, full: 'web' } }, /dos iguales/)
    fails({ ...own, series: { ...own.series, full: 'F-1' } }, /invoices\.series\.full/)
    fails(own, /seller/, { seller: undefined })
    fails({ issuer: 'gestoria' }, /issuer/)
  })

  test('the rest says what is wrong', () => {
    fails({ ...own, serie: {} }, /serie/)
    fails({ ...own, timezone: 'Marte/Base' }, /timezone/)
    fails({ ...own, digits: 0 }, /digits/)
    fails({ ...own, start: 0 }, /start/)
    fails({ ...own, drive: 'Facturas', advisor: 'Facturas' }, /advisor/)
    fails({ ...own, drive: { id: 'x' } }, /drive\.id/)
    fails({ ...own, logo: 'no-existe.svg' }, /logo/)
    fails({ ...own, qr: 'http://sin-cifrar.example' }, /qr/)
    fails({ ...own, buyer: 'on_request' as never }, /buyer/)
  })

  test('without invoices the catalog carries nothing of them', () => {
    for (const invoices of [undefined, { ...own, issuer: 'none' } as const]) assert.ok(!('invoices' in catalogWith({ invoices })))
  })
})

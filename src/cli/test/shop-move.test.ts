import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { TestContext } from 'node:test'
import { exportForms } from '../history.ts'
import { MIGRATIONS_DIR, SHOP_MIGRATIONS_DIR } from '../project.ts'
import type { Project } from '../project.ts'
import { compareMoving, compareStatus, shopBase, shopStatus } from '../shop-base.ts'
import type { Row, ShopBase, Statement } from '../shop-base.ts'
import { fromSansoul, toSansoul } from '../shop-move.ts'

const NOW = 1_800_000_000
const HELD = 32503680000
const reference = JSON.parse(readFileSync(join(import.meta.dirname, '../../shop/test/sansoul-schema.json'), 'utf8')) as { schema: Array<[string, string, string, string]>, cursors: string[] }
const files = readdirSync(SHOP_MIGRATIONS_DIR).sort()
const sqlOf = (name: string) => readFileSync(join(SHOP_MIGRATIONS_DIR, name), 'utf8')

function run (db: DatabaseSync, { sql, params = [] }: Statement): { results: Row[], meta: { changes: number } } {
  const statement = db.prepare(sql)
  if (statement.columns().length) return { results: statement.all(...params) as Row[], meta: { changes: 0 } }
  return { results: [], meta: { changes: Number(statement.run(...params).changes) } }
}
function batch (db: DatabaseSync, list: Statement[]) {
  db.exec('BEGIN')
  try {
    const results = list.map(statement => run(db, statement))
    db.exec('COMMIT')
    return results
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
const baseOf = (db: DatabaseSync): ShopBase => ({ read: async sql => run(db, { sql }).results, write: async list => batch(db, list).map(result => result.meta.changes) })
const all = (db: DatabaseSync, sql: string) => db.prepare(sql).all().map(row => ({ ...row })) as Row[]

// As SanSoul leaves it, with its 14 migrations or with 15.
function sansoul ({ shared = false } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  const order = ['table', 'index', 'trigger']
  for (const [, , , sql] of reference.schema.toSorted((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))) db.exec(sql)
  // Its 0006 renames this table, and SQLite keeps the new name between quotes.
  db.exec('ALTER TABLE commerce_operation_cursors RENAME TO cursors_v2; ALTER TABLE cursors_v2 RENAME TO commerce_operation_cursors')
  for (const cursor of reference.cursors) db.prepare('INSERT INTO commerce_operation_cursors (operation) VALUES (?)').run(cursor)
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)')
  db.exec("INSERT INTO d1_migrations (name) VALUES ('0014_checkout_recovery.sql')")
  if (shared) {
    db.exec(sqlOf('0005_quote_payments.sql'))
    db.exec("INSERT INTO d1_migrations (name) VALUES ('0015_quote_single_payment.sql')")
  }
  return db
}
// What `cf d1 migrations apply` does.
const applier = (db: DatabaseSync, applied: string[] = []) => async () => {
  const known = all(db, 'SELECT name FROM sansolea_shop_migrations').map(row => row.name)
  for (const name of files.filter(file => !known.includes(file))) {
    db.exec(sqlOf(name))
    db.prepare('INSERT INTO sansolea_shop_migrations (name) VALUES (?)').run(name)
    applied.push(name)
  }
}
const dump = (db: DatabaseSync) => JSON.stringify([all(db, 'SELECT type, name, sql FROM sqlite_master ORDER BY name'), ...['orders', 'outbox', 'quotes', 'd1_migrations'].map(table => all(db, `SELECT * FROM ${table}`))])

function order (db: DatabaseSync, id: string, payment: string, fulfillment: string, { email = true, minor = 1000 } = {}) {
  db.prepare("INSERT INTO commerce_idempotency (idempotency_key, request_hash, order_id, snapshot_json, status, created_at, updated_at, expires_at) VALUES (?, 'h', ?, '{}', 'creating', 1, 1, 9)").run(`k-${id}`, id)
  db.prepare("INSERT INTO orders (id, session_id, idempotency_key, catalog_release, currency, amount_total_minor, snapshot_json, payment_status, fulfillment_status, created_at, updated_at, expires_at) VALUES (?, ?, ?, 'r', 'eur', ?, '{}', ?, ?, 1, 1, 9)").run(id, `cs_test_${id}`, `k-${id}`, minor, payment, fulfillment)
  if (email) db.prepare("INSERT INTO order_delivery_details (order_id, source, buyer_email, updated_at) VALUES (?, 'stripe_checkout', 'compra@example.invalid', 1)").run(id)
}
const notice = (db: DatabaseSync, order: string, type: string, status = 'pending', extra: Record<string, unknown> = {}, claimed: number | null = null, error: string | null = null) =>
  db.prepare('INSERT INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, claimed_at, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 5, ?, ?, 7, 7)').run(`${order}:${type}`, order, type, JSON.stringify({ orderId: order, ...extra }), status, claimed, error)
const row = (db: DatabaseSync, key: string) => all(db, `SELECT status, next_attempt_at, last_error, payload_json FROM outbox WHERE event_key = '${key}'`)[0]

describe('migrate --shop --desde-sansoul', () => {
  for (const shared of [false, true]) {
    it(`marks what the base has and applies only the rest (${shared ? 15 : 14} migrations of SanSoul)`, async () => {
      const db = sansoul({ shared })
      const applied: string[] = []
      const before = dump(db)
      const check = await fromSansoul(baseOf(db), applier(db, applied), { check: true, now: NOW })
      assert.match(check.join('\n'), /Falta: 0002/)
      assert.equal(dump(db), before, '--check writes nothing')
      await fromSansoul(baseOf(db), applier(db, applied), { now: NOW })
      assert.deepEqual(applied, files.filter(name => name !== '0001_base.sql' && !(shared && name.startsWith('0005'))))
      assert.deepEqual(all(db, 'SELECT name FROM sansolea_shop_migrations ORDER BY name').map(entry => entry.name), files)
      // Again: nothing to do.
      applied.length = 0
      assert.match((await fromSansoul(baseOf(db), applier(db, applied), { now: NOW })).join('\n'), /ya era de Soleá/)
      assert.deepEqual(applied, [])
    })
  }

  it('goes on where a cut left it', async () => {
    const db = sansoul()
    await assert.rejects(fromSansoul(baseOf(db), async () => { throw new Error('cut') }, { now: NOW }), /cut/)
    assert.deepEqual(all(db, 'SELECT name FROM sansolea_shop_migrations').map(entry => entry.name), ['0001_base.sql'])
    const applied: string[] = []
    await fromSansoul(baseOf(db), applier(db, applied), { now: NOW })
    assert.equal(applied.length, files.length - 1)
  })

  it('stops without writing when the base is not the one it knows', async () => {
    const cases: Array<[string, RegExp]> = [
      ['ALTER TABLE orders ADD COLUMN extra TEXT', /table orders: es distinto/],
      ['CREATE TABLE algo (a)', /table algo: sobra/],
      ['DROP TRIGGER invoices_immutable_update', /trigger invoices_immutable_update: falta/],
      ["DELETE FROM commerce_operation_cursors WHERE operation = 'orders'", /commerce_operation_cursors \(orders\)/]
    ]
    for (const [sql, message] of cases) {
      const db = sansoul()
      db.exec(sql)
      const before = dump(db)
      await assert.rejects(fromSansoul(baseOf(db), applier(db), { now: NOW }), message)
      assert.equal(dump(db), before)
    }
    await assert.rejects(fromSansoul(baseOf(new DatabaseSync(':memory:')), async () => {}), /no tiene pedidos/)
  })

  it('stops while SanSoul is still sending', async () => {
    const db = sansoul()
    order(db, 'a', 'paid', 'ready')
    notice(db, 'a', 'payment.paid', 'processing', {}, NOW - 60)
    const before = dump(db)
    await assert.rejects(fromSansoul(baseOf(db), applier(db), { now: NOW }), /SanSoul está enviando avisos/)
    assert.equal(dump(db), before)
  })

  it('a mail that may have left is held, and what SanSoul would have queued later is queued', async () => {
    const db = sansoul({ shared: true })
    order(db, 'cut', 'paid', 'ready')
    notice(db, 'cut', 'payment.paid', 'processing', {}, NOW - 900)
    notice(db, 'cut', 'invoice.issue', 'processing', {}, NOW - 900)
    order(db, 'back', 'partially_refunded', 'cancelled')
    notice(db, 'back', 'payment.partially_refunded', 'pending', { refundAmountMinor: 300 })
    db.exec("INSERT INTO invoices (kind, order_id, reference, series, number, issued_at, total_minor, data_json) VALUES ('invoice', 'back', 'order', 'T-2026', 1, 1, 1000, '{}')")
    order(db, 'sent', 'paid', 'shipped')
    notice(db, 'sent', 'buyer.shipped', 'pending', { tracking: 'ABC' })
    db.exec(`INSERT INTO quotes (id, year, number, version, status, data_json, currency, total_minor, created_at, updated_at) VALUES ('q', 2026, 1, 0, 'draft', '{"validityDays":15}', 'eur', 1, 1, 1)`)
    db.prepare("INSERT INTO quote_links (quote_id, token_hash, sent_at) VALUES ('q', ?, 100)").run('a'.repeat(64))
    const said = (await fromSansoul(baseOf(db), applier(db), { now: NOW })).join('\n')
    assert.deepEqual({ ...row(db, 'cut:payment.paid'), payload_json: 0 }, { status: 'pending', next_attempt_at: HELD, last_error: 'maybe_sent:sansoul', payload_json: 0 })
    assert.equal(row(db, 'cut:buyer.confirmation')?.status, 'pending')
    // Only Soleá issues invoices: cut here, between two passes, and it goes on by itself.
    assert.equal(row(db, 'cut:invoice.issue')!.status, 'processing')
    assert.equal(JSON.parse(String(row(db, 'back:invoice.credit:300')!.payload_json)).refundAmountMinor, 300)
    assert.equal(all(db, "SELECT tracking FROM order_shipments WHERE order_id = 'sent'")[0]!.tracking, 'ABC')
    assert.deepEqual(all(db, 'SELECT status, version, valid_until FROM quotes'), [{ status: 'sent', version: 1, valid_until: 100 + 15 * 86400 }])
    assert.equal(all(db, 'SELECT * FROM quote_links').length, 0)
    assert.match(said, /1 aviso se quedó a medias.*\n[^]*Cobrados y sin factura: (sent, cut|cut, sent)/)
  })
})

describe('what SanSoul leaves in its own way', () => {
  const invoice = (db: DatabaseSync, order: string, reference: string, number: number, kind = 'invoice') => db.prepare("INSERT INTO invoices (kind, order_id, reference, series, number, issued_at, total_minor, data_json) VALUES (?, ?, ?, 'T-2026', ?, 1, 1000, '{}')").run(kind, order, reference, number)
  const quoted = (db: DatabaseSync, id: string) => db.exec(`INSERT INTO quotes (id, year, number, version, status, data_json, currency, total_minor, token_hash, order_id, sent_at, valid_until, created_at, updated_at) VALUES ('${id}', 2026, 1, 1, 'sent', '{"validityDays":15}', 'eur', 1000, '${'b'.repeat(64)}', NULL, 100, 200, 1, 1)`)

  it('a declined card is still an open payment', async () => {
    const db = sansoul()
    for (const [id, expires] of [['retry', NOW + 600], ['old', NOW - 90000]] as const) {
      order(db, id, 'failed', 'awaiting_payment')
      db.prepare('UPDATE orders SET expires_at = ? WHERE id = ?').run(expires, id)
    }
    assert.deepEqual((await shopStatus(baseOf(db), NOW)).open.map(entry => entry.id), ['retry'])
    const said = (await fromSansoul(baseOf(db), applier(db), { now: NOW })).join('\n')
    assert.deepEqual(all(db, 'SELECT id, payment_status AS state FROM orders ORDER BY id'), [{ id: 'old', state: 'failed' }, { id: 'retry', state: 'pending' }])
    assert.match(said, /1 pago rechazado puede tener la página abierta[^]*Pagos abiertos: retry\./)
  })

  it('stops while a payment page of a quote could charge an old price', async () => {
    const db = sansoul()
    quoted(db, 'q')
    order(db, 'loose', 'pending', 'awaiting_payment')
    db.exec('DROP TRIGGER orders_snapshot_immutable')
    db.prepare(`UPDATE orders SET expires_at = ?, snapshot_json = '{"quote":{"id":"q"}}'`).run(NOW + 600)
    db.exec(reference.schema.find(([, name]) => name === 'orders_snapshot_immutable')![3])
    const before = dump(db)
    await assert.rejects(fromSansoul(baseOf(db), applier(db), { now: NOW }), /páginas de pago de presupuestos.*\(pedidos loose\)/)
    assert.equal(dump(db), before)
    db.exec("UPDATE quotes SET order_id = 'loose'")
    await fromSansoul(baseOf(db), applier(db), { now: NOW })
  })

  it('an answer of Gmail that was lost is not asked for again', async () => {
    const db = sansoul()
    order(db, 'a', 'paid', 'ready')
    notice(db, 'a', 'payment.paid', 'pending', {}, null, 'gmail_send_ambiguous_503')
    notice(db, 'a', 'buyer.shipped', 'pending', {}, null, 'gmail_grant_invalid')
    await fromSansoul(baseOf(db), applier(db), { now: NOW })
    assert.deepEqual([row(db, 'a:payment.paid')!.last_error, row(db, 'a:payment.paid')!.next_attempt_at, row(db, 'a:buyer.shipped')!.next_attempt_at], ['maybe_sent:sansoul', HELD, 5])
  })

  it('the second pass completes what this engine delivered in between, and nothing older', async () => {
    const db = sansoul()
    await fromSansoul(baseOf(db), applier(db), { now: NOW })
    order(db, 'before', 'paid', 'shipped')
    notice(db, 'before', 'payment.paid', 'delivered')
    order(db, 'known', 'paid', 'ready')
    notice(db, 'known', 'buyer.confirmation', 'delivered')
    order(db, 'between', 'paid', 'ready')
    notice(db, 'between', 'payment.paid', 'delivered')
    order(db, 'credited', 'partially_refunded', 'cancelled')
    notice(db, 'credited', 'payment.partially_refunded', 'delivered', { refundAmountMinor: 300 })
    invoice(db, 'credited', 'order', 1)
    invoice(db, 'credited', 'refund-300', 2, 'credit_note')
    db.prepare("UPDATE outbox SET updated_at = ? WHERE order_id <> 'before'").run(NOW)
    await fromSansoul(baseOf(db), applier(db), { now: NOW + 60 })
    assert.equal(row(db, 'between:buyer.confirmation')?.status, 'pending')
    assert.equal(row(db, 'before:buyer.confirmation'), undefined)
    assert.equal(row(db, 'credited:invoice.credit:300'), undefined, 'SanSoul had issued it')
  })

  it('an invoice SanSoul sent to the buyer meanwhile is not sent again', async () => {
    const db = sansoul()
    await fromSansoul(baseOf(db), applier(db), { now: NOW })
    for (const [index, id] of ['theirs', 'ours'].entries()) {
      order(db, id, 'paid', 'ready')
      invoice(db, id, 'order', index + 1)
      notice(db, id, 'invoice.buyer', 'pending', { invoiceId: index + 1 })
    }
    await toSansoul(baseOf(db), { now: NOW })
    notice(db, 'theirs', 'buyer.invoice', 'delivered')
    db.prepare("UPDATE outbox SET updated_at = ? WHERE event_type = 'buyer.invoice'").run(NOW + 5)
    await fromSansoul(baseOf(db), applier(db), { now: NOW + 60 })
    assert.deepEqual([row(db, 'theirs:invoice.buyer')!.status, row(db, 'ours:invoice.buyer')!.status, row(db, 'ours:invoice.buyer')!.next_attempt_at], ['delivered', 'pending', NOW + 60])
  })

  it('a quote sent again and cut lasts what its last mail said, and both links stay', async () => {
    const db = sansoul({ shared: true })
    quoted(db, 'q')
    db.prepare("INSERT INTO quote_links (quote_id, token_hash, sent_at) VALUES ('q', ?, ?)").run('c'.repeat(64), NOW)
    await fromSansoul(baseOf(db), applier(db), { now: NOW })
    assert.deepEqual(all(db, 'SELECT version, valid_until FROM quotes'), [{ version: 1, valid_until: NOW + 15 * 86400 }])
    assert.equal(all(db, 'SELECT * FROM quote_links').length, 1)
  })

  it('names the orders whose full invoice was never credited, and sees any table that is not of the shop', async () => {
    const db = sansoul()
    order(db, 'full', 'refunded', 'cancelled')
    db.exec("UPDATE orders SET refund_amount_minor = 1000")
    invoice(db, 'full', 'order', 1)
    invoice(db, 'full', 'replacement', 2)
    assert.match((await fromSansoul(baseOf(db), applier(db), { now: NOW, check: true })).join('\n'), /Con factura completa y dinero devuelto: full/)
    db.exec('CREATE TABLE xcfg_other (id INTEGER)')
    await assert.rejects(fromSansoul(baseOf(db), applier(db), { now: NOW }), /table xcfg_other: sobra/)
  })
})

describe('migrate --shop --a-sansoul', () => {
  const ready = async () => {
    const db = sansoul()
    await fromSansoul(baseOf(db), applier(db), { now: NOW })
    return db
  }

  it('SanSoul gets nothing it cannot read, and coming back undoes it', async () => {
    const db = await ready()
    order(db, 'part', 'partially_refunded', 'ready')
    order(db, 'held', 'partially_refunded', 'inventory_exception')
    order(db, 'cut', 'paid', 'shipped')
    notice(db, 'cut', 'buyer.confirmation', 'processing', {}, NOW - 900, 'sending')
    notice(db, 'cut', 'payment.paid', 'processing', {}, NOW - 900)
    notice(db, 'cut', 'invoice.drive', 'pending', { invoiceId: 1 })
    notice(db, 'cut', 'buyer.shipped')
    db.exec("INSERT INTO order_shipments (order_id, carrier, tracking, shipped_at, updated_at) VALUES ('cut', 'Correos', 'XYZ', 1, 1)")
    await toSansoul(baseOf(db), { now: NOW })
    assert.equal(row(db, 'cut:buyer.confirmation')!.last_error, 'maybe_sent:interrupted')
    assert.equal(row(db, 'cut:payment.paid')!.next_attempt_at, NOW)
    assert.equal(row(db, 'cut:invoice.drive')!.next_attempt_at, HELD)
    assert.equal(JSON.parse(String(row(db, 'cut:buyer.shipped')!.payload_json)).tracking, 'XYZ')
    const states = () => all(db, "SELECT id, fulfillment_status AS state FROM orders WHERE id <> 'cut' ORDER BY id").map(({ id, state }) => `${id}:${state}`)
    assert.deepEqual(states(), ['held:inventory_exception', 'part:inventory_exception'])
    assert.equal(row(db, 'part:payment.inventory_exception')!.status, 'delivered', 'the shop is not told again')
    // Its deploy would try to add the 0015 again.
    assert.ok(all(db, 'SELECT name FROM d1_migrations').some(entry => entry.name === '0015_quote_single_payment.sql'))

    await fromSansoul(baseOf(db), applier(db), { now: NOW + 9 })
    assert.deepEqual(states(), ['held:inventory_exception', 'part:ready'])
    assert.equal(row(db, 'part:payment.inventory_exception'), undefined)
    assert.deepEqual([row(db, 'cut:invoice.drive')!.next_attempt_at, row(db, 'cut:invoice.drive')!.last_error], [NOW + 9, null])
    assert.equal(row(db, 'cut:buyer.confirmation')!.next_attempt_at, HELD, 'still for a person to decide')
  })

  it('stops with a refund nobody has confirmed, and on a base that is not ready', async () => {
    const db = await ready()
    order(db, 'a', 'paid', 'ready')
    db.exec("INSERT INTO refunds (id, order_id, refunded_before_minor, amount_minor, status, reason, created_at, updated_at) VALUES ('r', 'a', 0, 5, 'requested', 'x', 1, 1)")
    const before = dump(db)
    await assert.rejects(toSansoul(baseOf(db), { now: NOW }), /reembolsos que Stripe no ha confirmado \(a\)/)
    assert.equal(dump(db), before)
    await assert.rejects(toSansoul(baseOf(sansoul()), { now: NOW }), /no está al día/)
  })
})

it('shop-status counts the same on both sides and says what changed', async () => {
  const db = sansoul()
  order(db, 'a', 'paid', 'ready', { minor: 1250 })
  db.exec("INSERT INTO invoices (kind, order_id, reference, series, number, issued_at, total_minor, data_json) VALUES ('invoice', 'a', 'order', 'T-2026', 7, 1, 1250, '{}')")
  const before = await shopStatus(baseOf(db))
  assert.deepEqual(before.counts['facturas de la serie: T-2026, último número 7'], { what: 'facturas de la serie', n: 1, minor: 1250 })
  await fromSansoul(baseOf(db), applier(db), { now: NOW })
  assert.deepEqual(compareStatus(before, await shopStatus(baseOf(db))), [])
  order(db, 'b', 'pending', 'awaiting_payment')
  const later = await shopStatus(baseOf(db))
  assert.deepEqual(compareStatus(before, later), ['pedidos: pending / awaiting_payment: antes nada, ahora 1 (1000)'])
  assert.deepEqual(later.open.map(entry => entry.id), ['b'])
  notice(db, 'a', 'payment.paid')
  assert.deepEqual(compareMoving(before, await shopStatus(baseOf(db))), ['Avisos sin entregar: antes ninguno; ahora payment.paid 1 pending', 'Pagos abiertos: antes ninguno; ahora b'])
  assert.doesNotMatch(JSON.stringify(later), /example\.invalid|cs_test/)
})

describe('with Cloudflare', () => {
  const temp = mkdtempSync(join(tmpdir(), 'solea-move-'))
  after(() => rmSync(temp, { recursive: true, force: true }))
  const ACCOUNT = 'a'.repeat(32)
  const ids = { shop: '11111111-1111-4111-8111-111111111111', own: '22222222-2222-4222-8222-222222222222', old: '33333333-3333-4333-8333-333333333333' }
  const project = { root: temp, account: ACCOUNT, name: 'web', d1: ids.own, d1Binding: 'FORMS_DB', shopD1: ids.shop, secrets: [], site: '', repo: '' } as Project
  const serve = (t: TestContext, bases: Record<string, DatabaseSync>) => {
    process.env.CLOUDFLARE_API_TOKEN ??= 'fake'
    t.mock.method(console, 'log', () => {})
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const [, id] = /\/d1\/database\/([^/]+)\/query$/.exec(url)!
      const body = JSON.parse(String(init.body))
      return Response.json({ success: true, result: body.batch ? batch(bases[id!]!, body.batch) : [run(bases[id!]!, body)] })
    })
  }

  it('the base is asked through its API', async t => {
    const db = sansoul()
    serve(t, { [ids.shop]: db })
    await fromSansoul(shopBase(project), applier(db), { now: NOW })
    assert.equal(all(db, 'SELECT COUNT(*) AS n FROM sansolea_shop_migrations')[0]!.n, files.length)
    assert.throws(() => shopBase({ ...project, shopD1: undefined }), /no tiene la base de la tienda/)
    assert.throws(() => shopBase({ ...project, shopD1: '00000000-0000-4000-8000-000000000001' }), /no tiene el ID/)
  })

  it('export-forms takes back only what arrived here, once, with its id', async t => {
    mkdirSync(join(temp, 'src'), { recursive: true })
    writeFileSync(join(temp, 'src/forms.ts'), "id: 'presupuesto'")
    const forms = () => {
      const db = new DatabaseSync(':memory:')
      for (const name of readdirSync(MIGRATIONS_DIR).sort()) db.exec(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'))
      return db
    }
    const [own, old] = [forms(), forms()]
    old.exec('DROP TABLE forms_imported')
    const add = (db: DatabaseSync, id: string, form: string) => db.prepare("INSERT INTO forms_submissions (id, form_key, page, digest, status, fields, created_at) VALUES (?, ?, '/pedir/', 'd', 'accepted', '[]', 1)").run(id, `/pedir/#${form}`)
    add(old, 'vieja', 'form-presupuesto')
    add(own, 'vieja', 'presupuesto')
    own.exec("INSERT INTO forms_imported (submission_id) VALUES ('vieja')")
    add(own, 'nueva', 'presupuesto')
    serve(t, { [ids.own]: own, [ids.old]: old })
    await assert.rejects(exportForms(project, { to: ids.old }), /sin equivalente: presupuesto.*form-presupuesto/)
    const options = { to: ids.old, forms: ['presupuesto=form-presupuesto'] }
    await exportForms(project, options)
    assert.equal(all(old, 'SELECT id FROM forms_submissions').length, 1, 'nothing without --apply')
    await exportForms(project, { ...options, apply: true })
    await exportForms(project, { ...options, apply: true })
    assert.deepEqual(all(old, 'SELECT id, form_key, reasons FROM forms_submissions ORDER BY id'), [{ id: 'nueva', form_key: '/pedir/#form-presupuesto', reasons: '[]' }, { id: 'vieja', form_key: '/pedir/#form-presupuesto', reasons: '[]' }])
    assert.equal(all(own, 'SELECT * FROM forms_imported').length, 2)
  })
})

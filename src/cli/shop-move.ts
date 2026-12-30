import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CliError, SHOP_MIGRATIONS_DIR, SHOP_MIGRATIONS_TABLE } from './project.ts'
import { openPayment } from './shop-base.ts'
import type { Row, ShopBase, Statement } from './shop-base.ts'

// `solea migrate --shop --desde-sansoul | --a-sansoul`: the same base passes from one engine to the other.
// Nothing is copied: what changes is who works with it, and only one can at a time. The tables are the same; what each
// engine leaves half done is not, and that is what is translated here (docs/tienda.md, «Traspaso»).

const BASE = '0001_base.sql'
// SanSoul's own 0015, statement by statement.
const SHARED = '0005_quote_payments.sql'
const SANSOUL_TABLE = 'd1_migrations'
const SANSOUL_SHARED = '0015_quote_single_payment.sql'

// The year 3000: neither engine sends it by itself (src/shop/server/notices.ts).
const HELD = 32503680000
// Longer than any delivery lasts, in both.
const LEASE_SECONDS = 5 * 60
// Waiting for this engine: SanSoul would send them to the shop as a mail without meaning, or drop them.
const PARKED = 'parked:sansoul'
const PARKED_READY = 'parked:ready'
const OURS = ['invoice.issue', 'invoice.credit', 'invoice.buyer', 'invoice.drive', 'invoice.advisor', 'buyer.refund']
const THEIRS = ['invoice.archive', 'credit_note.archive', 'buyer.invoice', 'buyer.credit_note', 'fulfillment.partial_refund_cancelled']

const list = (values: string[]) => values.map(value => `'${value}'`).join(', ')
const files = () => readdirSync(SHOP_MIGRATIONS_DIR).filter(file => file.endsWith('.sql')).sort()

// --- Schema ---

type Schema = Map<string, string>
// By the letters: in LIKE, «_» is any of them.
const SCHEMA_SQL = "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_' ORDER BY name"
// A table that was renamed, as SanSoul did with one, keeps its name between quotes.
const normal = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/"(\w+)"/g, '$1').replace(/\s+/g, ' ').replace(/\s*([(),;=<>])\s*/g, '$1').trim()
const schemaOf = (rows: Row[]): Schema => new Map(rows.filter(row => ![SHOP_MIGRATIONS_TABLE, SANSOUL_TABLE].includes(String(row.name))).map(row => [`${row.type} ${row.name}`, normal(String(row.sql))]))

// What a base has after these migrations: they are run in memory, so there is no list to keep up to date.
export async function schemaAfter (names: string[]): Promise<Schema> {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(':memory:')
  try {
    for (const name of names) db.exec(readFileSync(join(SHOP_MIGRATIONS_DIR, name), 'utf8'))
    return schemaOf(db.prepare(SCHEMA_SQL).all() as Row[])
  } finally {
    db.close()
  }
}

export function differences (base: Schema, expected: Schema): string[] {
  return [...new Set([...expected.keys(), ...base.keys()])].sort().filter(name => base.get(name) !== expected.get(name))
    .map(name => `${name}: ${base.has(name) ? expected.has(name) ? 'es distinto' : 'sobra' : 'falta'}`)
}

interface Known { marked: string[], applied: string[] }

// Which migrations the base already has. Stops, without having written anything, if it is not exactly one of the
// bases this engine knows.
async function recognize (base: ShopBase): Promise<Known> {
  const rows = await base.read(SCHEMA_SQL)
  const schema = schemaOf(rows)
  if (!schema.has('table orders')) throw new CliError('la base no es de una tienda de SanSoul: no tiene pedidos')
  const has = (table: string) => rows.some(row => row.name === table)
  const marked = has(SHOP_MIGRATIONS_TABLE) ? (await base.read(`SELECT name FROM ${SHOP_MIGRATIONS_TABLE} ORDER BY name`)).map(row => String(row.name)) : []
  const unknown = marked.filter(name => !files().includes(name))
  if (unknown.length) throw new CliError(`la base tiene migraciones de un motor más nuevo (${unknown.join(', ')}): actualiza sansolea antes`)
  const candidates = marked.length ? [marked] : [[BASE], [BASE, SHARED]]
  const found = []
  for (const names of candidates) found.push({ names, wrong: differences(schema, await schemaAfter(names)) })
  const match = found.find(({ wrong }) => !wrong.length)
  if (!match) {
    const { wrong } = found.sort((a, b) => a.wrong.length - b.wrong.length)[0]!
    throw new CliError(`la base no es la que este motor conoce; no se ha escrito nada:\n${wrong.slice(0, 20).map(line => `  ${line}`).join('\n')}`)
  }
  const cursors = (await base.read('SELECT operation FROM commerce_operation_cursors')).map(row => row.operation)
  const missing = ['expiration', 'orders', 'unmatched_webhooks'].filter(name => !cursors.includes(name))
  if (missing.length) throw new CliError(`a la base le faltan filas de commerce_operation_cursors (${missing.join(', ')}); no se ha escrito nada`)
  return { marked, applied: match.names }
}

// --- What is half done ---

const one = async (base: ShopBase, sql: string) => Number((await base.read(sql))[0]?.n ?? 0)
const plural = (n: number, singular: string, many: string) => `${n} ${n === 1 ? singular : many}`

// Somebody is still sending: moving now would leave a mail sent and not written down.
async function requireQuiet (base: ShopBase, queues: string[], now: number, who: string): Promise<void> {
  for (const queue of queues) {
    const busy = await one(base, `SELECT COUNT(*) AS n FROM ${queue} WHERE status = 'processing' AND claimed_at >= ${now - LEASE_SECONDS}`)
    if (busy) throw new CliError(`${who} está enviando avisos (${busy}): cierra el cobro, apaga su cron y repite en ${LEASE_SECONDS / 60} minutos. No se ha escrito nada`)
  }
}

const MAIL = "event_type NOT LIKE 'audience.%'"

// Between the first pass and the second, an event may have woken this engine up: it delivers what SanSoul wrote without
// what SanSoul would have queued then.
const RECENT_SECONDS = 60 * 60
const RECENT = (now: number) => `(outbox.status = 'pending' OR (outbox.status = 'delivered' AND outbox.updated_at >= ${now - RECENT_SECONDS}))`

// SanSoul → Soleá, once the tables are up to date.
export function arrival (now: number): Array<Statement & { says?: (n: number) => string }> {
  return [
    // A declined card is `failed` in SanSoul, with the page still open for another try. Here that is an open payment,
    // and only those are asked about to Stripe if their event does not come. One day more, for the event that was lost.
    {
      sql: `UPDATE orders SET payment_status = 'pending', updated_at = ${now} WHERE payment_status = 'failed' AND session_id IS NOT NULL AND session_closed_at IS NULL AND expires_at > ${now - 24 * 60 * 60}`,
      says: n => `${plural(n, 'pago rechazado puede', 'pagos rechazados pueden')} tener la página abierta para otro intento: ${n === 1 ? 'pasa' : 'pasan'} de «fallido» a «pendiente».`
    },
    // SanSoul does not say whether the mail had left, so it is not sent again: a person looks. What only this engine
    // sends was cut here, between two passes: it knows by itself how to go on.
    {
      sql: `UPDATE outbox SET status = 'pending', claimed_at = NULL, next_attempt_at = ${HELD}, last_error = 'maybe_sent:sansoul', updated_at = ${now} WHERE ${MAIL} AND ((status = 'processing' AND event_type NOT IN (${list(OURS)})) OR (status = 'pending' AND next_attempt_at < ${HELD} AND last_error LIKE '%ambiguous%'))`,
      says: n => `${plural(n, 'aviso se quedó', 'avisos se quedaron')} a medias en SanSoul: puede que el correo saliera. Quedan retenidos; compruébalos en Pedidos antes de enviarlos.`
    },
    // SanSoul already sent the buyer the same document meanwhile.
    {
      sql: `UPDATE outbox SET status = 'delivered', last_error = NULL, updated_at = ${now} WHERE status = 'pending' AND last_error = '${PARKED}' AND event_type = 'invoice.buyer' AND EXISTS (
        SELECT 1 FROM outbox AS theirs JOIN orders ON orders.id = theirs.order_id WHERE theirs.order_id = outbox.order_id AND theirs.status = 'delivered' AND theirs.updated_at >= outbox.updated_at AND (
          (theirs.event_type = 'buyer.credit_note' AND theirs.payload_json ->> '$.creditNoteId' = outbox.payload_json ->> '$.invoiceId')
          OR ((theirs.event_type = 'buyer.invoice' OR (theirs.event_type = 'buyer.confirmation' AND orders.snapshot_json ->> '$.invoiceRequested'))
            AND EXISTS (SELECT 1 FROM invoices WHERE invoices.id = outbox.payload_json ->> '$.invoiceId' AND invoices.kind = 'invoice' AND invoices.reference = 'order'))))`
    },
    // What was left waiting the last time the shop went back to SanSoul.
    {
      sql: `UPDATE outbox SET next_attempt_at = ${now}, attempts = 0, last_error = NULL, updated_at = ${now} WHERE status = 'pending' AND last_error = '${PARKED}'`,
      says: n => `${plural(n, 'aviso esperaba', 'avisos esperaban')} a Soleá desde la vuelta anterior: saldrán ahora.`
    },
    {
      sql: `UPDATE orders SET fulfillment_status = 'ready' WHERE payment_status = 'partially_refunded' AND fulfillment_status = 'inventory_exception' AND EXISTS (SELECT 1 FROM outbox WHERE event_key = orders.id || ':payment.inventory_exception' AND last_error = '${PARKED_READY}')`,
      says: n => `${plural(n, 'pedido con una parte devuelta vuelve', 'pedidos con una parte devuelta vuelven')} a «Por preparar».`
    },
    { sql: `DELETE FROM outbox WHERE last_error = '${PARKED_READY}' AND payload_json ->> '$.moved' = 1` },
    { sql: `UPDATE outbox SET last_error = NULL WHERE last_error = '${PARKED_READY}'` },
    // The tracking travelled inside the notice.
    {
      sql: `INSERT OR IGNORE INTO order_shipments (order_id, carrier, tracking, shipped_at, updated_at)
        SELECT order_id, NULL, payload_json ->> '$.tracking', created_at, ${now} FROM outbox
        WHERE event_type = 'buyer.shipped' AND payload_json ->> '$.tracking' IS NOT NULL AND EXISTS (SELECT 1 FROM order_delivery_details AS details WHERE details.order_id = outbox.order_id)`
    },
    // Its first mail may have left without SanSoul writing it down: whoever received it has to be able to open it.
    {
      sql: `UPDATE quotes SET version = version + 1, status = 'sent', token_hash = link.token_hash, sent_at = link.sent_at, valid_until = link.sent_at + (data_json ->> '$.validityDays') * 86400, updated_at = MAX(updated_at + 1, ${now})
        FROM quote_links AS link WHERE quotes.status = 'draft' AND link.id = (SELECT MAX(id) FROM quote_links WHERE quote_id = quotes.id)`,
      says: n => `${plural(n, 'presupuesto constaba', 'presupuestos constaban')} como borrador, pero su correo pudo salir de SanSoul: ahora consta como enviado y su enlace funciona. Compruébalo con el cliente.`
    },
    { sql: 'DELETE FROM quote_links WHERE token_hash IN (SELECT token_hash FROM quotes)' },
    // Sent again, and cut then: both links open, for as long as the last mail said.
    {
      sql: `UPDATE quotes SET valid_until = MAX(valid_until, (SELECT MAX(sent_at) FROM quote_links WHERE quote_id = quotes.id) + (data_json ->> '$.validityDays') * 86400)
        WHERE status = 'sent' AND EXISTS (SELECT 1 FROM quote_links WHERE quote_id = quotes.id)`
    },
    // SanSoul queues these two when it delivers the notice to the shop; this engine, with the payment or the refund.
    {
      sql: `INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
        SELECT order_id || ':buyer.confirmation', order_id, 'buyer.confirmation', json_object('eventKey', order_id || ':buyer.confirmation', 'orderId', order_id, 'eventType', 'buyer.confirmation'), 'pending', 0, ${now}, ${now}, ${now}
        FROM outbox WHERE event_type = 'payment.paid' AND ${RECENT(now)} AND (status = 'pending' OR EXISTS (SELECT 1 FROM outbox WHERE event_type = 'buyer.confirmation')) AND EXISTS (SELECT 1 FROM order_delivery_details AS details WHERE details.order_id = outbox.order_id AND details.buyer_email IS NOT NULL)`
    },
    {
      sql: `INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
        SELECT order_id || ':invoice.credit:' || (payload_json ->> '$.refundAmountMinor'), order_id, 'invoice.credit', json_object('refundAmountMinor', payload_json -> '$.refundAmountMinor'), 'pending', 0, ${now}, created_at, ${now}
        FROM outbox WHERE event_type IN ('payment.partially_refunded', 'payment.refunded') AND ${RECENT(now)} AND payload_json ->> '$.refundAmountMinor' IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM invoices WHERE invoices.order_id = outbox.order_id AND reference = 'refund-' || (outbox.payload_json ->> '$.refundAmountMinor'))
          AND EXISTS (SELECT 1 FROM invoices WHERE invoices.order_id = outbox.order_id AND reference = 'order')`
    }
  ]
}

// Soleá → SanSoul.
export function departure (now: number): Array<Statement & { says?: (n: number) => string }> {
  const interrupted = (queue: string) => `UPDATE ${queue} SET status = 'pending', claimed_at = NULL, updated_at = ${now},
    next_attempt_at = CASE WHEN last_error = 'sending' THEN ${HELD} ELSE ${now} END,
    last_error = CASE WHEN last_error = 'sending' THEN 'maybe_sent:interrupted' ELSE 'interrupted' END
    WHERE status = 'processing'`
  return [
    // SanSoul would send again whatever was being sent.
    { sql: interrupted('outbox') },
    { sql: interrupted('quote_outbox') },
    {
      sql: `UPDATE outbox SET next_attempt_at = ${HELD}, last_error = '${PARKED}', updated_at = ${now}
        WHERE status = 'pending' AND next_attempt_at < ${HELD} AND (event_type IN (${list(OURS)})
          OR (event_type = 'buyer.recovery' AND NOT EXISTS (SELECT 1 FROM checkout_recoveries AS recovery WHERE recovery.order_id = outbox.order_id AND recovery.recovery_url IS NOT NULL)))`,
      says: n => `${plural(n, 'aviso que SanSoul no entiende queda', 'avisos que SanSoul no entiende quedan')} en espera. Saldrán al volver a Soleá; si no se va a volver, hay que atenderlos a mano.`
    },
    { sql: `UPDATE outbox SET next_attempt_at = ${now}, attempts = 0, last_error = NULL, updated_at = ${now} WHERE status = 'pending' AND last_error = 'unsupported_event' AND event_type IN (${list(THEIRS)})` },
    {
      sql: `UPDATE outbox SET payload_json = json_set(payload_json, '$.tracking', (SELECT tracking FROM order_shipments AS shipment WHERE shipment.order_id = outbox.order_id)), updated_at = ${now}
        WHERE event_type = 'buyer.shipped' AND status = 'pending' AND EXISTS (SELECT 1 FROM order_shipments AS shipment WHERE shipment.order_id = outbox.order_id AND shipment.tracking IS NOT NULL)`
    },
    // SanSoul puts these on hold with the next purchase and tells the shop. Done here it tells nobody, and it is
    // known which ones to undo.
    {
      sql: `INSERT INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, last_error, created_at, updated_at)
        SELECT id || ':payment.inventory_exception', id, 'payment.inventory_exception', json_object('eventKey', id || ':payment.inventory_exception', 'orderId', id, 'eventType', 'payment.inventory_exception', 'moved', 1), 'delivered', 0, ${now}, '${PARKED_READY}', ${now}, ${now}
        FROM orders WHERE payment_status = 'partially_refunded' AND fulfillment_status = 'ready'
        ON CONFLICT(event_key) DO UPDATE SET last_error = '${PARKED_READY}', status = 'delivered'`
    },
    {
      sql: "UPDATE orders SET fulfillment_status = 'inventory_exception' WHERE payment_status = 'partially_refunded' AND fulfillment_status = 'ready'",
      says: n => `${plural(n, 'pedido con una parte devuelta y sin enviar pasa', 'pedidos con una parte devuelta y sin enviar pasan')} a revisión: SanSoul no deja enviarlos.`
    }
  ]
}

async function translate (base: ShopBase, steps: Array<Statement & { says?: (n: number) => string }>, extra: Statement[] = []): Promise<string[]> {
  const changes = await base.write([...steps.map(({ sql }) => ({ sql })), ...extra])
  return steps.flatMap(({ says }, index) => says && changes[index] ? [says(changes[index]!)] : [])
}

const shown = (rows: Row[]) => rows.map(row => row.id).join(', ')

export interface MoveOptions {
  // Only says what it would do.
  check?: boolean
  now?: number
}

// Marks what the base already has, applies the rest (`apply`) and translates what is half done. Repeating it is
// harmless, also after a cut.
export async function fromSansoul (base: ShopBase, apply: () => Promise<void>, { check = false, now = Math.floor(Date.now() / 1000) }: MoveOptions = {}): Promise<string[]> {
  const { marked, applied } = await recognize(base)
  await requireQuiet(base, ['outbox', ...(applied.includes('0006_quotes.sql') ? ['quote_outbox'] : [])], now, 'SanSoul')
  // Before its 0015, SanSoul could leave two payment pages of one quote. Only one is written down in it: a new price
  // would not close the other.
  const loose = await base.read(`SELECT id FROM orders WHERE payment_status IN ('pending', 'failed') AND session_id IS NOT NULL AND expires_at > ${now} AND snapshot_json ->> '$.quote.id' IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM quotes WHERE order_id = orders.id)${applied.includes(SHARED) ? ' AND session_closed_at IS NULL' : ''}`)
  if (loose.length) throw new CliError(`hay páginas de pago de presupuestos que ya no son la vigente (pedidos ${shown(loose)}) y aún se podrían pagar: ciérralas en Stripe, espera a que consten como caducadas y repite. No se ha escrito nada`)
  const pending = files().filter(name => !applied.includes(name))
  const notes = [marked.length ? 'La base ya era de Soleá.' : `La base es la de SanSoul${applied.includes(SHARED) ? ', con su migración 0015' : ''}.`, pending.length ? `${check ? 'Falta' : 'Aplicado'}: ${pending.join(', ')}.` : 'No le falta ninguna migración.']
  if (!check) {
    if (!marked.length) {
      await base.write([
        // As `cf d1 migrations apply` creates it.
        { sql: `CREATE TABLE IF NOT EXISTS ${SHOP_MIGRATIONS_TABLE} (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)` },
        ...applied.map(name => ({ sql: `INSERT OR IGNORE INTO ${SHOP_MIGRATIONS_TABLE} (name) VALUES (?)`, params: [name] }))
      ])
    }
    if (pending.length) await apply()
    const wrong = differences(schemaOf(await base.read(SCHEMA_SQL)), await schemaAfter(files()))
    if (wrong.length) throw new CliError(`las migraciones no han dejado la base como se esperaba:\n${wrong.map(line => `  ${line}`).join('\n')}`)
    notes.push(...await translate(base, arrival(now)))
  }
  const theirs = await one(base, `SELECT COUNT(*) AS n FROM outbox WHERE status <> 'delivered' AND event_type IN (${list(THEIRS)})`)
  if (theirs) notes.push(`${plural(theirs, 'aviso', 'avisos')} de SanSoul que Soleá no envía (copias en Drive o facturas al comprador): mejor vaciar la cola de SanSoul antes de cambiar.`)
  const unbilled = await base.read("SELECT id FROM orders WHERE payment_status IN ('paid', 'partially_refunded') AND EXISTS (SELECT 1 FROM invoices) AND NOT EXISTS (SELECT 1 FROM invoices WHERE invoices.order_id = orders.id AND reference = 'order') ORDER BY created_at DESC LIMIT 20")
  if (unbilled.length) notes.push(`Cobrados y sin factura: ${shown(unbilled)}. Si les toca, se emite con el botón del pedido.`)
  const twice = await base.read("SELECT id FROM orders WHERE refund_amount_minor > 0 AND EXISTS (SELECT 1 FROM invoices WHERE invoices.order_id = orders.id AND reference = 'replacement') AND NOT EXISTS (SELECT 1 FROM invoices WHERE invoices.order_id = orders.id AND reference = 'replacement-refund-' || refund_amount_minor) ORDER BY created_at DESC LIMIT 20")
  if (twice.length) notes.push(`Con factura completa y dinero devuelto: ${shown(twice)}. SanSoul rectificó la simplificada, no la completa: pregunta al asesor si falta ese documento.`)
  const open = await base.read(`SELECT id FROM orders WHERE ${openPayment(now)} ORDER BY created_at`)
  if (open.length) notes.push(`Pagos abiertos: ${shown(open)}. Si se pagan después del cambio, el pedido entra solo; su factura, con el botón del pedido.`)
  return notes
}

export async function toSansoul (base: ShopBase, { check = false, now = Math.floor(Date.now() / 1000) }: MoveOptions = {}): Promise<string[]> {
  const { marked, applied } = await recognize(base)
  if (!marked.length || applied.length !== files().length) throw new CliError('la base no está al día en Soleá: no hay nada que devolver a SanSoul')
  await requireQuiet(base, ['outbox', 'quote_outbox'], now, 'Soleá')
  // SanSoul would let the same money be returned again.
  const asked = await base.read("SELECT DISTINCT order_id AS id FROM refunds WHERE status = 'requested'")
  if (asked.length) throw new CliError(`hay reembolsos que Stripe no ha confirmado (${shown(asked)}): ábrelos en Pedidos, comprueba cómo quedaron y repite. No se ha escrito nada`)
  // SanSoul's 0015 may have been applied here: its deploy would fail trying to add it again.
  const history = (await base.read(`SELECT name FROM sqlite_master WHERE name = '${SANSOUL_TABLE}'`)).length
  const extra = history ? [{ sql: `INSERT INTO ${SANSOUL_TABLE} (name) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM ${SANSOUL_TABLE} WHERE name = ?)`, params: [SANSOUL_SHARED, SANSOUL_SHARED] }] : []
  const notes = history ? [] : [`La base no tiene ${SANSOUL_TABLE}: comprueba con qué tabla lleva SanSoul sus migraciones y que conste la 0015.`]
  if (!check) notes.push(...await translate(base, departure(now), extra))
  const quotes = await one(base, "SELECT COUNT(*) AS n FROM quote_outbox WHERE status <> 'delivered'")
  if (quotes) notes.push(`${plural(quotes, 'presupuesto', 'presupuestos')} sin salir por correo: SanSoul no los enviará. Envíalos antes desde Soleá o vuelve a enviarlos desde SanSoul.`)
  const making = await base.read("SELECT id FROM orders WHERE payment_status = 'partially_refunded' AND fulfillment_status = 'manufacturing'")
  if (making.length) notes.push(`En fabricación y con una parte devuelta: ${shown(making)}. SanSoul no deja marcarlos como enviados.`)
  const billing = await base.read("SELECT orders.id FROM orders JOIN order_billing ON order_billing.order_id = orders.id WHERE payment_status = 'pending' AND session_id IS NOT NULL")
  if (billing.length) notes.push(`Pagos abiertos con NIF: ${shown(billing)}. Si se pagan en SanSoul, su factura saldría sin el NIF: hay que añadirlo después en el pedido.`)
  return notes
}

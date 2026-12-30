import type { Catalog, InvoicesConfig, OrderSnapshot, Seller } from '../types.ts'
import { ShopError } from './http.ts'
import { InvoiceError, buildAmountCreditNoteData, buildCreditNoteData, buildInvoiceData, buildItemCreditNoteData, buildReplacementCreditData, buildReplacementData, openTaxes } from './invoice-data.ts'
import type { FiscalBuyer, InvoiceOrder, RefundedUnits } from './invoice-data.ts'
import type { InvoiceData, InvoiceRow } from './invoice-pdf.ts'
import { lineKey } from './quotes.ts'

// Issued documents. A row of `invoices` is never changed nor deleted (triggers of 0001): what was wrong is
// corrected with another document. Each one has a reference inside its order, which makes repeating harmless:
// - `order`: the invoice of the sale; `replacement`: the full one that takes its place;
// - `refund-<total returned so far>`: the credit note of that refund, in `credit_note`;
// - `replacement-refund-<…>`: the negative full invoice that takes the place of that credit note.

const COLUMNS = 'id, kind, order_id, reference, series, number, issued_at, total_minor, data_json'
const REPLACED_CREDIT = 'replacement-'

export const DOCUMENT_COPIES = { 'invoice.buyer': 'buyer', 'invoice.drive': 'drive', 'invoice.advisor': 'advisor' } as const
export type CopyEvent = keyof typeof DOCUMENT_COPIES

export type OwnInvoices = Catalog & { invoices: InvoicesConfig, seller: Seller }
export const issuesInvoices = (catalog: Catalog): catalog is OwnInvoices => Boolean(catalog.invoices && catalog.seller)
export function requireInvoices (catalog: Catalog): OwnInvoices {
  if (!issuesInvoices(catalog)) throw new ShopError('invoices_not_issued', 409)
  return catalog
}

// Simplified and full documents take their numbers from different series (art. 7.1.a RD 1619/2012), and so do
// the ones that correct them. The ones of a test shop have their own, so they never take a real number even if the
// same database goes live.
export function seriesOf ({ series, yearly }: InvoicesConfig, kind: InvoiceRow['kind'], data: Pick<InvoiceData, 'customer' | 'date' | 'test'>): string {
  const full = Boolean(data.customer.taxId)
  const prefix = `${data.test ? 'PRUEBA-' : ''}${series[kind === 'credit_note' ? (full ? 'fullCredit' : 'simplifiedCredit') : full ? 'full' : 'simplified']}`
  return yearly ? `${prefix}-${data.date.slice(0, 4)}` : prefix
}

interface Issue {
  orderId: string
  kind: InvoiceRow['kind']
  reference: string
  data: InvoiceData
  issuedAt: number
  // Whether it goes to the buyer, if the shop sends that kind of document.
  toBuyer?: boolean
  // Condition that must still be true when it is written, and its parameters.
  when?: string
  args?: unknown[]
}

const find = (db: D1Database, orderId: string, kind: InvoiceRow['kind'], reference: string) => db.prepare(`SELECT ${COLUMNS} FROM invoices WHERE order_id = ? AND kind = ? AND reference = ?`).bind(orderId, kind, reference)

// The only place where a document is issued. The number is taken by the statement that stores it, so two at once
// never share one and a failure leaves no gap. Its copies are queued in the same batch, only the first time.
// Null: `when` was no longer true.
export async function issueInvoice (db: D1Database, { invoices: config }: OwnInvoices, { orderId, kind, reference, data, issuedAt, toBuyer = true, when = '1', args = [] }: Issue): Promise<InvoiceRow | null> {
  const series = seriesOf(config, kind, data)
  const copies: CopyEvent[] = [
    ...(toBuyer && (config.buyer === 'always' || (config.buyer !== 'never' && (data.customer.taxId || config.buyer === 'requested'))) ? ['invoice.buyer' as const] : []),
    ...(config.drive ? ['invoice.drive' as const] : []),
    ...(config.advisor ? ['invoice.advisor' as const] : [])
  ]
  const [, , stored] = await db.batch<InvoiceRow>([
    db.prepare(`
      INSERT INTO invoices (kind, order_id, reference, series, number, issued_at, total_minor, data_json)
      SELECT ?, ?, ?, ?, COALESCE((SELECT MAX(number) FROM invoices WHERE series = ?), ? - 1) + 1, ?, ?, ? WHERE ${when}
      ON CONFLICT(order_id, kind, reference) DO NOTHING
    `).bind(kind, orderId, reference, series, series, config.start, issuedAt, data.totalMinor, JSON.stringify(data), ...args),
    db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT i.order_id || ':' || copy.value || ':' || i.id, i.order_id, copy.value, json_object('invoiceId', i.id), 'pending', 0, ?1, ?1, ?1
      FROM invoices i, json_each(?2) AS copy WHERE changes() > 0 AND i.order_id = ?3 AND i.kind = ?4 AND i.reference = ?5
        AND (copy.value <> 'invoice.buyer' OR ?6 OR (SELECT snapshot_json ->> '$.invoiceRequested' FROM orders WHERE id = ?3))
    `).bind(issuedAt, JSON.stringify(copies), orderId, kind, reference, config.buyer !== 'requested' || data.customer.taxId ? 1 : 0),
    find(db, orderId, kind, reference)
  ])
  return stored.results[0] ?? null
}

const loadOrder = (db: D1Database, orderId: string) => db.prepare(`
  SELECT o.id, o.snapshot_json, o.amount_total_minor, o.payment_status, o.updated_at,
    d.buyer_name, d.buyer_email, d.recipient_name, d.buyer_business_name, d.buyer_tax_id, d.address_line1, d.address_line2,
    d.postal_code, d.locality, d.administrative_area, d.country_code, b.address_json AS billing_address,
    (SELECT MIN(created_at) FROM outbox WHERE event_key >= o.id || ':payment.' AND event_key < o.id || ':payment/') AS paid_at
  FROM orders o LEFT JOIN order_delivery_details d ON d.order_id = o.id LEFT JOIN order_billing b ON b.order_id = o.id WHERE o.id = ?
`).bind(orderId).first<InvoiceOrder & { payment_status: string, updated_at: number, paid_at: number | null }>()

// The invoice of a paid order: the one it has, or a new one.
export async function issueOrderInvoice (db: D1Database, catalog: OwnInvoices, orderId: string, now: number): Promise<InvoiceRow> {
  const existing = await find(db, orderId, 'invoice', 'order').first<InvoiceRow>()
  if (existing) return existing
  const order = await loadOrder(db, orderId)
  if (!order || !['paid', 'partially_refunded', 'refunded'].includes(order.payment_status)) throw new InvoiceError('invoice_order_not_paid')
  const data = buildInvoiceData({ order, seller: catalog.seller, config: catalog.invoices, issuedAt: now, paidAt: order.paid_at ?? order.updated_at })
  return (await issueInvoice(db, catalog, { orderId, kind: 'invoice', reference: 'order', data, issuedAt: now }))!
}

// Also one asked for and not confirmed yet: Stripe may have made it already.
const REFUNDED = "SELECT 1 FROM orders WHERE id = ? AND (refund_amount_minor > 0 OR EXISTS (SELECT 1 FROM refunds WHERE order_id = orders.id AND status <> 'failed') OR EXISTS (SELECT 1 FROM invoices WHERE order_id = orders.id AND kind = 'credit_note'))"

// The full invoice for a buyer who gives a tax ID later. With `draft` nothing is written and no number is taken.
// Asking again for the same buyer gives the one already issued; for another, it is refused.
export async function replaceInvoice (db: D1Database, catalog: OwnInvoices, orderId: string, buyer: FiscalBuyer, now: number, draft = false): Promise<InvoiceRow> {
  const { invoices: config } = catalog
  const [sources, replacements, refunded] = await db.batch<any>([find(db, orderId, 'invoice', 'order'), find(db, orderId, 'invoice', 'replacement'), db.prepare(REFUNDED).bind(orderId)])
  const source: InvoiceRow | undefined = sources.results[0]
  if (!source) throw new InvoiceError('invoice_not_issued')
  const data = buildReplacementData(source, buyer, config, now)
  let row: InvoiceRow | null = replacements.results[0] ?? null
  if (!row) {
    // A credit note already corrects the simplified one: it would need its own replacement too.
    if (refunded.results.length) throw new InvoiceError('replacement_after_refund')
    if (draft) return { id: 0, kind: 'invoice', order_id: orderId, reference: 'replacement', series: seriesOf(config, 'invoice', data), number: null, issued_at: now, total_minor: data.totalMinor, data_json: JSON.stringify(data) }
    // Asked again while writing: a refund may have arrived in between.
    row = await issueInvoice(db, catalog, { orderId, kind: 'invoice', reference: 'replacement', data, issuedAt: now, when: `NOT EXISTS (${REFUNDED})`, args: [orderId] })
    if (!row) throw new InvoiceError('replacement_after_refund')
  }
  if (draft || JSON.stringify((JSON.parse(row.data_json) as InvoiceData).customer) !== JSON.stringify(data.customer)) throw new InvoiceError('replacement_exists')
  return row
}

interface RefundStep { status: string, refunded_before_minor: number, amount_minor: number, items: Array<{ item: string, quantity: number }> }

// Which units of which lines a refund of the panel returned, or null when it does not say.
function unitsOf (refund: RefundStep, earlier: RefundStep[], snapshot: OrderSnapshot): RefundedUnits[] | null {
  const units = refund.items.map(({ item, quantity }): RefundedUnits | null => {
    const index = snapshot.items.findIndex((line, position) => lineKey(snapshot, line, position) === item)
    if (index < 0 && item !== 'shipping') return null
    const before = earlier.flatMap(other => other.items).filter(other => other.item === item).reduce((sum, other) => sum + other.quantity, 0)
    return { line: item === 'shipping' ? item : index, quantity, before }
  })
  return units.length && units.every(entry => entry !== null) ? units as RefundedUnits[] : null
}

// Credit notes for everything returned up to `total`, one per refund and in their order, whichever event is
// attended first. Of Stripe's refunds only the total after each one is known, by its notice to the shop. If the invoice was replaced, each one with its negative full invoice.
export async function creditRefunds (db: D1Database, catalog: OwnInvoices, orderId: string, total: number, refundedAt: number, now: number): Promise<void> {
  const { invoices: config } = catalog
  const invoice = await issueOrderInvoice(db, catalog, orderId, now)
  const [orders, documents, refunds, totals] = await db.batch<any>([
    db.prepare('SELECT snapshot_json FROM orders WHERE id = ?').bind(orderId),
    db.prepare(`SELECT ${COLUMNS} FROM invoices WHERE order_id = ? ORDER BY id`).bind(orderId),
    db.prepare(`
      SELECT status, refunded_before_minor, amount_minor, (SELECT json_group_array(json_object('item', item, 'quantity', quantity)) FROM refund_items WHERE refund_id = refunds.id) AS items
      FROM refunds WHERE order_id = ? AND status <> 'failed' ORDER BY refunded_before_minor
    `).bind(orderId),
    db.prepare("SELECT payload_json ->> 'refundAmountMinor' AS total, created_at FROM outbox WHERE event_key >= ?1 || ':payment.refund:' AND event_key < ?1 || ':payment.refund;'").bind(orderId)
  ])
  const snapshot = JSON.parse(orders.results[0].snapshot_json) as OrderSnapshot
  const steps: RefundStep[] = refunds.results.map((row: any) => ({ ...row, items: JSON.parse(row.items) }))
  const notes: InvoiceRow[] = documents.results.filter((row: InvoiceRow) => row.kind === 'credit_note')
  const replacement: InvoiceRow | undefined = documents.results.find((row: InvoiceRow) => row.reference === 'replacement')
  const target = Math.min(total, invoice.total_minor)
  let credited = notes.reduce((sum, note) => sum - note.total_minor, 0)
  while (credited < target) {
    const own = steps.find(step => step.refunded_before_minor === credited && credited + step.amount_minor <= target)
    // Nobody knows yet whether this money is that refund or another one made in Stripe. It is tried again later.
    if (own?.status === 'requested') throw new Error('refund_unconfirmed')
    // Up to the next refund, which has its own note.
    const ends = [...steps.map(step => step.refunded_before_minor), ...totals.results.map((row: any) => row.total as number)].filter(end => end > credited)
    const amount = own ? own.amount_minor : Math.min(target, ...ends) - credited
    const context = { invoice, config, issuedAt: now, refundedAt: totals.results.find((row: any) => row.total === credited + amount)?.created_at ?? refundedAt }
    const units = own && unitsOf(own, steps.filter(step => step.refunded_before_minor < credited), snapshot)
    const open = openTaxes(invoice, notes)
    let data = !notes.length && amount === invoice.total_minor ? buildCreditNoteData(context) : units ? buildItemCreditNoteData(context, units) : null
    // By amount too if the items do not fit in what is left of their rate, after a refund made in Stripe.
    const fits = (note: InvoiceData) => -note.totalMinor === amount && note.taxes.every(group => open.some(left => left.mode === group.mode && left.rateBps === group.rateBps && left.baseMinor + group.baseMinor >= 0 && left.taxMinor + group.taxMinor >= 0))
    if (!data || !fits(data)) data = buildAmountCreditNoteData(context, amount, open)
    const note = await issueInvoice(db, catalog, {
      orderId, kind: 'credit_note', reference: `refund-${credited + amount}`, data, issuedAt: now, toBuyer: !replacement,
      // Calculated on what was credited until now. If somebody else added one, it starts over in the next attempt.
      when: "(SELECT COALESCE(-SUM(total_minor), 0) FROM invoices WHERE order_id = ? AND kind = 'credit_note') = ?",
      args: [orderId, credited]
    })
    if (!note) throw new Error('credit_note_conflict')
    notes.push(note)
    credited += amount
  }
  // Read again: the invoice may have been replaced just before the first note.
  const current = replacement ?? await find(db, orderId, 'invoice', 'replacement').first<InvoiceRow>()
  if (!current) return
  for (const note of notes) {
    const reference = `${REPLACED_CREDIT}${note.reference}`
    if (documents.results.some((row: InvoiceRow) => row.reference === reference)) continue
    await issueInvoice(db, catalog, { orderId, kind: 'invoice', reference, data: buildReplacementCreditData(note, current, config, now), issuedAt: now })
  }
}

export const loadInvoice = (db: D1Database, orderId: string, id: number) => db.prepare(`SELECT ${COLUMNS} FROM invoices WHERE id = ? AND order_id = ?`).bind(id, orderId).first<InvoiceRow>()

// --- For the panel ---

export interface InvoiceSummary {
  id: number
  kind: InvoiceRow['kind']
  reference: string
  series: string
  number: number
  digits: number | null
  total_minor: number
  date: string
  tax_id: string | null
  name: string | null
  address: string | null
}

// Without the documents themselves, which would have to be read whole.
export const summaryStatement = (db: D1Database, orderId: string) => db.prepare(`
  SELECT id, kind, reference, series, number, total_minor, data_json ->> '$.numberDigits' AS digits, data_json ->> '$.date' AS date,
    data_json ->> '$.customer.taxId' AS tax_id, data_json ->> '$.customer.name' AS name, data_json ->> '$.customer.address' AS address
  FROM invoices WHERE order_id = ? ORDER BY id
`).bind(orderId)

// Also the copies SanSoul left in Drive.
export const deliveriesStatement = (db: D1Database, orderId: string) => db.prepare(`
  SELECT invoice_id, destination, link, delivered_at FROM invoice_deliveries WHERE invoice_id IN (SELECT id FROM invoices WHERE order_id = ?1)
  UNION ALL SELECT invoice_id, 'drive', link, created_at FROM invoice_archive WHERE invoice_id IN (SELECT id FROM invoices WHERE order_id = ?1)
  ORDER BY delivered_at
`).bind(orderId)

// The one that takes the place of this one, if there is any. The rest are in force.
export function replacedBy (row: Pick<InvoiceRow, 'kind' | 'reference'>, all: InvoiceSummary[]): InvoiceSummary | undefined {
  const wanted = row.kind === 'credit_note' ? `${REPLACED_CREDIT}${row.reference}` : row.reference === 'order' ? 'replacement' : null
  return all.find(other => other.kind === 'invoice' && other.reference === wanted)
}

import type { createMailer } from '../../server/mail/index.ts'
import type { Authority } from '../../server/types.ts'
import type { Catalog, DriveFolder, ShopEnv } from '../types.ts'
import { InvoiceError } from './invoice-data.ts'
import { invoiceFilename, renderInvoicePdf } from './invoice-pdf.ts'
import type { InvoiceData, InvoiceRow } from './invoice-pdf.ts'
import { DOCUMENT_COPIES, creditRefunds, issueOrderInvoice, issuesInvoices, loadInvoice } from './invoices.ts'
import type { CopyEvent } from './invoices.ts'
import { Hold, Skip } from './outcomes.ts'

// The part of the outbox that issues documents and takes them to their places. Each step is its own row, so each
// one goes in an invocation of its own (notices.ts) and a mail that fails never repeats a number.

interface Row { event_key: string, order_id: string, event_type: string, payload_json: string, created_at: number }
type Mailer = Pick<ReturnType<typeof createMailer>, 'resolve' | 'driveAuthority' | 'gmail'>

const DRIVE_TIMEOUT_MS = 20_000

export const isIssue = (type: string) => type === 'invoice.issue' || type === 'invoice.credit'
export const isFiling = (type: string) => type === 'invoice.drive' || type === 'invoice.advisor'

export async function issueDocuments (db: D1Database, catalog: Catalog, row: Row, now: number): Promise<void> {
  // The shop has another program now: it issues them.
  if (!issuesInvoices(catalog)) throw new Skip('disabled')
  // A refund may be told before the payment, which brings the buyer: an invoice without them could not be changed.
  // It is tried again until they arrive.
  const known = await db.prepare("SELECT 1 FROM order_delivery_details WHERE order_id = ?1 UNION ALL SELECT 1 FROM invoices WHERE order_id = ?1 LIMIT 1").bind(row.order_id).first()
  if (!known) throw new Error('buyer_unknown')
  try {
    if (row.event_type === 'invoice.issue') await issueOrderInvoice(db, catalog, row.order_id, now)
    else await creditRefunds(db, catalog, row.order_id, JSON.parse(row.payload_json).refundAmountMinor, row.created_at, now)
  } catch (error) {
    if (error instanceof InvoiceError) throw new Hold(error.code)
    throw error
  }
}

export async function documentOf (db: D1Database, row: Pick<Row, 'order_id' | 'payload_json'>): Promise<InvoiceRow> {
  const invoice = await loadInvoice(db, row.order_id, JSON.parse(row.payload_json).invoiceId)
  if (!invoice) throw new Skip('invoice_missing')
  return invoice
}

export const attachmentOf = (invoice: InvoiceRow, catalog: Catalog) => ({ name: invoiceFilename(invoice), type: 'application/pdf', bytes: renderInvoicePdf(invoice, catalog.invoices) })

// One folder per year. The same document is not filed twice.
export async function fileDocument (env: ShopEnv, db: D1Database, catalog: Catalog, row: Row, mailer: Mailer): Promise<string | null> {
  const advisor = row.event_type === 'invoice.advisor'
  const folder: DriveFolder | undefined = catalog.invoices?.[advisor ? 'advisor' : 'drive']
  if (!folder) throw new Skip('disabled')
  const invoice = await documentOf(db, row)
  const data = JSON.parse(invoice.data_json) as InvoiceData
  const test = env.COMMERCE_ENV !== 'live' || data.test
  // Invented invoices must not reach whoever keeps the books.
  if (test && advisor) throw new Skip('test_shop')
  const merchant = await mailer.resolve(env, 'commerce.merchant', { fallback: env.COMMERCE_NOTIFY_ACCOUNT }).catch(() => null)
  const authority = await mailer.driveAuthority(env, merchant)
  if (!authority) throw new Hold('drive_unconfigured')
  const inside = test ? 'Pruebas' : data.date.slice(0, 4)
  const { link } = await mailer.gmail.archiveFile({
    env,
    authority: authority as Authority,
    ...('id' in folder ? { root: folder.id, path: [inside] } : { path: [folder.name, inside] }),
    // Two shops may share the account, the folder and even the series.
    key: `${new URL(catalog.origin).hostname}:${invoice.id}`,
    ...attachmentOf(invoice, catalog),
    signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS)
  })
  return link
}

export const deliveryStatement = (db: D1Database, row: Row, link: string | null, now: number) => db.prepare(`
  INSERT OR IGNORE INTO invoice_deliveries (event_key, invoice_id, destination, link, delivered_at) VALUES (?, ?, ?, ?, ?)
`).bind(row.event_key, JSON.parse(row.payload_json).invoiceId, DOCUMENT_COPIES[row.event_type as CopyEvent], link, now)

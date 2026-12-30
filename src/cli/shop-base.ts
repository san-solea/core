import { readFileSync } from 'node:fs'
import { cloudflare, CliError, LOCAL_SHOP_D1, SHOP_DB } from './project.ts'
import type { Project } from './project.ts'

export type Row = Record<string, string | number | null>
export interface Statement { sql: string, params?: Array<string | number | null> }

// The base of a shop, wherever it is: Cloudflare's API here, SQLite or Miniflare in the tests.
export interface ShopBase {
  read: (sql: string) => Promise<Row[]>
  // All or nothing. How many rows each statement changed.
  write: (list: Statement[]) => Promise<number[]>
}

export function shopBase (project: Project): ShopBase {
  if (!project.shopD1) throw new CliError(`esta web no tiene la base de la tienda (${SHOP_DB}) en cloudflare.config.ts`)
  if (project.shopD1 === LOCAL_SHOP_D1) throw new CliError(`${SHOP_DB} no tiene el ID de una base de Cloudflare: escribe en cloudflare.config.ts el de la tienda que se traspasa`)
  if (!project.account) throw new CliError('cloudflare.config.ts: falta accountId')
  const query = (body: unknown) => cloudflare<Array<{ results: Row[], meta: { changes?: number } }>>(`/accounts/${project.account}/d1/database/${project.shopD1}/query`, { method: 'POST', body })
  return {
    read: async sql => (await query({ sql }))[0]!.results,
    write: async batch => (await query({ batch })).map(result => result.meta.changes ?? 0)
  }
}

// --- `solea shop-status`: what the shop has, to compare before and after a change of engine ---
// Only counts, amounts and references: nothing of the buyers.

export interface Count { what: string, n: number, minor?: number }
export interface ShopStatus {
  at: string
  // Same key, same thing: what is compared.
  counts: Record<string, Count>
  // To look at by hand: it changes by itself.
  open: Row[]
  notices: Row[]
}

const COUNTS: Array<{ group: string, tables: string[], sql: string }> = [
  { group: 'pedidos', tables: ['orders'], sql: "SELECT payment_status || ' / ' || fulfillment_status AS key, COUNT(*) AS n, SUM(amount_total_minor) AS minor FROM orders GROUP BY 1" },
  { group: 'devuelto', tables: ['orders'], sql: "SELECT 'total' AS key, COUNT(*) AS n, SUM(refund_amount_minor) AS minor FROM orders WHERE refund_amount_minor > 0" },
  { group: 'facturas de la serie', tables: ['invoices'], sql: "SELECT series || ', último número ' || MAX(number) AS key, COUNT(*) AS n, SUM(total_minor) AS minor FROM invoices GROUP BY series" },
  { group: 'presupuestos', tables: ['quotes'], sql: 'SELECT status AS key, COUNT(*) AS n, SUM(total_minor) AS minor FROM quotes GROUP BY 1' },
  { group: 'numeración de presupuestos', tables: ['quotes'], sql: "SELECT year || ', último número ' || MAX(number) AS key, COUNT(*) AS n FROM quotes GROUP BY year" },
  { group: 'unidades', tables: ['stock_reservations'], sql: 'SELECT status AS key, COUNT(*) AS n, SUM(quantity) AS minor FROM stock_reservations GROUP BY 1' },
  { group: 'contactos', tables: ['contacts'], sql: "SELECT CASE WHEN unsubscribed_at IS NOT NULL THEN 'de baja' WHEN consent_promotions THEN 'con permiso' ELSE 'sin permiso' END AS key, COUNT(*) AS n FROM contacts GROUP BY 1" },
  { group: 'avisos de compra a medias', tables: ['checkout_recoveries'], sql: 'SELECT status AS key, COUNT(*) AS n FROM checkout_recoveries GROUP BY 1' },
  { group: 'eventos de Stripe', tables: ['webhook_events'], sql: 'SELECT status AS key, COUNT(*) AS n FROM webhook_events GROUP BY 1' },
  { group: 'reembolsos por artículo', tables: ['refunds'], sql: 'SELECT status AS key, COUNT(*) AS n, SUM(amount_minor) AS minor FROM refunds GROUP BY 1' }
]

// Somebody can still pay it. SanSoul calls `failed` a declined card whose page is open for another try.
export const openPayment = (now: number) => `session_id IS NOT NULL AND (payment_status = 'pending' OR (payment_status = 'failed' AND expires_at > ${now}))`

export async function shopStatus (base: ShopBase, now = Math.floor(Date.now() / 1000)): Promise<ShopStatus> {
  const tables = new Set((await base.read("SELECT name FROM sqlite_master WHERE type = 'table'")).map(row => String(row.name)))
  if (!tables.has('orders') || !tables.has('outbox')) throw new CliError('la base no es de una tienda: no tiene pedidos')
  const counts: ShopStatus['counts'] = {}
  for (const { group, tables: needed, sql } of COUNTS) {
    if (!needed.every(table => tables.has(table))) continue
    for (const row of await base.read(sql)) {
      if (!row.n) continue
      counts[`${group}: ${row.key}`] = { what: group, n: Number(row.n), ...(row.minor === undefined || row.minor === null ? {} : { minor: Number(row.minor) }) }
    }
  }
  return {
    at: new Date().toISOString(),
    counts,
    open: await base.read(`SELECT id, amount_total_minor AS minor, expires_at, snapshot_json ->> '$.quote.reference' AS quote FROM orders WHERE ${openPayment(now)} ORDER BY expires_at`),
    notices: await base.read(['outbox', ...(tables.has('quote_outbox') ? ['quote_outbox'] : [])].map(queue => `SELECT event_type AS type, status, CASE WHEN next_attempt_at >= 32503680000 THEN 'retenido' ELSE '' END AS held, COALESCE(last_error, '') AS error, COUNT(*) AS n FROM ${queue} WHERE status <> 'delivered' GROUP BY 1, 2, 3, 4`).join(' UNION ALL '))
  }
}

// What is not the same, in words. Empty: nothing was lost.
export function compareStatus (before: ShopStatus, after: ShopStatus): string[] {
  const write = (count?: Count) => count ? `${count.n}${count.minor === undefined ? '' : ` (${count.minor})`}` : 'nada'
  return [...new Set([...Object.keys(before.counts), ...Object.keys(after.counts)])].sort()
    .filter(key => write(before.counts[key]) !== write(after.counts[key]))
    .map(key => `${key}: antes ${write(before.counts[key])}, ahora ${write(after.counts[key])}`)
}

// What moves by itself, or on purpose with the change: said apart, so nobody takes «Igual» for more than it is.
export function compareMoving (before: ShopStatus, after: ShopStatus): string[] {
  const notices = ({ notices: rows }: ShopStatus) => rows.map(({ type, status, held, error, n }) => `${type} ${n} ${[status, held, error].filter(Boolean).join(', ')}`).sort().join('; ') || 'ninguno'
  const open = ({ open: rows }: ShopStatus) => rows.map(row => row.id).sort().join(', ') || 'ninguno'
  return ([['Avisos sin entregar', notices], ['Pagos abiertos', open]] as const).filter(([, of]) => of(before) !== of(after)).map(([what, of]) => `${what}: antes ${of(before)}; ahora ${of(after)}`)
}

const when = (time: unknown) => new Date(Number(time) * 1000).toISOString().slice(0, 16).replace('T', ' ')

export function explainStatus (status: ShopStatus): string {
  const section = (title: string, lines: string[]) => [title, ...(lines.length ? lines : ['nada']).map(line => `  ${line}`)]
  return [
    ...section('Recuentos (entre paréntesis, céntimos o unidades):', Object.entries(status.counts).map(([key, { n, minor }]) => `${key}: ${n}${minor === undefined ? '' : ` (${minor})`}`)),
    ...section('Pagos abiertos (hora UTC en que caducan):', status.open.map(row => `${row.id} · ${row.minor} · ${when(row.expires_at)}${row.quote ? ` · presupuesto ${row.quote}` : ''}`)),
    ...section('Avisos sin entregar:', status.notices.map(row => `${row.type}: ${row.n} ${[row.status, row.held, row.error].filter(Boolean).join(', ')}`))
  ].join('\n')
}

export async function reportStatus (project: Project, { json = false, compare }: { json?: boolean, compare?: string } = {}): Promise<boolean> {
  const status = await shopStatus(shopBase(project))
  if (!compare) {
    console.log(json ? JSON.stringify(status, null, 1) : explainStatus(status))
    return true
  }
  let before: ShopStatus
  try {
    before = JSON.parse(readFileSync(compare, 'utf8'))
  } catch {
    throw new CliError(`${compare}: no es lo que guarda \`solea shop-status --json\``)
  }
  const changes = compareStatus(before, status)
  console.log(changes.length ? `Ha cambiado desde ${before.at}:\n${changes.map(line => `  ${line}`).join('\n')}` : `Igual que ${before.at}: pedidos, importes, facturas y numeración.`)
  const moving = compareMoving(before, status)
  if (moving.length) console.log(`Para repasar:\n${moving.map(line => `  ${line}`).join('\n')}`)
  return !changes.length
}

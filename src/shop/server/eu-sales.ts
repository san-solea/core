import type { Catalog, ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'
import { localDate, yearStart } from './time-zones.ts'
import { POSTAL_CODE_FORMATS } from './totals.ts'

export interface EuSales { year: number, current_minor: number, previous_minor: number, limit_minor: number, currency: string, minor_unit: number }

// Sales with tax to the other member states, without that tax and with their shipping: what the shop's accountant
// compares with the yearly limit. The ones without tax to companies do not count, and what was returned is taken out.
// The number only informs: no rate changes by itself.
export async function euSales (db: D1Database, env: ShopEnv, catalog: Catalog, now: number): Promise<EuSales> {
  const { country, euSalesLimitMinor: limit } = catalog
  if (!country || !limit) throw new ShopError('not_found', 404)
  const timezone = catalog.invoices?.timezone ?? 'Europe/Madrid'
  const year = Number(localDate(now, timezone).slice(0, 4))
  const start = yearStart(year, timezone)
  const { results } = await db.prepare(`
    SELECT created_at >= ?1 AS current, SUM(ROUND(1.0 * (snapshot_json ->> '$.totals.netMinor') * (amount_total_minor - refund_amount_minor) / amount_total_minor)) AS net
    FROM orders INDEXED BY orders_newest
    WHERE created_at >= ?2 AND payment_status IN ('paid', 'partially_refunded') AND amount_total_minor > 0
      AND snapshot_json ->> '$.totals.destination.country' IN (SELECT value FROM json_each(?3))
      AND snapshot_json ->> '$.totals.taxMinor' > 0 AND COALESCE(snapshot_json ->> '$.test', 0) = ?4
    GROUP BY 1
  `).bind(start, yearStart(year - 1, timezone), JSON.stringify(Object.keys(POSTAL_CODE_FORMATS).filter(code => code !== country)), env.COMMERCE_ENV === 'live' ? 0 : 1).all<{ current: number, net: number }>()
  const sum = (current: number) => results.find(row => row.current === current)?.net ?? 0
  return { year, current_minor: sum(1), previous_minor: sum(0), limit_minor: limit, currency: catalog.currency, minor_unit: catalog.minorUnit }
}

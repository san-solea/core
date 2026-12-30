import type { CarrierConfig, Catalog, Destination, ShopEnv, SnapshotItem } from '../types.ts'
import { packlinkRate } from './packlink.ts'

// Prices asked to a carrier. Another carrier is another function here; the rest of the shop only knows `Rate`.

export interface Parcel { sizeCm: number[], weightGrams: number }
export interface RateRequest { to: Destination, parcel: Parcel }

export type Rate =
  | { status: 'ok', netMinor: number, service: string }
  // It answered, and nothing of what the shop uses goes there.
  | { status: 'none' }
  | { status: 'failed', reason: string }

const PROVIDERS: Record<CarrierConfig['provider'], (env: ShopEnv, config: CarrierConfig, request: RateRequest, signal: AbortSignal) => Promise<Rate>> = { packlink: packlinkRate }

// The buyer is waiting for the total.
const TIMEOUT_MS = 3000

// One unit goes in its own box; several, in the shop's, with their weights together.
export function parcelOf (items: SnapshotItem[], weightGrams: number, catalog: Catalog): Parcel {
  const [item] = items
  const own = items.length === 1 && item.quantity === 1 ? catalog.products.find(product => product.id === item.productId)?.dimensionsCm : undefined
  return { sizeCm: own ?? catalog.carrier!.boxCm, weightGrams }
}

// It never throws: without a price there is the shop's own, or a quote.
export async function askRate (env: ShopEnv, config: CarrierConfig, request: RateRequest): Promise<Rate> {
  let rate: Rate
  try {
    rate = await PROVIDERS[config.provider](env, config, request, AbortSignal.timeout(TIMEOUT_MS))
  } catch {
    rate = { status: 'failed', reason: 'carrier_unavailable' }
  }
  // Without the postal code.
  if (rate.status === 'failed') console.error('shop_carrier_failed', config.provider, rate.reason, request.to.country)
  return rate
}

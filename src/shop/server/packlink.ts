import type { CarrierConfig, ShopEnv } from '../types.ts'
import type { Rate, RateRequest } from './carriers.ts'
import { writtenPostalCode } from './totals.ts'

// Packlink PRO. It has no public documentation: the shape comes from its own module for WooCommerce and from real
// answers (28/12/2026). Each postal code goes as its country writes it; with another spacing it answers 400, and
// also for a code it does not have.
const API = 'https://api.packlink.com/v1/services'

interface Service {
  id?: unknown
  name?: unknown
  carrier_name?: unknown
  dropoff?: unknown
  delivery_to_parcelshop?: unknown
  currency?: unknown
  price?: { base_price?: unknown }
}

const same = (left: unknown, right: string) => typeof left === 'string' && left.trim().toLowerCase() === right.toLowerCase()

export async function packlinkRate (env: ShopEnv, config: CarrierConfig, { to, parcel }: RateRequest, signal: AbortSignal): Promise<Rate> {
  const key = env.PACKLINK_API_KEY
  // The price without an account is only good to try: the shop's own may be another.
  if (!key && env.COMMERCE_ENV !== 'test') return { status: 'failed', reason: 'carrier_unconfigured' }
  const { from } = config
  const [length, width, height] = parcel.sizeCm
  const query = new URLSearchParams({
    platform: 'PRO',
    platform_country: from.country,
    'from[country]': from.country,
    'from[zip]': writtenPostalCode(from.country, from.postalCode),
    'to[country]': to.country,
    'to[zip]': writtenPostalCode(to.country, to.postalCode),
    'packages[0][length]': String(length),
    'packages[0][width]': String(width),
    'packages[0][height]': String(height),
    'packages[0][weight]': String(parcel.weightGrams / 1000)
  })
  const response = await fetch(`${API}${key ? '' : '/unregistered-user-pricing'}?${query}`, { signal, headers: { accept: 'application/json', ...(key ? { authorization: key } : {}) } })
  if (response.status === 400) return { status: 'failed', reason: 'carrier_unknown_place' }
  if (!response.ok) return { status: 'failed', reason: [401, 403].includes(response.status) ? 'carrier_refused' : 'carrier_unavailable' }
  const services = await response.json() as Service[]
  if (!Array.isArray(services)) return { status: 'failed', reason: 'carrier_invalid_answer' }
  // By what it is, never by its number, which could change.
  const suitable = services.filter(service => same(service?.carrier_name, config.company) && service.dropoff === config.dropOff && service.delivery_to_parcelshop === false)
  if (!suitable.length) return { status: 'none' }
  const priced = suitable.map(service => ({ service, netMinor: Math.round(Number(service.price?.base_price) * 100) }))
    .filter(({ service, netMinor }) => service.currency === 'EUR' && Number.isSafeInteger(netMinor) && netMinor > 0 && netMinor < 1_000_000)
    .sort((a, b) => a.netMinor - b.netMinor)
  if (!priced.length) return { status: 'failed', reason: 'carrier_invalid_answer' }
  const [{ service, netMinor }] = priced
  return { status: 'ok', netMinor, service: `${config.company} · ${String(service.name).trim().slice(0, 80)}` }
}

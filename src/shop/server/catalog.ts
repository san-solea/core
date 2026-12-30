import type { CartItem, Catalog, PricedSnapshot, SnapshotItem } from '../types.ts'
import { ShopError } from './http.ts'
import { MAX_ITEMS, MAX_ORDER_MINOR, MAX_QUANTITY, MAX_WEIGHT_GRAMS, PRODUCT_ID, SKU, VERSION } from './limits.ts'
import { assertTotalsPolicy } from './totals.ts'

const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value)
const integer = (value: unknown, min: number, max: number) => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

// The build already explained any mistake with its file and field (config.ts); this is the Worker's own
// check, once per instance, that what it loaded is a catalog it can charge with.
export function assertCatalog (catalog: Catalog): Catalog {
  const invalid = (code = 'invalid_catalog'): never => { throw new Error(code) }
  if (!object(catalog) || catalog.schemaVersion !== 2 || !/^[a-f0-9]{64}$/.test(catalog.release || '')) invalid()
  if (!/^[a-z]{3}$/.test(catalog.currency || '') || !integer(catalog.minorUnit, 0, 3)) invalid()
  if (!['made_to_order', 'finite', 'mixed'].includes(catalog.stockMode)) invalid()
  let origin: URL | undefined
  try { origin = new URL(catalog.origin) } catch { invalid() }
  if (!['https:', 'http:'].includes(origin!.protocol) || origin!.origin !== catalog.origin) invalid()
  if (!object(catalog.checkout) || !VERSION.test(catalog.checkout.legalVersion || '')) invalid()
  assertTotalsPolicy(catalog.checkout.totalsPolicy)
  if (catalog.checkout.totalsPolicy.currency !== catalog.currency || catalog.checkout.totalsPolicy.minorUnit !== catalog.minorUnit) invalid('totals_currency_mismatch')
  if (!object(catalog.notices) || !object(catalog.notices.buyer) || typeof catalog.documents !== 'boolean') invalid()
  if (catalog.carrier && (catalog.carrier.provider !== 'packlink' || catalog.carrier.boxCm?.length !== 3 || !catalog.carrier.from?.postalCode)) invalid('invalid_catalog_carrier')
  if (catalog.invoices && (!object(catalog.seller) || !object(catalog.invoices.series) || new Set(Object.values(catalog.invoices.series)).size !== 4)) invalid('invalid_catalog_invoices')
  if (!Array.isArray(catalog.products)) invalid()
  const ids = new Set<string>()
  const skus = new Set<string>()
  for (const product of catalog.products) {
    const wrong = () => invalid('invalid_catalog_product')
    if (!object(product) || !PRODUCT_ID.test(product.id || '') || !SKU.test(product.sku || '')) wrong()
    if (ids.has(product.id) || skus.has(product.sku)) invalid('duplicate_catalog_identity')
    ids.add(product.id)
    skus.add(product.sku)
    if (typeof product.active !== 'boolean' || typeof product.quote !== 'boolean') wrong()
    if (!object(product.names) || !Object.keys(product.names).length || !Object.values(product.names).every(name => typeof name === 'string' && name.length > 0 && name.length <= 200)) wrong()
    if (product.quote ? product.priceMinor !== null : !integer(product.priceMinor, 0, MAX_ORDER_MINOR)) wrong()
    if (product.weightGrams !== null && !integer(product.weightGrams, 1, MAX_WEIGHT_GRAMS)) wrong()
    if (product.stock !== undefined && !integer(product.stock, 0, 1000000)) wrong()
  }
  return catalog
}

// The browser names products and quantities; anything else it sends (a price, a name) is refused.
export function normalizeCart (items: unknown): CartItem[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) throw new ShopError('invalid_cart')
  const seen = new Set<string>()
  return items.map(item => {
    if (!object(item) || Object.keys(item).some(key => !['id', 'quantity'].includes(key))) throw new ShopError('invalid_cart_item')
    if (typeof item.id !== 'string' || !PRODUCT_ID.test(item.id) || seen.has(item.id.toLowerCase())) throw new ShopError('invalid_product_id')
    if (!integer(item.quantity, 1, MAX_QUANTITY)) throw new ShopError('invalid_quantity')
    const id = item.id.toLowerCase()
    seen.add(id)
    return { id, quantity: item.quantity as number }
  }).sort((a, b) => a.id < b.id ? -1 : 1)
}

export function buildOrderSnapshot (catalog: Catalog, cart: CartItem[], orderId: string, locale: string, createdAt: number): PricedSnapshot {
  let subtotalMinor = 0
  let tracked = 0
  const items = cart.map(({ id, quantity }): SnapshotItem => {
    const product = catalog.products.find(candidate => candidate.id === id)
    if (!product || !product.active) throw new ShopError('product_unavailable', 409)
    if (product.quote || product.priceMinor === null) throw new ShopError('quote_only', 409)
    const lineTotalMinor = product.priceMinor * quantity
    subtotalMinor += lineTotalMinor
    if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor > MAX_ORDER_MINOR) throw new ShopError('order_total_too_large')
    if (product.stock !== undefined) tracked++
    return {
      productId: product.id,
      sku: product.sku,
      ...(product.code ? { code: product.code } : {}),
      name: product.names[locale] || product.names[catalog.defaultLocale] || Object.values(product.names)[0],
      quantity,
      unitAmountMinor: product.priceMinor,
      lineTotalMinor,
      weightGrams: product.weightGrams,
      ...(product.stock !== undefined ? { tracked: true as const } : {})
    }
  })
  // `finite` and `made_to_order` mean every line, as in SanSoul; only a mixed order says which ones.
  const stockMode = tracked === 0 ? 'made_to_order' : tracked === items.length ? 'finite' : 'mixed'
  if (stockMode !== 'mixed') for (const item of items) delete item.tracked
  return {
    orderId,
    catalogRelease: catalog.release,
    currency: catalog.currency,
    minorUnit: catalog.minorUnit,
    stockMode,
    subtotalMinor,
    totalMinor: subtotalMinor,
    items,
    createdAt
  }
}

// Lines that reserve units.
export function trackedItems (snapshot: Pick<PricedSnapshot, 'stockMode' | 'items'>): SnapshotItem[] {
  if (snapshot.stockMode === 'finite') return snapshot.items
  return snapshot.stockMode === 'mixed' ? snapshot.items.filter(item => item.tracked === true) : []
}

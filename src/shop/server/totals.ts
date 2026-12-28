import type { PublicQuote } from '../client/types.ts'
import type { Catalog, Destination, DestinationRule, PlaceRule, PostalScope, PricedSnapshot, ShippingRule, SnapshotItem, TaxRule, Totals, TotalsPolicy, WeightTier } from '../types.ts'
import { MAX_ITEMS, MAX_ORDER_MINOR, MAX_QUANTITY, MAX_WEIGHT_GRAMS, PRODUCT_ID, SKU, VERSION } from './limits.ts'
import { ShopError } from './http.ts'

type Amounts = Pick<PricedSnapshot, 'currency' | 'minorUnit' | 'subtotalMinor' | 'items'>

const COUNTRY = /^[A-Z]{2}$/
const PREFIX = /^[0-9]{1,5}$/
const ZONE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
const MAX_ZONES = 50
const SCALE = 10000n
const LIMIT = BigInt(MAX_ORDER_MINOR)

// Only countries with a known postal-code format can be sold to: the zone of a
// destination is derived from its postal code, never from a browser label.
// Formats are SQLite GLOB patterns made only of character classes, so the same
// text is a JS regular expression and a SQL predicate.
// Codes are compared normalized: no spaces or dashes, upper case, without a leading
// country prefix (LV-1050 → 1050).
const D = '[0-9]'
const N = '[1-9]'
const EIR = '[0-9AC-FHKNPRTV-Y]'
const digits = (first: string, rest: number) => first + D.repeat(rest)
const POSTAL_CODE_GLOBS: Record<string, string[]> = Object.freeze({
  AT: [digits(N, 3)],
  BE: [digits(N, 3)],
  BG: [digits(N, 3)],
  CY: [digits(N, 3)],
  CZ: [digits('[1-7]', 4)],
  DE: [digits(D, 4)],
  DK: [digits(N, 3)],
  EE: [digits(N, 4)],
  ES: ['0' + N + D.repeat(3), '[1-4]' + D.repeat(4), '5[0-2]' + D.repeat(3)],
  FI: [digits(D, 4)],
  FR: [digits(D, 4)],
  GR: [digits('[1-8]', 4)],
  HR: [digits('[1-5]', 4)],
  HU: [digits(N, 3)],
  // Eircode: routing key (letter + 2 digits, or D6W) and a 4-character identifier.
  IE: ['[AC-FHKNPRTV-Y]' + D + D + EIR.repeat(4), 'D6W' + EIR.repeat(4)],
  IT: [digits(D, 4)],
  LT: [digits(D, 4)],
  LU: [digits(N, 3)],
  LV: [digits('[1-5]', 3)],
  MT: ['[A-Z][A-Z][A-Z]' + D.repeat(4)],
  NL: [digits(N, 3) + '[A-Z][A-Z]'],
  PL: [digits(D, 4)],
  PT: [digits(N, 6)],
  RO: [digits(D, 5)],
  SE: [digits(N, 4)],
  SI: [digits(N, 3)],
  SK: [digits('[089]', 4)]
})

// As people and carriers write them, from the normalized code: groups of characters and what goes between them.
const POSTAL_GROUPS: Record<string, [first: number, separator: string]> = Object.freeze({ CZ: [3, ' '], GR: [3, ' '], IE: [3, ' '], MT: [3, ' '], NL: [4, ' '], PL: [2, '-'], PT: [4, '-'], SE: [3, ' '], SK: [3, ' '] })

export function writtenPostalCode (country: string, normalized: string): string {
  const group = Object.hasOwn(POSTAL_GROUPS, country) ? POSTAL_GROUPS[country] : null
  return group ? `${normalized.slice(0, group[0])}${group[1]}${normalized.slice(group[0])}` : normalized
}

export const POSTAL_CODE_FORMATS: Record<string, RegExp> = Object.freeze(Object.fromEntries(Object.entries(POSTAL_CODE_GLOBS)
  .map(([country, globs]) => [country, new RegExp(`^(?:${globs.join('|')})$`)])))

// Country prefixes some buyers type before the number (LV-1050, L-1234).
const POSTAL_PREFIXES: Record<string, string[]> = Object.freeze({ LT: ['LT'], LU: ['LU', 'L'], LV: ['LV'], SI: ['SI'], CY: ['CY'], HR: ['HR'], FI: ['FI'], SE: ['SE'], AT: ['AT', 'A'], DE: ['DE', 'D'], BE: ['BE', 'B'], DK: ['DK'], CZ: ['CZ'], SK: ['SK'], EE: ['EE'], GR: ['GR'], PL: ['PL'], BG: ['BG'], HU: ['HU'], RO: ['RO'], IT: ['IT', 'I'], FR: ['FR', 'F'], PT: ['PT'] })

// SQL predicate over an already-normalized postal code column; '0' for unknown countries.
// Used to evaluate stored delivery addresses atomically.
export function postalCodeSql (country: string, column: string): string {
  const globs = Object.hasOwn(POSTAL_CODE_GLOBS, country) ? POSTAL_CODE_GLOBS[country] : null
  return globs ? `(${globs.map(glob => globSql(glob, column)).join(' OR ')})` : '0'
}

// D1 refuses patterns over 50 bytes («pattern too complex»), and an Irish code takes 93: each piece is
// compared with its own characters. The last one has no length, so a longer code does not match.
const GLOB_MAX = 50
function globSql (glob: string, column: string): string {
  if (glob.length <= GLOB_MAX) return `${column} GLOB '${glob}'`
  const pieces: Array<{ start: number, size: number, glob: string }> = []
  glob.match(/\[[^\]]*\]|./g)!.forEach((token, index) => {
    const last = pieces.at(-1)
    if (last && last.glob.length + token.length <= GLOB_MAX) {
      last.glob += token
      last.size++
    } else pieces.push({ start: index + 1, size: 1, glob: token })
  })
  return `(${pieces.map(({ start, size, glob }, index) => `substr(${column}, ${start}${index < pieces.length - 1 ? `, ${size}` : ''}) GLOB '${glob}'`).join(' AND ')})`
}

function object (value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function exactKeys (value: unknown, required: string[], optional: string[] = []): value is Record<string, any> {
  return object(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key))
}

function amount (value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_ORDER_MINOR
}

function positiveInteger (value: unknown, max: number): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max
}

// `removeIncludedBps`: catalog prices already include that tax rate and
// this rule takes it out of the price before applying its own mode (e.g. a zone
// outside the VAT territory sells 22,90 € at 21 % as 18,93 € exempt). Only with
// `exempt` or `exclusive`.
function validTax (value: unknown): boolean {
  return exactKeys(value, ['mode', 'rateBps'], ['removeIncludedBps', 'note']) &&
    (!Object.hasOwn(value, 'note') || (value.mode === 'exempt' && validNote(value.note))) &&
    ['inclusive', 'exclusive', 'exempt'].includes(value.mode) &&
    Number.isSafeInteger(value.rateBps) && value.rateBps >= 0 && value.rateBps <= 10000 &&
    (value.mode !== 'exempt' || value.rateBps === 0) &&
    (!Object.hasOwn(value, 'removeIncludedBps') || (value.mode !== 'inclusive' &&
      Number.isSafeInteger(value.removeIncludedBps) && value.removeIncludedBps >= 1 && value.removeIncludedBps <= 10000))
}

const validNote = (value: unknown): boolean => typeof value === 'string' && value.length > 0 && value.length <= 300

function validPrefixes (value: unknown, min = 0): boolean {
  return Array.isArray(value) && value.length >= min && value.length <= 1000 &&
    value.every(prefix => typeof prefix === 'string' && PREFIX.test(prefix)) &&
    new Set(value).size === value.length
}

function validTaxBySku (value: unknown): boolean {
  if (!object(value)) return false
  const overrides = Object.entries(value)
  return overrides.length <= 10000 && overrides.every(([sku, tax]) => SKU.test(sku) && validTax(tax))
}

const PLACE_KEYS = ['taxBySku', 'businessNote', 'idDocument']
const validPlace = (value: Record<string, any>): boolean => validTax(value.tax) && validShipping(value.shipping) &&
  (!Object.hasOwn(value, 'taxBySku') || validTaxBySku(value.taxBySku)) &&
  (!Object.hasOwn(value, 'businessNote') || validNote(value.businessNote)) &&
  (!Object.hasOwn(value, 'idDocument') || value.idDocument === true)

// Postal zones inside one country, each with its own tax and shipping.
// Prefixes never overlap between zones and never fall inside an excluded prefix,
// so a postal code belongs to one zone at most.
function validZones (zones: unknown, excluded: string[]): boolean {
  if (!Array.isArray(zones) || zones.length < 1 || zones.length > MAX_ZONES) return false
  const names = new Set<string>()
  const seen: string[] = []
  for (const zone of zones) {
    if (!exactKeys(zone, ['name', 'postalPrefixes', 'tax', 'shipping'], PLACE_KEYS) || !validPlace(zone)) return false
    if (typeof zone.name !== 'string' || !ZONE_NAME.test(zone.name) || names.has(zone.name)) return false
    names.add(zone.name)
    if (!validPrefixes(zone.postalPrefixes, 1)) return false
    for (const prefix of zone.postalPrefixes) {
      if (seen.some(other => prefix.startsWith(other) || other.startsWith(prefix))) return false
      if (excluded.some(other => prefix.startsWith(other))) return false
      seen.push(prefix)
    }
  }
  return true
}

// Shipping is a flat amount (optionally capped by weight or units), the price of a carrier or
// weight tiers: the first tier whose limit holds the order's packed weight sets the
// amount; above the last one, or with a product without weight, the order goes to quote.
const MAX_WEIGHT_TIERS = 20
function validWeightTiers (tiers: unknown): boolean {
  if (!Array.isArray(tiers) || tiers.length < 1 || tiers.length > MAX_WEIGHT_TIERS) return false
  let previous = 0
  for (const tier of tiers) {
    if (!exactKeys(tier, ['maxWeightGrams', 'amountMinor']) || !positiveInteger(tier.maxWeightGrams, MAX_WEIGHT_GRAMS) || !amount(tier.amountMinor)) return false
    if (tier.maxWeightGrams <= previous) return false
    previous = tier.maxWeightGrams
  }
  return true
}

function validShipping (value: unknown): boolean {
  if (!exactKeys(value, ['tax'], ['amountMinor', 'weightTiers', 'carrier', 'maxWeightGrams', 'maxUnits']) || !validTax(value.tax)) return false
  if (['amountMinor', 'weightTiers', 'carrier'].filter(key => Object.hasOwn(value, key)).length !== 1) return false
  if (Object.hasOwn(value, 'amountMinor') && !amount(value.amountMinor)) return false
  if (Object.hasOwn(value, 'weightTiers') && (!validWeightTiers(value.weightTiers) || Object.hasOwn(value, 'maxWeightGrams'))) return false
  if (Object.hasOwn(value, 'carrier') && (!exactKeys(value.carrier, ['surchargeMinor'], ['fallbackTiers']) || !amount(value.carrier.surchargeMinor) ||
    (Object.hasOwn(value.carrier, 'fallbackTiers') && !validWeightTiers(value.carrier.fallbackTiers)))) return false
  return (!Object.hasOwn(value, 'maxWeightGrams') || positiveInteger(value.maxWeightGrams, MAX_WEIGHT_GRAMS)) &&
    (!Object.hasOwn(value, 'maxUnits') || positiveInteger(value.maxUnits, MAX_ITEMS * MAX_QUANTITY))
}

// Policies already checked: the catalog's own is looked at once per instance, not on each request.
const checked = new WeakSet<object>()

// The policy is merchant configuration compiled into the catalog release. It does
// not authorize checkout by itself and never infers merchant tax rules.
export function assertTotalsPolicy (value: unknown): asserts value is TotalsPolicy {
  const invalid = (): never => { throw new ShopError('invalid_totals_policy', 503) }
  if (object(value) && checked.has(value)) return
  const policy = value as Record<string, any>
  if (!exactKeys(policy, ['schemaVersion', 'version', 'currency', 'minorUnit', 'destinations'])) invalid()
  if (policy.schemaVersion !== 2 || typeof policy.version !== 'string' || !VERSION.test(policy.version)) invalid()
  if (typeof policy.currency !== 'string' || !/^[a-z]{3}$/.test(policy.currency)) invalid()
  if (!Number.isInteger(policy.minorUnit) || policy.minorUnit < 0 || policy.minorUnit > 3) invalid()
  if (!object(policy.destinations)) invalid()
  const destinations = Object.entries<any>(policy.destinations)
  if (destinations.length < 1 || destinations.length > 250) invalid()
  for (const [country, rule] of destinations) {
    if (!COUNTRY.test(country) || !Object.hasOwn(POSTAL_CODE_FORMATS, country)) invalid()
    if (!exactKeys(rule, ['tax', 'shipping', 'excludedPostalPrefixes'], [...PLACE_KEYS, 'zones']) || !validPlace(rule)) invalid()
    if (!validPrefixes(rule.excludedPostalPrefixes)) invalid()
    if (Object.hasOwn(rule, 'zones') && !validZones(rule.zones, rule.excludedPostalPrefixes)) invalid()
  }
  checked.add(policy)
}

export function normalizePostalCode (country: string, value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 16) return null
  let postalCode = value.replace(/[\s-]/g, '').toUpperCase()
  const format = Object.hasOwn(POSTAL_CODE_FORMATS, country) ? POSTAL_CODE_FORMATS[country] : null
  if (!format) return null
  if (!format.test(postalCode)) {
    const prefix = (POSTAL_PREFIXES[country] || []).find(candidate => postalCode.startsWith(candidate) && format.test(postalCode.slice(candidate.length)))
    if (prefix) postalCode = postalCode.slice(prefix.length)
  }
  return format.test(postalCode) ? postalCode : null
}

// Same rule for the quoted destination and for the address the payment provider
// later collects. `destination` is { country, excludedPostalPrefixes,
// includedPostalPrefixes? } as stored in the order snapshot. False for another
// country, malformed codes, excluded prefixes (e.g. Canarias, Ceuta, Melilla when
// they go to quote) or, in a postal zone, a code outside the zone.
export function isEligibleDestination (destination: PostalScope, country: string, postalCode: unknown): boolean {
  if (!object(destination) || destination.country !== country || !Array.isArray(destination.excludedPostalPrefixes)) return false
  if (Object.hasOwn(destination, 'includedPostalPrefixes') && !Array.isArray(destination.includedPostalPrefixes)) return false
  const normalized = normalizePostalCode(country, postalCode)
  if (normalized === null || destination.excludedPostalPrefixes.some(prefix => normalized.startsWith(prefix))) return false
  return !destination.includedPostalPrefixes || destination.includedPostalPrefixes.some(prefix => normalized.startsWith(prefix))
}

// The rule for a normalized postal code: its zone or the country rule. Outside every
// zone the stored destination excludes all zone prefixes; inside a zone it includes
// only that zone's prefixes. The address the provider collects must therefore fall
// where the quote was priced, or the webhook holds the order for review.
export function resolveDestinationRule (rule: DestinationRule, country: string, postalCode: string): { rule: PlaceRule, destination: PostalScope } {
  const marks = (place: PlaceRule): Partial<PostalScope> => ({ ...(place.shipping.carrier ? { exactPostalCode: true as const } : {}), ...(place.idDocument ? { idDocument: true as const } : {}) })
  const zones = Array.isArray(rule.zones) ? rule.zones : []
  const zone = zones.find(candidate => candidate.postalPrefixes.some(prefix => postalCode.startsWith(prefix)))
  if (zone) {
    return {
      rule: zone,
      destination: { country, zone: zone.name, excludedPostalPrefixes: [...rule.excludedPostalPrefixes], includedPostalPrefixes: [...zone.postalPrefixes], ...marks(zone) }
    }
  }
  const excludedPostalPrefixes = [...rule.excludedPostalPrefixes, ...zones.flatMap(candidate => candidate.postalPrefixes)]
  return { rule, destination: { country, excludedPostalPrefixes, ...marks(rule) } }
}

export function normalizeDestination (value: unknown): { country: string, postalCode: string } {
  if (!exactKeys(value, ['country', 'postalCode'])) throw new ShopError('invalid_destination')
  const country = typeof value.country === 'string' ? value.country.trim().toUpperCase() : ''
  if (!COUNTRY.test(country)) throw new ShopError('invalid_destination')
  const postalCode = normalizePostalCode(country, value.postalCode)
  if (postalCode === null) throw new ShopError(Object.hasOwn(POSTAL_CODE_FORMATS, country) ? 'invalid_postal_code' : 'destination_not_supported')
  return { country, postalCode }
}

function validateSnapshot (snapshot: Amounts): void {
  const invalid = (): never => { throw new ShopError('invalid_totals_snapshot', 503) }
  if (!object(snapshot) || typeof snapshot.currency !== 'string' || !/^[a-z]{3}$/.test(snapshot.currency)) invalid()
  if (!Number.isInteger(snapshot.minorUnit) || snapshot.minorUnit < 0 || snapshot.minorUnit > 3) invalid()
  if (!amount(snapshot.subtotalMinor) || !Array.isArray(snapshot.items) || snapshot.items.length < 1 || snapshot.items.length > MAX_ITEMS) invalid()
  const ids = new Set()
  const skus = new Set()
  let sum = 0n
  for (const item of snapshot.items) {
    if (!object(item) || typeof item.productId !== 'string' || !PRODUCT_ID.test(item.productId) || typeof item.sku !== 'string' || !SKU.test(item.sku)) invalid()
    const canonicalId = item.productId.toLowerCase()
    if (ids.has(canonicalId) || skus.has(item.sku)) invalid()
    ids.add(canonicalId)
    skus.add(item.sku)
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY || !amount(item.unitAmountMinor) || !amount(item.lineTotalMinor)) invalid()
    if (item.weightGrams !== null && item.weightGrams !== undefined && !positiveInteger(item.weightGrams, MAX_WEIGHT_GRAMS)) invalid()
    const extended = BigInt(item.unitAmountMinor) * BigInt(item.quantity)
    if (extended !== BigInt(item.lineTotalMinor)) invalid()
    sum += extended
    if (sum > LIMIT) invalid()
  }
  if (sum !== BigInt(snapshot.subtotalMinor)) invalid()
}

function roundHalfUp (numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator
}

// Price without the tax it already includes, rounded per unit so the provider
// still charges unit price × quantity exactly.
function withoutIncludedTax (value: number, tax: TaxRule): number {
  if (tax.removeIncludedBps === undefined) return value
  const base = BigInt(value)
  const rate = BigInt(tax.removeIncludedBps)
  return Number(base - roundHalfUp(base * rate, SCALE + rate))
}

function splitAmount (value: number, tax: TaxRule) {
  const base = BigInt(value)
  const rate = BigInt(tax.rateBps)
  if (tax.mode === 'exempt') return { net: base, tax: 0n, total: base, added: 0n }
  if (tax.mode === 'inclusive') {
    const includedTax = roundHalfUp(base * rate, SCALE + rate)
    return { net: base - includedTax, tax: includedTax, total: base, added: 0n }
  }
  const addedTax = roundHalfUp(base * rate, SCALE)
  return { net: base, tax: addedTax, total: base + addedTax, added: addedTax }
}

// Packed weight of the order in grams, or null when a product has no weight.
export function orderWeightGrams (items: SnapshotItem[]): number | null {
  let grams = 0
  for (const item of items) {
    if (item.weightGrams === null || !Number.isSafeInteger(item.weightGrams)) return null
    grams += item.weightGrams * item.quantity
  }
  return grams
}

const quoteRequired = () => new ShopError('shipping_quote_required', 409)

function tierAmount (tiers: WeightTier[] | undefined, grams: number): number {
  const tier = tiers?.find(candidate => grams <= candidate.maxWeightGrams)
  if (!tier) throw quoteRequired()
  return tier.amountMinor
}

// The carrier's answer: its price without tax, that it does not go there, or that it could not be asked.
export type CarrierPrice = { netMinor: number } | 'none' | 'failed'

// In the terms of the price list: with the tax its amounts already carry.
function carrierAmount (price: CarrierPrice | undefined, grams: number, { carrier, tax }: ShippingRule): number {
  const { surchargeMinor, fallbackTiers } = carrier!
  if (price === 'none') throw quoteRequired()
  if (typeof price !== 'object') return tierAmount(fallbackTiers, grams)
  const included = BigInt(tax.mode === 'inclusive' ? tax.rateBps : tax.removeIncludedBps ?? 0)
  return Number(roundHalfUp(BigInt(price.netMinor) * (SCALE + included), SCALE)) + surchargeMinor
}

// The shipping amount for this order (catalog terms, before taking out included tax).
// Flat shipping applies only while the order stays inside its declared limits and
// weight tiers only up to the last tier; unknown weights never count as light.
// Anything else goes to a manual quote.
export function shippingAmountFor (snapshot: Pick<Amounts, 'items'>, shipping: ShippingRule, price?: CarrierPrice): number {
  if (shipping.maxUnits !== undefined) {
    const units = snapshot.items.reduce((total, item) => total + item.quantity, 0)
    if (units > shipping.maxUnits) throw quoteRequired()
  }
  if (shipping.weightTiers || shipping.carrier || shipping.maxWeightGrams !== undefined) {
    const grams = orderWeightGrams(snapshot.items)
    if (grams === null || (shipping.maxWeightGrams !== undefined && grams > shipping.maxWeightGrams)) throw quoteRequired()
    if (shipping.weightTiers) return tierAmount(shipping.weightTiers, grams)
    if (shipping.carrier) return carrierAmount(price, grams, shipping)
  }
  return shipping.amountMinor!
}

// The same sale without tax: what the price already carried is taken out, at the rate of each product.
function withoutTax (tax: TaxRule, note: string): TaxRule {
  const included = tax.mode === 'inclusive' ? tax.rateBps : tax.removeIncludedBps
  return { mode: 'exempt', rateBps: 0, ...(included ? { removeIncludedBps: included } : {}), note }
}

// What was asked outside to calculate this order: the carrier's price, and whether VIES confirmed the buyer.
export interface External { price?: CarrierPrice, business?: boolean }

/**
 * Calculate totals for authoritative snapshot lines and a server-validated
 * destination. Tax is rounded half-up per extended line and once for shipping.
 * `addedTaxMinor` is the tax charged on top of exclusive prices: the provider
 * receives line prices + shipping base + addedTaxMinor, which equals totalMinor.
 * This is not a jurisdictional tax engine and does not authorize payment.
 */
export function calculateOrderTotals (snapshot: Amounts, policy: TotalsPolicy, destination: unknown, { price, business = false }: External = {}): Totals {
  assertTotalsPolicy(policy)
  validateSnapshot(snapshot)
  if (snapshot.currency !== policy.currency || snapshot.minorUnit !== policy.minorUnit) throw new ShopError('totals_currency_mismatch', 503)
  const { country, postalCode } = normalizeDestination(destination)
  if (!Object.hasOwn(policy.destinations, country)) throw new ShopError('destination_not_supported')
  const { rule, destination: zone } = resolveDestinationRule(policy.destinations[country], country, postalCode)
  if (!isEligibleDestination(zone, country, postalCode)) throw new ShopError('destination_quote_required', 409)
  const shippingAmount = shippingAmountFor(snapshot, rule.shipping, price)
  if (business && !rule.businessNote) throw new ShopError('invalid_totals_policy', 503)
  // The shipping follows the sale.
  const taxed = (tax: TaxRule) => business ? withoutTax(tax, rule.businessNote!) : tax
  const shippingTax = taxed(rule.shipping.tax)
  const notes = new Set<string>()
  let merchandiseNet = 0n
  let merchandiseTax = 0n
  let addedTax = 0n
  let charged = 0n
  const prices: Array<{ unitAmountMinor: number, lineTotalMinor: number }> = []
  const lines = snapshot.items.map(item => {
    const tax = taxed(rule.taxBySku && Object.hasOwn(rule.taxBySku, item.sku) ? rule.taxBySku[item.sku] : rule.tax)
    if (tax.note) notes.add(tax.note)
    const unitAmountMinor = withoutIncludedTax(item.unitAmountMinor, tax)
    const lineTotalMinor = unitAmountMinor * item.quantity
    prices.push({ unitAmountMinor, lineTotalMinor })
    charged += BigInt(lineTotalMinor)
    const split = splitAmount(lineTotalMinor, tax)
    merchandiseNet += split.net
    merchandiseTax += split.tax
    addedTax += split.added
    if (merchandiseNet + merchandiseTax > LIMIT) throw new ShopError('order_total_too_large')
    return {
      productId: item.productId,
      sku: item.sku,
      quantity: item.quantity,
      taxMode: tax.mode,
      taxRateBps: tax.rateBps,
      netMinor: Number(split.net),
      taxMinor: Number(split.tax),
      totalMinor: Number(split.total)
    }
  })
  const shippingBase = withoutIncludedTax(shippingAmount, shippingTax)
  const shipping = splitAmount(shippingBase, shippingTax)
  if (shippingTax.note && shippingBase) notes.add(shippingTax.note)
  addedTax += shipping.added
  const total = merchandiseNet + merchandiseTax + shipping.total
  if (total > LIMIT) throw new ShopError('order_total_too_large')
  if (charged + BigInt(shippingBase) + addedTax !== total) throw new ShopError('invalid_totals_snapshot', 503)
  const removed = BigInt(snapshot.subtotalMinor) - charged + BigInt(shippingAmount - shippingBase)
  return {
    schemaVersion: 2,
    policyVersion: policy.version,
    destination: zone,
    currency: snapshot.currency,
    minorUnit: snapshot.minorUnit,
    subtotalMinor: Number(charged),
    // Included tax taken out of catalog prices (applyChargedPrices rewrites the items).
    ...(removed > 0n
      ? { catalogSubtotalMinor: snapshot.subtotalMinor, catalogShippingMinor: shippingAmount, removedTaxMinor: Number(removed) }
      : {}),
    merchandiseNetMinor: Number(merchandiseNet),
    merchandiseTaxMinor: Number(merchandiseTax),
    merchandiseTotalMinor: Number(merchandiseNet + merchandiseTax),
    shippingBaseMinor: shippingBase,
    shippingNetMinor: Number(shipping.net),
    shippingTaxMinor: Number(shipping.tax),
    shippingTax: { mode: shippingTax.mode, rateBps: shippingTax.rateBps },
    shippingTotalMinor: Number(shipping.total),
    taxMinor: Number(merchandiseTax + shipping.tax),
    addedTaxMinor: Number(addedTax),
    netMinor: Number(merchandiseNet + shipping.net),
    totalMinor: Number(total),
    ...(business ? { business: true as const } : {}),
    ...(notes.size ? { exemptNote: [...notes].join(' ') } : {}),
    lines: removed > 0n ? lines.map((line, index) => ({ ...line, ...prices[index] })) : lines
  }
}

// The order charges what the totals priced: when a rule took the included tax out,
// items carry the charged unit price (provider lines, invoice and notices read it)
// and keep the catalog one in `catalogUnitAmountMinor`. Other orders are unchanged.
export function applyChargedPrices (snapshot: PricedSnapshot, totals: Totals): PricedSnapshot {
  if (totals.removedTaxMinor === undefined) return snapshot
  const items = snapshot.items.map((item, index) => {
    const line = totals.lines[index]
    if (!line || line.productId !== item.productId || line.unitAmountMinor === undefined || line.lineTotalMinor === undefined) throw new ShopError('invalid_totals_snapshot', 503)
    return { ...item, catalogUnitAmountMinor: item.unitAmountMinor, unitAmountMinor: line.unitAmountMinor, lineTotalMinor: line.lineTotalMinor }
  })
  return { ...snapshot, items, subtotalMinor: totals.subtotalMinor, totalMinor: totals.subtotalMinor }
}

// Public, PII-free view for the browser: the destination postal code is not echoed.
// Name of the zone of an address, or nothing in the general rate of its country.
export function zoneOf (catalog: Pick<Catalog, 'checkout'>, { country, postalCode }: Destination): string {
  return placeOf(catalog, { country, postalCode }).destination.zone ?? ''
}

// Rule of an address already normalized.
export function placeOf (catalog: Pick<Catalog, 'checkout'>, { country, postalCode }: Destination) {
  const { destinations } = catalog.checkout.totalsPolicy
  if (!Object.hasOwn(destinations, country)) throw new ShopError('destination_not_supported')
  return resolveDestinationRule(destinations[country], country, postalCode)
}

export function publicQuote (totals: Totals): PublicQuote {
  return {
    policy_version: totals.policyVersion,
    country: totals.destination.country,
    // Only its name: the browser keeps it to know that the purchase is another one.
    ...(totals.destination.zone ? { zone: totals.destination.zone } : {}),
    currency: totals.currency,
    // The cart lists catalog prices, so with included tax taken out it shows the
    // catalog subtotal and shipping and the deduction apart:
    // subtotal − removed + shipping + added tax = total.
    subtotal_minor: totals.removedTaxMinor === undefined ? totals.subtotalMinor : totals.catalogSubtotalMinor!,
    shipping_minor: totals.removedTaxMinor === undefined ? totals.shippingTotalMinor : totals.shippingTotalMinor + totals.catalogShippingMinor! - totals.shippingBaseMinor,
    tax_minor: totals.taxMinor,
    added_tax_minor: totals.addedTaxMinor,
    ...(totals.removedTaxMinor === undefined ? {} : { removed_tax_minor: totals.removedTaxMinor }),
    ...(totals.business ? { business: true } : {}),
    total_minor: totals.totalMinor
  }
}

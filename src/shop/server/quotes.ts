import { validAddress } from '../../server/forms/mime.ts'
import type { Catalog, OrderSnapshot, PostalScope, QuotesConfig, Seller, ShopEnv, TaxRule, Totals } from '../types.ts'
import { validTaxId } from './fiscal-buyer.ts'
import { ShopError } from './http.ts'
import { PRODUCT_ID as UUID } from './limits.ts'
import { supportedLocale } from './messages.ts'
import { regionName } from './regions.ts'
import { POSTAL_CODE_FORMATS, normalizePostalCode, resolveDestinationRule } from './totals.ts'

// Quotes: what the shop writes in the panel, what it adds up to and the order it becomes when it is paid. Nothing here
// touches the database. `data_json` keeps SanSoul's shape, so a shop that comes from there reads its own.

// Far below 2^53 / 10^4: the tax arithmetic is exact.
const MAX_AMOUNT = 100_000_000
const MAX_LINES = 50
const MAX_QUANTITY = 999
// Stripe charges nothing smaller in euros, dollars or pounds.
const MIN_CARD_MINOR = 50
export const DAY = 24 * 60 * 60

export interface QuoteCustomer {
  name: string
  email: string
  phone: string
  businessName: string
  taxId: string
  line1: string
  line2: string
  locality: string
  region: string
  postalCode: string
  country: string
  // As the browser of the shop says it in the language of the quote: the Worker has no list of countries.
  countryName?: string
}

interface Amounts { totalMinor: number, netMinor: number, taxMinor: number }
export interface QuoteLine extends Amounts { productId: string | null, sku: string | null, code?: string, description: string, quantity: number, unitMinor: number }
export type QuoteTax = Pick<TaxRule, 'mode' | 'rateBps' | 'note'>

export interface QuoteData {
  version: 1
  language: 'es' | 'en'
  currency: string
  minorUnit: number
  customer: QuoteCustomer
  lines: QuoteLine[]
  // `value`: minor units, or hundredths of a percent.
  discount: Amounts & { type: 'amount' | 'percent', value: number } | null
  shipping: Amounts | null
  tax: QuoteTax
  subtotalMinor: number
  netMinor: number
  taxMinor: number
  totalMinor: number
  delivery: string
  note: string
  validityDays: number
  invoiceRequested: boolean
  submissionId: string | null
}

export interface QuoteRow {
  id: string
  submission_id: string | null
  year: number
  number: number
  version: number
  status: 'draft' | 'sent' | 'paid' | 'cancelled'
  data_json: string
  currency: string
  total_minor: number
  token_hash: string | null
  order_id: string | null
  payment_method: 'card' | 'transfer' | null
  sent_at: number | null
  valid_until: number | null
  paid_at: number | null
  created_at: number
  updated_at: number
  order_payment_status?: string | null
}

export type QuotesCatalog = Catalog & { quotes: QuotesConfig, seller: Seller }
export function requireQuotes (catalog: Catalog): QuotesCatalog {
  if (!catalog.quotes || !catalog.seller) throw new ShopError('quotes_disabled', 404)
  return catalog as QuotesCatalog
}

export const quoteReference = ({ year, number }: Pick<QuoteRow, 'year' | 'number'>) => `P-${year}-${String(number).padStart(4, '0')}`

const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value)
const invalid = (code: string, field: string): never => { throw new ShopError(code, 400, [field]) }

function onlyKeys (value: unknown, allowed: string[], field: string): Record<string, any> {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) return invalid('invalid_quote', field)
  return value
}

// Everything may be empty in a draft; what a quote needs to leave the shop is asked later (`missingFields`).
function clean (value: unknown, max: number, field: string, multiline = false): string {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : invalid('invalid_quote', field)
  if (text.length > max || (multiline ? /[^\P{Cc}\n]/u : /\p{Cc}/u).test(text)) invalid('invalid_quote', field)
  return text
}

const amount = (value: unknown, field: string): number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_AMOUNT ? value as number : invalid('invalid_quote_amount', field)

// --- Taxes: the ones the shop already has in its rates. None is invented here ---

const sameTax = (a: QuoteTax, b: QuoteTax) => a.mode === b.mode && a.rateBps === b.rateBps
const places = (catalog: Catalog) => Object.entries(catalog.checkout.totalsPolicy.destinations).flatMap(([country, rule]) => [
  { country, prefixes: null, rule },
  ...(rule.zones ?? []).map(zone => ({ country, prefixes: zone.postalPrefixes, rule: zone }))
])

export function quoteTaxes (catalog: Catalog): QuoteTax[] {
  const all = places(catalog).flatMap(({ rule }) => [rule.tax, ...Object.values(rule.taxBySku ?? {})]).filter(({ mode }) => mode !== 'exempt').map(({ mode, rateBps }) => ({ mode, rateBps }))
  return [...all.filter((tax, index) => all.findIndex(other => sameTax(other, tax)) === index), { mode: 'exempt', rateBps: 0 }]
}

// What the panel proposes for each place. Whoever sells decides.
export const taxPlaces = (catalog: Catalog) => places(catalog).map(({ country, prefixes, rule: { tax } }) => ({ country, prefixes, tax: { mode: tax.mode, rate_bps: tax.rateBps, ...(tax.note ? { note: tax.note } : {}) } }))

function readTax (value: unknown, catalog: QuotesCatalog): QuoteTax {
  if (value === undefined) return quoteTaxes(catalog)[0]
  const { mode, rate_bps: rateBps, note } = onlyKeys(value, ['mode', 'rate_bps', 'note'], 'tax')
  const tax = quoteTaxes(catalog).find(known => sameTax(known, { mode, rateBps })) ?? invalid('invalid_quote', 'tax')
  if (tax.mode !== 'exempt') return tax
  // The reason is one of the accountant's, never free text.
  if (note ? !catalog.quotes.exemptNotes.includes(note) : catalog.quotes.exemptNotes.length) invalid('quote_tax_note', 'tax')
  return { ...tax, ...(note ? { note } : {}) }
}

// --- What the panel saves ---

const CUSTOMER_KEYS = ['name', 'email', 'phone', 'business_name', 'tax_id', 'line1', 'line2', 'locality', 'region', 'postal_code', 'country', 'country_name']

function readCustomer (value: unknown, catalog: Catalog): QuoteCustomer {
  const c = onlyKeys(value ?? {}, CUSTOMER_KEYS, 'customer')
  const text = (key: string, max: number) => clean(c[key], max, `customer.${key}`)
  const country = text('country', 2).toUpperCase() || Object.keys(catalog.checkout.totalsPolicy.destinations)[0]
  if (!/^[A-Z]{2}$/.test(country)) invalid('invalid_quote', 'customer.country')
  const postalCode = text('postal_code', 16)
  const countryName = text('country_name', 60)
  return {
    name: text('name', 120),
    email: text('email', 254).toLowerCase(),
    phone: text('phone', 32),
    businessName: text('business_name', 120),
    taxId: text('tax_id', 40).replace(/[\s.-]/g, '').toUpperCase(),
    line1: text('line1', 120),
    line2: text('line2', 120),
    locality: text('locality', 100),
    region: text('region', 100),
    postalCode: normalizePostalCode(country, postalCode) ?? postalCode.toUpperCase(),
    country,
    ...(countryName ? { countryName } : {})
  }
}

function readLines (value: unknown, catalog: Catalog) {
  if (!Array.isArray(value) || value.length > MAX_LINES) return invalid('invalid_quote', 'lines')
  return value.map((entry, index) => {
    const at = (key: string) => `lines.${index}.${key}`
    const line = onlyKeys(entry, ['product_id', 'description', 'quantity', 'unit_minor'], at('description'))
    if (line.product_id !== undefined && line.product_id !== null && (typeof line.product_id !== 'string' || !UUID.test(line.product_id))) invalid('invalid_quote', at('description'))
    // One no longer in the catalog stays as a line written by hand.
    const product = catalog.products.find(({ id }) => id === line.product_id?.toLowerCase())
    const quantity = line.quantity ?? 0
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) invalid('invalid_quote', at('quantity'))
    return {
      productId: product?.id ?? null,
      sku: product?.sku ?? null,
      ...(product?.code ? { code: product.code } : {}),
      description: clean(line.description, 200, at('description')),
      quantity: quantity as number,
      unitMinor: amount(line.unit_minor ?? 0, at('unit_minor'))
    }
  })
}

const roundHalfUp = (numerator: number, denominator: number) => Math.floor((2 * numerator + denominator) / (2 * denominator))

// The same rounding as the cart (totals.ts).
function split (totalMinor: number, { mode, rateBps }: QuoteTax): Amounts {
  if (mode === 'exempt') return { totalMinor, netMinor: totalMinor, taxMinor: 0 }
  const taxMinor = roundHalfUp(totalMinor * rateBps, mode === 'inclusive' ? 10000 + rateBps : 10000)
  return { totalMinor, netMinor: mode === 'inclusive' ? totalMinor - taxMinor : totalMinor, taxMinor }
}

const SUBMISSION_ID = /^[\w-]{16,64}$/

export function readQuote (value: unknown, catalog: QuotesCatalog): QuoteData {
  const body = onlyKeys(value, ['submission_id', 'language', 'customer', 'lines', 'shipping_minor', 'discount', 'tax', 'delivery', 'note', 'validity_days', 'invoice_requested'], 'lines')
  const submissionId = body.submission_id ?? null
  if (submissionId !== null && (typeof submissionId !== 'string' || !SUBMISSION_ID.test(submissionId))) invalid('invalid_quote', 'submission_id')
  const language = body.language ?? catalog.quotes.language
  if (!['es', 'en'].includes(language)) invalid('invalid_quote', 'language')
  const validityDays = body.validity_days ?? catalog.quotes.validityDays
  if (!Number.isSafeInteger(validityDays) || validityDays < 1 || validityDays > 90) invalid('invalid_quote', 'validity_days')
  if (body.invoice_requested !== undefined && typeof body.invoice_requested !== 'boolean') invalid('invalid_quote', 'invoice_requested')

  const tax = readTax(body.tax, catalog)
  const lines = readLines(body.lines ?? [], catalog).map(line => ({ ...line, ...split(amount(line.unitMinor * line.quantity, 'lines'), tax) }))
  const subtotalMinor = amount(lines.reduce((sum, line) => sum + line.totalMinor, 0), 'lines')
  let discount: QuoteData['discount'] = null
  if (body.discount) {
    const { type, value: size } = onlyKeys(body.discount, ['type', 'value'], 'discount')
    if (!['amount', 'percent'].includes(type) || !Number.isSafeInteger(size) || size < 0 || size > (type === 'percent' ? 10000 : subtotalMinor)) invalid('invalid_quote', 'discount')
    const taken = type === 'percent' ? roundHalfUp(subtotalMinor * size, 10000) : size
    // The tax of the lines was rounded one by one: a discount of nearly everything takes neither more tax nor more base than they have.
    const linesTax = lines.reduce((sum, line) => sum + line.taxMinor, 0)
    const inclusive = tax.mode === 'inclusive'
    const taxMinor = Math.min(linesTax, Math.max(split(taken, tax).taxMinor, inclusive ? taken - (subtotalMinor - linesTax) : taken === subtotalMinor ? linesTax : 0))
    if (taken) discount = { type, value: size, totalMinor: taken, netMinor: inclusive ? taken - taxMinor : taken, taxMinor }
  }
  const shippingMinor = amount(body.shipping_minor ?? 0, 'shipping_minor')
  const shipping = shippingMinor ? split(shippingMinor, tax) : null
  const sum = (key: 'netMinor' | 'taxMinor') => lines.reduce((total, line) => total + line[key], 0) - (discount?.[key] ?? 0) + (shipping?.[key] ?? 0)
  const [netMinor, taxMinor] = [sum('netMinor'), sum('taxMinor')]
  return {
    version: 1,
    language,
    currency: catalog.currency,
    minorUnit: catalog.minorUnit,
    customer: readCustomer(body.customer, catalog),
    lines,
    discount,
    shipping,
    tax,
    subtotalMinor,
    netMinor,
    taxMinor,
    totalMinor: amount(netMinor + taxMinor, 'lines'),
    delivery: clean(body.delivery, 200, 'delivery'),
    note: clean(body.note, 1000, 'note', true),
    validityDays,
    invoiceRequested: body.invoice_requested === true,
    submissionId
  }
}

// What is missing to draw it, to send it, or to turn it into a sale paid by transfer.
export function missingFields ({ customer: c, lines, totalMinor }: QuoteData, purpose: 'pdf' | 'send' | 'transfer', catalog: Catalog): string[] {
  const fields: string[] = []
  const need = (ok: unknown, field: string) => { if (!ok && !fields.includes(field)) fields.push(field) }
  need(c.name, 'customer.name')
  need(lines.length, 'lines')
  lines.forEach((line, index) => {
    need(line.description, `lines.${index}.description`)
    need(line.quantity, `lines.${index}.quantity`)
  })
  if (purpose === 'pdf') return fields
  need(totalMinor, 'lines')
  need(validAddress(c.email), 'customer.email')
  // Its price or its tax depends on the postal code, and Stripe will ask for the address.
  const rule = catalog.checkout.totalsPolicy.destinations[c.country]
  const known = Object.hasOwn(POSTAL_CODE_FORMATS, c.country)
  const wrong = known && c.postalCode && !POSTAL_CODE_FORMATS[c.country].test(c.postalCode)
  need(!wrong && (c.postalCode || !(rule?.zones?.length || rule?.excludedPostalPrefixes.length)), 'customer.postal_code')
  // A card pays with the address given to Stripe. An invoice in the name of a company, and a transfer, need it here.
  if (purpose === 'transfer' || c.taxId) {
    need(c.line1, 'customer.line1')
    need(c.locality, 'customer.locality')
    need(c.postalCode || !known, 'customer.postal_code')
  }
  // Outside the Union each country writes its numbers its own way.
  if (c.taxId && known) need(validTaxId(c.taxId), 'customer.tax_id')
  return fields
}

export function requireComplete (data: QuoteData, purpose: 'pdf' | 'send' | 'transfer', catalog: Catalog): void {
  const fields = missingFields(data, purpose, catalog)
  if (fields.length) throw new ShopError('quote_incomplete', 409, fields)
}

// --- The order it becomes ---

// Where the address given when paying has to be. Without a postal code, anywhere in the country.
function destinationOf (catalog: Catalog, { country, postalCode }: QuoteCustomer): PostalScope {
  const rule = catalog.checkout.totalsPolicy.destinations[country]
  if (!Object.hasOwn(POSTAL_CODE_FORMATS, country)) return { country, excludedPostalPrefixes: [], anyPostalCode: true }
  if (!rule || !postalCode) return { country, excludedPostalPrefixes: [] }
  const { rule: place, destination } = resolveDestinationRule(rule, country, postalCode)
  // Places without a rate are what quotes are for: this one is of those, and only for them.
  const own = rule.excludedPostalPrefixes.filter(prefix => postalCode.startsWith(prefix))
  return {
    country,
    ...(own.length ? { excludedPostalPrefixes: [], includedPostalPrefixes: own } : { ...(destination.zone ? { zone: destination.zone } : {}), excludedPostalPrefixes: destination.excludedPostalPrefixes, ...(destination.includedPostalPrefixes ? { includedPostalPrefixes: destination.includedPostalPrefixes } : {}) }),
    ...(place.idDocument && !own.length ? { idDocument: true as const } : {})
  }
}

export function quoteTotals (data: QuoteData, catalog: Catalog): Totals {
  const { tax: { mode, rateBps, note }, lines, discount, shipping } = data
  const net = lines.reduce((sum, line) => sum + line.netMinor, 0)
  const tax = lines.reduce((sum, line) => sum + line.taxMinor, 0)
  return {
    schemaVersion: 2,
    policyVersion: 'quote',
    destination: destinationOf(catalog, data.customer),
    currency: data.currency,
    minorUnit: data.minorUnit,
    subtotalMinor: data.subtotalMinor,
    merchandiseNetMinor: net,
    merchandiseTaxMinor: tax,
    merchandiseTotalMinor: net + tax,
    ...(discount ? { discountMinor: discount.totalMinor, discountNetMinor: discount.netMinor, discountTaxMinor: discount.taxMinor, discountTax: { mode, rateBps } } : {}),
    shippingBaseMinor: shipping?.totalMinor ?? 0,
    shippingNetMinor: shipping?.netMinor ?? 0,
    shippingTaxMinor: shipping?.taxMinor ?? 0,
    shippingTax: { mode, rateBps },
    shippingTotalMinor: shipping ? shipping.netMinor + shipping.taxMinor : 0,
    taxMinor: data.taxMinor,
    addedTaxMinor: mode === 'exclusive' ? data.taxMinor : 0,
    netMinor: data.netMinor,
    totalMinor: data.totalMinor,
    ...(note ? { exemptNote: note } : {}),
    lines: lines.map(line => ({ productId: line.productId, sku: line.sku, quantity: line.quantity, taxMode: mode, taxRateBps: rateBps, netMinor: line.netMinor, taxMinor: line.taxMinor, totalMinor: line.netMinor + line.taxMinor }))
  }
}

export interface Sale { orderId: string, key: string, now: number, method: 'card' | 'transfer', paymentText?: string, termsAccepted: boolean, sessionExpiresAt: number }

export function quoteSnapshot (row: QuoteRow, data: QuoteData, catalog: Catalog, env: ShopEnv, { orderId, key, now, method, paymentText, termsAccepted, sessionExpiresAt }: Sale): OrderSnapshot {
  const totals = quoteTotals(data, catalog)
  const locale = supportedLocale(data.language)
  return {
    orderId,
    idempotencyKey: key,
    catalogRelease: catalog.release,
    currency: data.currency,
    minorUnit: data.minorUnit,
    ...(locale ? { locale } : {}),
    stockMode: 'quote',
    subtotalMinor: data.subtotalMinor,
    totalMinor: data.totalMinor,
    items: data.lines.map(line => ({
      productId: line.productId,
      sku: line.sku,
      ...(line.code ? { code: line.code } : {}),
      name: line.description,
      quantity: line.quantity,
      unitAmountMinor: line.unitMinor,
      lineTotalMinor: line.totalMinor,
      weightGrams: catalog.products.find(product => product.id === line.productId)?.weightGrams ?? null
    })),
    createdAt: now,
    quote: { id: row.id, reference: quoteReference(row), version: row.version, ...(data.customer.countryName ? { countryName: data.customer.countryName } : {}) },
    paymentMethod: method,
    ...(paymentText ? { paymentText } : {}),
    ...(termsAccepted ? { terms: { version: catalog.checkout.legalVersion, acceptedAt: now } } : {}),
    ...(catalog.invoices ? { invoicing: 'own' as const } : {}),
    ...(data.invoiceRequested ? { invoiceRequested: true as const } : {}),
    ...(env.COMMERCE_ENV !== 'live' ? { test: true as const } : {}),
    sessionExpiresAt,
    totals
  }
}

// As it is printed, without the name.
export const customerAddress = (c: QuoteCustomer): string[] => [c.line1, c.line2, [c.postalCode, c.locality].filter(Boolean).join(' '), regionName(c.country, c.region), c.countryName ?? c.country].filter((line): line is string => Boolean(line))

// The lines of a quote have no product, or repeat it: they are named by their place.
export const lineKey = ({ quote }: Pick<OrderSnapshot, 'quote'>, line: { productId: string | null }, index: number): string => quote ? `line-${index + 1}` : line.productId!

export const cardAccepted = (data: Pick<QuoteData, 'totalMinor'>) => data.totalMinor >= MIN_CARD_MINOR

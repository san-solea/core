import type { Env as SiteEnv } from '../server/types.ts'

// Rules after compiling `src/shop.ts`: integers only (minor units, grams, basis points).
export interface TaxRule {
  mode: 'inclusive' | 'exclusive' | 'exempt'
  rateBps: number
  // Tax already included in catalog prices that this rule takes out before applying its own mode.
  removeIncludedBps?: number
}

export interface ShippingRule {
  tax: TaxRule
  amountMinor?: number
  weightTiers?: Array<{ maxWeightGrams: number, amountMinor: number }>
  maxWeightGrams?: number
  maxUnits?: number
}

export interface PostalZone {
  name: string
  postalPrefixes: string[]
  tax: TaxRule
  shipping: ShippingRule
  taxBySku?: Record<string, TaxRule>
}

export interface DestinationRule {
  tax: TaxRule
  shipping: ShippingRule
  excludedPostalPrefixes: string[]
  taxBySku?: Record<string, TaxRule>
  zones?: PostalZone[]
}

export interface TotalsPolicy {
  schemaVersion: 2
  version: string
  currency: string
  minorUnit: number
  destinations: Record<string, DestinationRule>
}

export type CheckoutField = 'recipient_phone' | 'delivery_notes'

export interface CatalogProduct {
  id: string
  sku: string
  code?: string
  active: boolean
  // Sold only through a quote: it has no price and never reaches the payment.
  quote: boolean
  priceMinor: number | null
  weightGrams: number | null
  dimensionsCm?: number[]
  // Initial units; without it the product is made to order.
  stock?: number
  names: Record<string, string>
}

export type StockMode = 'made_to_order' | 'finite' | 'mixed'

export interface Catalog {
  schemaVersion: 2
  // SHA-256 of everything below: a reference kept in each order, never a reason to stop a purchase.
  release: string
  origin: string
  currency: string
  minorUnit: number
  stockMode: StockMode
  defaultLocale: string
  returnPath: string
  checkout: {
    legalVersion: string
    termsRequired: boolean
    sessionSeconds: number
    deliveryRetentionDays: number
    taxIdCollection: boolean
    phoneRequired: boolean
    fields: CheckoutField[]
    totalsPolicy: TotalsPolicy
  }
  products: CatalogProduct[]
}

export interface CartItem { id: string, quantity: number }

export interface Destination { country: string, postalCode: string }

export interface PostalScope {
  country: string
  zone?: string
  excludedPostalPrefixes: string[]
  includedPostalPrefixes?: string[]
  anyPostalCode?: boolean
}

export interface SnapshotItem {
  productId: string
  sku: string
  code?: string
  name: string
  quantity: number
  unitAmountMinor: number
  lineTotalMinor: number
  weightGrams: number | null
  catalogUnitAmountMinor?: number
  // Only in `mixed` orders: this line reserves units.
  tracked?: true
}

export interface TotalsLine {
  productId: string
  sku: string
  quantity: number
  taxMode: TaxRule['mode']
  taxRateBps: number
  netMinor: number
  taxMinor: number
  totalMinor: number
  unitAmountMinor?: number
  lineTotalMinor?: number
}

export interface Totals {
  schemaVersion: 2
  policyVersion: string
  destination: PostalScope
  currency: string
  minorUnit: number
  subtotalMinor: number
  catalogSubtotalMinor?: number
  catalogShippingMinor?: number
  removedTaxMinor?: number
  merchandiseNetMinor: number
  merchandiseTaxMinor: number
  merchandiseTotalMinor: number
  shippingBaseMinor: number
  shippingNetMinor: number
  shippingTaxMinor: number
  shippingTax: { mode: TaxRule['mode'], rateBps: number }
  shippingTotalMinor: number
  taxMinor: number
  addedTaxMinor: number
  netMinor: number
  totalMinor: number
  lines: TotalsLine[]
}

// What was bought, at what price. It is stored once and a trigger forbids changing it (docs/tienda.md).
export interface PricedSnapshot {
  orderId: string
  catalogRelease: string
  currency: string
  minorUnit: number
  stockMode: StockMode
  subtotalMinor: number
  totalMinor: number
  items: SnapshotItem[]
  createdAt: number
}

export interface OrderSnapshot extends PricedSnapshot {
  idempotencyKey: string
  locale?: string
  terms?: { version: string, acceptedAt: number }
  sessionExpiresAt: number
  totals: Totals
}

export interface PublicQuote {
  policy_version: string
  country: string
  currency: string
  subtotal_minor: number
  shipping_minor: number
  tax_minor: number
  added_tax_minor: number
  removed_tax_minor?: number
  total_minor: number
}

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'partially_refunded' | 'refunded'

export interface OrderRow {
  id: string
  session_id: string | null
  payment_intent_id: string | null
  idempotency_key: string
  currency: string
  amount_total_minor: number
  snapshot_json: string
  payment_status: PaymentStatus
  fulfillment_status: string
  refund_amount_minor: number
  expires_at: number
}

export interface DeliveryDetails {
  buyerName: string | null
  buyerEmail: string | null
  buyerPhone: string | null
  recipientName: string | null
  line1: string | null
  line2: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  countryCode: string | null
  businessName: string | null
  taxId: string | null
  taxIdType: string | null
  recipientPhone: string | null
  deliveryNotes: string | null
}

export interface PaymentTarget {
  state: 'paid' | 'pending' | 'failed' | 'expired' | 'refund'
  sessionId?: string | null
  paymentIntentId?: string | null
  deliveryDetails?: DeliveryDetails | null
  refundAmount?: number
  amount?: number
  currency?: string
}

export interface CheckoutSession {
  id: string
  url: string | null
  createdAt: number
  expiresAt: number
  paymentStatus: 'paid' | 'unpaid' | 'no_payment_required'
  sessionStatus: 'open' | 'complete' | 'expired'
  paymentIntentId: string | null
  clientReferenceId: string | null
  commerceOrderId: string | null
  amountTotal: number
  currency: string
  livemode: boolean | null
}

// Bindings and variables of the shop. The names are SanSoul's, so a shop moves without renaming its secrets.
export interface ShopEnv extends SiteEnv {
  COMMERCE_DB?: D1Database
  COMMERCE_ENV?: string
  COMMERCE_PROVIDER?: string
  COMMERCE_CHECKOUT_APPROVED?: string
  COMMERCE_RATE_LIMIT_SALT?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
}

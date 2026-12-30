import type { Env as SiteEnv } from '../server/types.ts'

// Rules after compiling `src/shop.ts`: integers only (minor units, grams, basis points).
export interface TaxRule {
  mode: 'inclusive' | 'exclusive' | 'exempt'
  rateBps: number
  // Tax already included in catalog prices that this rule takes out before applying its own mode.
  removeIncludedBps?: number
  // Why nothing is charged, as the invoice says it. Only in `exempt`, and written by the shop's accountant.
  note?: string
}

export interface WeightTier { maxWeightGrams: number, amountMinor: number }

// Price asked to a carrier for each order (carriers.ts).
export interface CarrierShipping {
  surchargeMinor: number
  // What is charged when the carrier does not answer. Without it, or above its last tier, a quote.
  fallbackTiers?: WeightTier[]
}


export interface ShippingRule {
  tax: TaxRule
  amountMinor?: number
  weightTiers?: WeightTier[]
  carrier?: CarrierShipping
  maxWeightGrams?: number
  maxUnits?: number
}

// What a place asks for besides its price.
export interface PlaceRule {
  tax: TaxRule
  shipping: ShippingRule
  taxBySku?: Record<string, TaxRule>
  // Sold without tax to whoever gives a VAT number of another member state that VIES says is valid; the text is the
  // reason printed on the invoice.
  businessNote?: string
  // The courier needs an identity document of the buyer: it is mandatory on Stripe's page.
  idDocument?: true
}

export interface PostalZone extends PlaceRule {
  name: string
  postalPrefixes: string[]
}

export interface DestinationRule extends PlaceRule {
  excludedPostalPrefixes: string[]
  zones?: PostalZone[]
}

// Who carries the parcels whose price is asked for.
export interface CarrierConfig {
  provider: 'packlink'
  // Company of the service, exactly as the carrier names it.
  company: string
  // The parcel is taken to an office of theirs; `false`, they pick it up.
  dropOff: boolean
  from: Destination
  // Length, width and height for more than one unit, or for a product without its own.
  boxCm: number[]
}

export interface TotalsPolicy {
  schemaVersion: 2
  version: string
  currency: string
  minorUnit: number
  destinations: Record<string, DestinationRule>
}

export type CheckoutField = 'recipient_phone' | 'delivery_notes'

export type NoticeKind = 'paid' | 'shipped' | 'refunded'

// A text of the project's own, already escaped: plain and HTML versions by language (`*`: any).
export interface NoticeText { text: string, html: string }

export interface NoticesConfig {
  // What the shop's own notice says: `full` carries the buyer's contact and address to the mailbox.
  merchant: 'full' | 'summary' | 'none'
  language: string
  buyer: Record<NoticeKind, boolean>
  senderName?: string
  texts?: Partial<Record<NoticeKind, { subject?: Record<string, string>, intro?: Record<string, NoticeText>, outro?: Record<string, NoticeText> }>>
}

export interface Seller { name: string, taxId: string, address: string[], email?: string, phone?: string }

// Vectors made by the build; the Worker only places them.
export interface InvoiceBranding {
  logo?: { width: number, height: number, ops: string }
  qr?: { text: string, size: number, ops: string }
}

// A folder of Drive by its name, which the shop creates, or by its ID.
export type DriveFolder = { name: string } | { id: string }
export type InvoiceSeries = Record<'simplified' | 'simplifiedCredit' | 'full' | 'fullCredit', string>

// Only in the shops whose invoices are issued by the engine (`issuer: 'own'`).
export interface InvoicesConfig extends InvoiceBranding {
  language: string
  timezone: string
  series: InvoiceSeries
  // The number starts again each year, and the year is part of the series.
  yearly: boolean
  digits: number
  start: number
  itemLabel: string
  shippingLabel?: string
  // Absent, the engine's own text; null, none.
  paymentText?: string | null
  exemptNote?: string
  footer?: string
  // Names of the countries it sells to, in the language of the invoices.
  countries: Record<string, string>
  // Which ones the buyer receives by mail: all, the ones asked for in the cart or with a tax ID, only the ones with
  // a tax ID, or none.
  buyer: 'always' | 'requested' | 'full' | 'never'
  drive?: DriveFolder
  advisor?: DriveFolder
}

// Quotes the shop prepares by hand in the panel and the buyer pays with a link or a transfer.
export interface QuotesConfig extends InvoiceBranding {
  language: string
  timezone: string
  validityDays: number
  transfer?: { iban: string, holder: string, paymentText?: string }
  shippingLabel?: string
  note?: string
  // Reasons for charging no tax the panel offers, written by the shop's accountant.
  exemptNotes: string[]
  // Page of the terms of sale, accepted before paying.
  termsPath?: string
}

// One reminder of an unfinished purchase, to whoever asked for it in the cart.
export interface RecoveryConfig { consentVersion: string, delaySeconds: number }

// Buyers who accepted to receive promotions.
export interface ContactsConfig { consentVersion: string, brevoListId?: number }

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
    // The cart asks companies for their tax ID and tax address.
    taxId: boolean
    phoneRequired: boolean
    fields: CheckoutField[]
    totalsPolicy: TotalsPolicy
  }
  notices: NoticesConfig
  // The panel lets mark the orders whose documents were sent by hand.
  documents: boolean
  // Where the shop is established, for the sales to the other member states.
  country?: string
  carrier?: CarrierConfig
  // Yearly sales to consumers of other member states from which the shop's taxes change.
  euSalesLimitMinor?: number
  // The cart lets a public body say that it needs the invoice through FACe.
  faceInvoices?: true
  seller?: Seller
  invoices?: InvoicesConfig
  quotes?: QuotesConfig
  recovery?: RecoveryConfig
  contacts?: ContactsConfig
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
  // The price is of one postal code (order_rates), not of a whole zone.
  exactPostalCode?: true
  idDocument?: true
}

export interface SnapshotItem {
  // Null only in the lines a quote adds by hand.
  productId: string | null
  sku: string | null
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
  productId: string | null
  sku: string | null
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
  // Only in quotes: taken from the products, with the same tax.
  discountMinor?: number
  discountNetMinor?: number
  discountTaxMinor?: number
  discountTax?: { mode: TaxRule['mode'], rateBps: number }
  shippingBaseMinor: number
  shippingNetMinor: number
  shippingTaxMinor: number
  shippingTax: { mode: TaxRule['mode'], rateBps: number }
  shippingTotalMinor: number
  taxMinor: number
  addedTaxMinor: number
  netMinor: number
  totalMinor: number
  // Sold without tax to a company of another member state.
  business?: true
  exemptNote?: string
  lines: TotalsLine[]
}

// What was bought, at what price. It is stored once and a trigger forbids changing it (docs/tienda.md).
export interface PricedSnapshot {
  orderId: string
  catalogRelease: string
  currency: string
  minorUnit: number
  // `quote`: it comes from a quote, which reserves no units.
  stockMode: StockMode | 'quote'
  subtotalMinor: number
  totalMinor: number
  items: SnapshotItem[]
  createdAt: number
}

export interface OrderSnapshot extends PricedSnapshot {
  idempotencyKey: string
  locale?: string
  terms?: { version: string, acceptedAt: number }
  // Sold while the engine issues the invoices. One sold before never gets an invoice by itself: it may have
  // one from another program.
  invoicing?: 'own'
  // The buyer asked for the invoice in the cart, in a shop that only sends the ones asked for.
  invoiceRequested?: true
  faceInvoice?: true
  // Answers this price was calculated with (`external_quotes`), copied to the order when it is stored.
  rateId?: string
  vatId?: string
  // Proof of the postal code the shipping was asked for, without telling it.
  postalKey?: string
  // Paid from a quote. `countryName`: of a country the shop has no rate for, for its invoice.
  quote?: { id: string, reference: string, version: number, countryName?: string }
  paymentMethod?: 'card' | 'transfer'
  paymentText?: string
  // The buyer asked to be reminded if they did not finish. Their address is apart, and is erased.
  recovery?: { version: string, acceptedAt: number, delaySeconds: number }
  // Accepted to receive promotions.
  audience?: { consent: boolean, version: string }
  // Bought in a test shop: it stays so if the same database is later used by the real one.
  test?: true
  sessionExpiresAt: number
  totals: Totals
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
  created_at: number
  updated_at: number
  expires_at: number
  // Stripe confirmed that nobody can pay in its page any more.
  session_closed_at: number | null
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
  idDocument: string | null
}

export interface PaymentTarget {
  state: 'paid' | 'pending' | 'failed' | 'expired' | 'refund'
  sessionId?: string | null
  // The page is closed although the order did not expire: its bank payment failed.
  // By default, when it expired. `false`: given up, without Stripe confirming that nobody paid.
  sessionClosed?: boolean
  // Page this one was copied from: the recovery links of Stripe that SanSoul sent, which this engine does not use.
  recoveredFrom?: string | null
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
  // Where the shop receives its notices, separated by commas.
  COMMERCE_NOTIFY_TO?: string
  // For automations: it only reconciles and sends what is pending.
  COMMERCE_ADMIN_TOKEN?: string
  // API key of the shop's Packlink PRO account. Without it, prices are only asked in the test shop.
  PACKLINK_API_KEY?: string
  // Contacts of Brevo, and the secret of the address it calls when somebody unsubscribes.
  BREVO_API_KEY?: string
  BREVO_WEBHOOK_SECRET?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
}

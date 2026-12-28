// `sansolea/shop`: what `src/shop.ts` and the product collection import. No Node modules and nothing of
// the Worker here.
import type { CheckoutField, TaxRule } from './types.ts'

export type { PublicQuote, Storefront, StorefrontProduct } from './client/types.ts'
export type { CheckoutField } from './types.ts'

// Percentages and euros as they are written in a price list; the build turns them into whole numbers.
export interface TaxDefinition {
  // `inclusive`: prices already carry it. `exclusive`: it is added. `exempt`: no tax.
  mode: TaxRule['mode']
  ratePercent?: number
  // Tax that the price list includes and is taken out here (a zone sold without VAT).
  removeIncludedPercent?: number
  // Only in `exempt`: why, as the invoice must say it. The accountant of the shop writes it.
  note?: string
}

export interface WeightTierDefinition { upToKg: number, amount: number }

export interface ShippingDefinition {
  tax: TaxDefinition
  // One of the three. One amount for any order; tiers by weight, and above the last one a quote; or the price of the
  // shop's `carrier` for each order.
  amount?: number
  tiers?: WeightTierDefinition[]
  carrier?: {
    // Added to its price, with the same tax as the rest of the amounts.
    surcharge?: number
    // What is charged when it does not answer: an amount or tiers. Without it, a quote.
    fallback?: number | WeightTierDefinition[]
  }
  maxKg?: number
  maxUnits?: number
}

export interface ZoneDefinition {
  name: string
  postalPrefixes: string[]
  tax: TaxDefinition
  shipping: ShippingDefinition
  // Rate of each class a product may name in its `tax` field.
  taxClasses?: Record<string, TaxDefinition>
  // No tax for whoever gives a VAT number of another member state that VIES confirms. `exemptNote`: the reason, as the
  // invoice must say it. It needs `taxId`, `country` and `seller`.
  business?: { exemptNote: string }
  // Stripe's page asks for the DNI, NIE or NIF, which customs need.
  idDocument?: boolean
}

export interface DestinationDefinition extends Omit<ZoneDefinition, 'name' | 'postalPrefixes'> {
  // Postal prefixes that are not sold directly: they go to a quote.
  excludedPostalPrefixes?: string[]
  zones?: ZoneDefinition[]
}

// One text for every language, or one per language. Paragraphs apart with an empty line; `**bold**` and
// `[label](https://…)`. It may name {site}, {name}, {order} and {total}.
export type NoticeTextDefinition = string | Record<string, string>

export interface NoticesDefinition {
  // The notice of each order to COMMERCE_NOTIFY_TO. `full` (by default) has the buyer's name, contact and
  // address, except in refunds; with `summary` they stay in the panel; `none`, no notice.
  merchant?: 'full' | 'summary' | 'none'
  language?: 'es' | 'en'
  // Mails to the buyer: all of them unless `false`, or one by one.
  buyer?: boolean | { paid?: boolean, shipped?: boolean, refunded?: boolean }
  // Name of the sender. The address of the site by default.
  senderName?: string
  texts?: { [kind in 'paid' | 'shipped' | 'refunded']?: { subject?: NoticeTextDefinition, intro?: NoticeTextDefinition, outro?: NoticeTextDefinition } }
}

// Who sells, as it is printed on the documents.
export interface SellerDefinition {
  name: string
  taxId: string
  // From one to four lines.
  address: string[]
  email?: string
  phone?: string
}

// By its name, and the shop creates it in the Drive of the account of /admin/mail/; or by its ID, if that
// account already lets the shop in.
export type DriveFolderDefinition = string | { id: string }

export interface InvoicesDefinition {
  // `own`: the engine issues them. `none` (by default): the shop has another program and exports the orders.
  issuer?: 'own' | 'none'
  // Beginning of the number of each kind. All of them different; the accountant of the shop decides them.
  // `full`: with the tax ID of the buyer. `…Credit`: the ones that correct them after a refund.
  series?: { simplified: string, simplifiedCredit: string, full: string, fullCredit: string }
  // With the year in the series, from 1 each January. On unless `false`.
  yearly?: boolean
  digits?: number
  // First number of each series, for a shop that already had some issued.
  start?: number
  language?: 'es' | 'en'
  timezone?: string
  // Text of each line: {name}, {sku} and {code}.
  itemLabel?: string
  shippingLabel?: string
  // `false` to print none.
  paymentText?: string | false
  // Printed when something in it is exempt. The accountant writes it.
  exemptNote?: string
  footer?: string
  // Path of an SVG of the project, and `true` for a QR of the shop's address, or an https one.
  logo?: string
  qr?: boolean | string
  // Which ones the buyer receives by mail: `always`, `requested` (whoever ticks the box of the cart or gives a tax
  // ID), `full` (only with a tax ID) or `never`.
  buyer?: 'always' | 'requested' | 'full' | 'never'
  // Copies in Drive: the shop's folder and another one, for whoever keeps the books.
  drive?: DriveFolderDefinition
  advisor?: DriveFolderDefinition
}

export interface QuotesDefinition {
  // Days the price holds, between 1 and 90. 15 by default.
  validityDays?: number
  // Bank transfer, besides the card. `paymentText`: how the invoice says it.
  transfer?: { iban: string, holder?: string, paymentText?: string }
  // Page of the terms of sale (`/condiciones/`): the buyer accepts them before paying. Mandatory unless `terms: false`.
  termsPath?: string
  // Printed on every quote.
  note?: string
  // Reasons for charging no tax the panel offers. The accountant writes them. The ones of the destinations are already in.
  exemptNotes?: string[]
  // By default, the ones of `invoices`.
  language?: 'es' | 'en'
  timezone?: string
  shippingLabel?: string
  logo?: string
  qr?: boolean | string
}

export interface RecoveryDefinition {
  // Version of the text next to the box, kept as proof with each order.
  consentVersion: string
  // Minutes between the end of the payment page and the mail, up to a week. 60 by default.
  delayMinutes?: number
}

export interface ContactsDefinition {
  // Version of the text next to the box, kept as proof with each contact.
  consentVersion: string
  // List of Brevo they are copied to. It needs the secrets BREVO_API_KEY and BREVO_WEBHOOK_SECRET.
  brevoListId?: number
}

export interface CarrierDefinition {
  provider: 'packlink'
  // Company whose services are offered, as the carrier writes it: 'Correos'.
  company: string
  // `true` (by default), the shop takes the parcel to an office of theirs; `false`, they pick it up.
  dropOff?: boolean
  // Where the parcels leave from.
  from: { country: string, postalCode: string }
  // Length, width and height of the box for several units, or for a product without `dimensionsCm`.
  boxCm: [number, number, number]
}

export interface ShopDefinition {
  currency: string
  // Changes with every change of rates or taxes: whoever is buying sees the new total before paying.
  version: string
  // Version of the terms of sale. It is stored with each order as proof of what was accepted.
  legalVersion: string
  // The buyer must accept the terms (a box in the cart). On unless `false`.
  terms?: boolean
  destinations: Record<string, DestinationDefinition>
  // Where the shop is established ('ES').
  country?: string
  carrier?: CarrierDefinition
  // Yearly sales to consumers of other member states, without tax, from which the accountant has to change something.
  // The panel shows how much of it is used and warns at 80 %. It needs `country`.
  euSalesLimit?: number
  // The cart lets a public body say that it needs the invoice through FACe. It is sent by hand.
  faceInvoices?: boolean
  // Life of the payment page, between 30 and 1440. Meanwhile the units are reserved.
  sessionMinutes?: number
  // Days that the address and contact are kept once the order is finished.
  deliveryRetentionDays?: number
  // The cart asks companies for their tax ID, name and tax address.
  taxId?: boolean
  // On Stripe's page: mandatory phone, and optional fields for the courier.
  phone?: boolean
  fields?: CheckoutField[]
  // Page the buyer comes back to, with `?commerce=success` or `?commerce=cancel`.
  returnPath?: string
  notices?: NoticesDefinition
  // A mark in the panel for the orders whose invoice or papers are sent by hand.
  documents?: boolean
  seller?: SellerDefinition
  invoices?: InvoicesDefinition
  // Quotes from the panel, also for whoever asks for one in the cart. They need `seller`, not `invoices`.
  quotes?: QuotesDefinition
  // One mail to whoever leaves a purchase unfinished, if they asked for it in the cart.
  recovery?: RecoveryDefinition
  // The buyers who accept promotions, and their copy in Brevo.
  contacts?: ContactsDefinition
  // Folder of the product files.
  products?: string
}

export function defineShop (shop: ShopDefinition): ShopDefinition {
  return shop
}

// Fields of a product file, for the project's collection: `z.object({ ...productFields(z), image: … })`.
// The build checks them again and says which file and which field is wrong.
export function productFields<Z extends { string: any, number: any, boolean: any, record: any, union: any, array: any }> (z: Z) {
  return {
    id: z.string(),
    sku: z.string(),
    code: z.string().optional(),
    name: z.union([z.string(), z.record(z.string(), z.string())]),
    price: z.number().optional(),
    weightGrams: z.number().optional(),
    dimensionsCm: z.array(z.number()).optional(),
    active: z.boolean().default(true),
    quoteOnly: z.boolean().default(false),
    stock: z.number().optional(),
    tax: z.string().optional()
  }
}

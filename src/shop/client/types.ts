// Shared with the server. They live here because the client travels as source: it must not depend on the rest.
// What a page may know of a product. Weight and units stay on the server.
export interface StorefrontProduct {
  id: string
  sku: string
  names: Record<string, string>
  priceMinor: number | null
  quote: boolean
}

export interface Storefront {
  currency: string
  minorUnit: number
  defaultLocale: string
  countries: string[]
  termsRequired: boolean
  // The shop only sends the invoice to whoever asks for it: the cart shows its box.
  invoiceOnRequest: boolean
  // It asks companies for their tax ID, name and tax address.
  taxId: boolean
  // Countries where a company with a valid VAT number of another member state pays no tax.
  businessCountries: string[]
  // A public body can say that it needs the invoice through FACe.
  faceInvoices: boolean
  // The shop prepares quotes: the cart can send its content in a form.
  quotes: boolean
  // It reminds of an unfinished purchase whoever leaves their address, and keeps the ones that accept promotions.
  recovery: boolean
  promotions: boolean
  legalVersion: string
  products: StorefrontProduct[]
}

// Answer of /api/commerce/quote, in minor units.
export interface PublicQuote {
  policy_version: string
  country: string
  zone?: string
  currency: string
  subtotal_minor: number
  shipping_minor: number
  tax_minor: number
  added_tax_minor: number
  removed_tax_minor?: number
  // Sold without tax to a company of another member state.
  business?: true
  // What VIES said of the tax ID, when the price depends on it.
  tax_id?: 'valid' | 'invalid' | 'unavailable'
  total_minor: number
}

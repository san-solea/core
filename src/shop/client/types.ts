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
  total_minor: number
}

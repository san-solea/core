// Builders for the schema.org types the sites use. They return plain objects:
// `<Seo jsonLd={...}>` serializes them and the build audit (schema-audit.ts) checks
// them against Google's documentation. A required field in these types is one
// Google needs; an optional one is left out when the business has not given it
// (never fill in a rating, a stock status or a delivery time to silence a warning).

export type JsonLd = Record<string, unknown>

type Fields = Record<string, unknown>

// Drops undefined values so optional fields never reach the markup.
function clean<T extends Fields> (fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T
}

const CONTEXT = { '@context': 'https://schema.org' }
const term = (name: string): string => `https://schema.org/${name}`
const terms = <T extends string>(value: T | T[]): string | string[] => Array.isArray(value) ? value.map(term) : term(value)

function nested (node: JsonLd): JsonLd {
  const { '@context': _context, ...rest } = node
  return rest
}

// Points to a node defined on the same page. Google does not follow it to other pages.
export const ref = (id: string): JsonLd => ({ '@id': id })

// Several linked nodes in one block.
export function graph (...nodes: JsonLd[]): JsonLd {
  return { ...CONTEXT, '@graph': nodes.map(nested) }
}

export interface AddressInput { street?: string, locality?: string, region?: string, postalCode?: string, country?: string }

function postalAddress (address: AddressInput): JsonLd {
  return clean({
    '@type': 'PostalAddress',
    streetAddress: address.street,
    addressLocality: address.locality,
    addressRegion: address.region,
    postalCode: address.postalCode,
    addressCountry: address.country
  })
}

export type Day = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday'
// `opens`/`closes` as `HH:MM`; `from`/`through` (YYYY-MM-DD) for seasonal hours.
export interface HoursInput { days: Day[], opens: string, closes: string, from?: string, through?: string }

export interface OrganizationInput {
  // `@id`, to link to it with `ref()` from other nodes of the page (`https://example.com/#org`).
  id?: string
  // schema.org subtype: `Organization`, `OnlineStore`, `LocalBusiness`, `Dentist`, `Restaurant`, ...
  // The most specific one that is true. Local businesses need `address`.
  type?: string | string[]
  name: string
  alternateName?: string | string[]
  legalName?: string
  taxID?: string
  vatID?: string
  url: string
  logo?: string
  description?: string
  telephone?: string
  // No `email`: the markup would publish it in clear (use `<Email>` on the page).
  // No ratings either: Google shows no stars for a business's reviews on its own site.
  // Profiles: Instagram, LinkedIn, Google Business Profile...
  sameAs?: string[]
  // A map of a LocalBusiness, or a place associated with another kind of organization.
  hasMap?: string
  location?: { hasMap: string }
  address?: AddressInput
  hours?: HoursInput[]
  /** @deprecated Google reads `hours` (openingHoursSpecification). */
  openingHours?: string[]
  geo?: { latitude: number, longitude: number }
  priceRange?: string
  image?: string | string[]
  areaServed?: string | string[]
  // Shop-wide policies: once, on the page that explains them, instead of on every offer.
  returns?: ReturnPolicyInput
  shipping?: ShippingInput[]
}

export function organization (input: OrganizationInput): JsonLd {
  // Dropped even if an untyped caller passes it.
  const { id, type = 'Organization', address, geo, hours, returns, shipping, location, email: _email, ...rest } = input as OrganizationInput & { email?: unknown }
  return clean({
    ...CONTEXT,
    '@id': id,
    '@type': type,
    ...rest,
    address: address && postalAddress(address),
    location: location && { '@type': 'Place', ...location },
    geo: geo && { '@type': 'GeoCoordinates', latitude: geo.latitude, longitude: geo.longitude },
    openingHoursSpecification: hours?.map(item => clean({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: item.days.map(term),
      opens: item.opens,
      closes: item.closes,
      validFrom: item.from,
      validThrough: item.through
    })),
    hasMerchantReturnPolicy: returns && returnPolicy(returns),
    hasShippingService: shipping && byHandling(shipping).map(group => clean({
      '@type': 'ShippingService',
      handlingTime: group[0]!.handlingDays && { '@type': 'ServicePeriod', duration: days(group[0]!.handlingDays) },
      shippingConditions: group.map(item => clean({
        '@type': 'ShippingConditions',
        shippingDestination: region(item),
        shippingRate: money(item.price, item.currency),
        orderValue: item.minOrder === undefined && item.maxOrder === undefined
          ? undefined
          : clean({ '@type': 'MonetaryAmount', minValue: item.minOrder, maxValue: item.maxOrder, currency: item.currency }),
        transitTime: item.transitDays && { '@type': 'ServicePeriod', duration: days(item.transitDays) }
      }))
    }))
  })
}

export function webSite (input: { id?: string, name: string, url: string, lang?: string }): JsonLd {
  return clean({ ...CONTEXT, '@id': input.id, '@type': 'WebSite', name: input.name, url: input.url, inLanguage: input.lang })
}

// At least two levels; the last one is the page itself.
export function breadcrumbs (items: Array<{ name: string, url: string }>): JsonLd {
  return {
    ...CONTEXT,
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({ '@type': 'ListItem', position: index + 1, name: item.name, item: item.url }))
  }
}

export interface AuthorInput {
  // The name alone: no job title, no «por».
  name: string
  type?: 'Person' | 'Organization'
  // Page about the author (or a profile).
  url?: string
}

const author = (value: string | AuthorInput): JsonLd => typeof value === 'string'
  ? { '@type': 'Person', name: value }
  : clean({ '@type': value.type ?? 'Person', name: value.name, url: value.url })

export interface ArticleInput {
  type?: 'Article' | 'BlogPosting' | 'NewsArticle'
  headline: string
  url: string
  image?: string | string[]
  // ISO 8601 with time zone (`Date.toISOString()`).
  datePublished?: string
  dateModified?: string
  // A person's name, or who signs it (`{ type: 'Organization', name, url }`).
  author?: string | AuthorInput | AuthorInput[]
  publisher?: string
  description?: string
  lang?: string
}

export function article (input: ArticleInput): JsonLd {
  const { type = 'Article', author: by, publisher, lang, url, ...rest } = input
  return clean({
    ...CONTEXT,
    '@type': type,
    ...rest,
    mainEntityOfPage: url,
    inLanguage: lang,
    author: Array.isArray(by) ? by.map(author) : by && author(by),
    publisher: publisher && { '@type': 'Organization', name: publisher }
  })
}

// Valid markup, but Google no longer shows FAQ results (since 7 May 2026).
export function faq (items: Array<{ question: string, answer: string }>): JsonLd {
  return {
    ...CONTEXT,
    '@type': 'FAQPage',
    mainEntity: items.map(item => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer }
    }))
  }
}

export interface ServiceInput {
  id?: string
  name: string
  url: string
  description?: string
  image?: string | string[]
  serviceType?: string | string[]
  areaServed?: string | string[]
  // Name of the business or `ref()` to its node on this page.
  provider?: string | JsonLd
}

// No Google result of its own, and it cannot carry ratings. For what is sold
// without a public price (a `Product` without `offers` is an error).
export function service (input: ServiceInput): JsonLd {
  const { id, provider, ...rest } = input
  return clean({ ...CONTEXT, '@id': id, '@type': 'Service', ...rest, provider: typeof provider === 'string' ? { '@type': 'Organization', name: provider } : provider })
}

// ---- Shop -----------------------------------------------------------------

export type Availability = 'BackOrder' | 'Discontinued' | 'InStock' | 'InStoreOnly' | 'LimitedAvailability' | 'OnlineOnly' | 'OutOfStock' | 'PreOrder' | 'PreSale' | 'SoldOut'

const money = (value: number, currency: string): JsonLd => ({ '@type': 'MonetaryAmount', value, currency })
// [min, max] in days.
const days = ([min, max]: [number, number]): JsonLd => ({ '@type': 'QuantitativeValue', minValue: min, maxValue: max, unitCode: 'DAY' })

export interface ShippingInput {
  // 0 is free shipping.
  price: number
  currency: string
  // ISO 3166-1 alpha-2 (`ES`).
  country: string | string[]
  handlingDays?: [number, number]
  transitDays?: [number, number]
  // Only for shop-wide shipping (`organization`): order value this rate applies to.
  minOrder?: number
  maxOrder?: number
}

function region (input: ShippingInput): JsonLd | JsonLd[] {
  const one = (country: string): JsonLd => ({ '@type': 'DefinedRegion', addressCountry: country })
  return Array.isArray(input.country) ? input.country.map(one) : one(input.country)
}

// The handling time belongs to the service, not to each destination: one service per time.
function byHandling (shipping: ShippingInput[]): ShippingInput[][] {
  const groups = new Map<string, ShippingInput[]>()
  for (const item of shipping) groups.set(String(item.handlingDays), [...(groups.get(String(item.handlingDays)) ?? []), item])
  return [...groups.values()]
}

// Shipping of one offer: Google needs both times here.
export type OfferShippingInput = Omit<ShippingInput, 'minOrder' | 'maxOrder'> & { handlingDays: [number, number], transitDays: [number, number] }

export function shippingDetails (input: OfferShippingInput): JsonLd {
  return {
    '@type': 'OfferShippingDetails',
    shippingRate: money(input.price, input.currency),
    shippingDestination: region(input),
    deliveryTime: { '@type': 'ShippingDeliveryTime', handlingTime: days(input.handlingDays), transitTime: days(input.transitDays) }
  }
}

export type ReturnPolicyInput = {
  // Countries the policy applies to, ISO 3166-1 alpha-2.
  country: string | string[]
  // Country the goods go back to.
  returnCountry?: string
} & (
  | { accepted: false }
  | {
    // Days to return, or `'unlimited'`.
    accepted: number | 'unlimited'
    method?: 'ReturnByMail' | 'ReturnInStore' | 'ReturnAtKiosk' | Array<'ReturnByMail' | 'ReturnInStore' | 'ReturnAtKiosk'>
    // `free`, the customer arranges and pays it, or a fixed amount.
    fees?: 'free' | 'customer' | { price: number, currency: string }
  }
)

export function returnPolicy (input: ReturnPolicyInput): JsonLd {
  const base = clean({ '@type': 'MerchantReturnPolicy', applicableCountry: input.country, returnPolicyCountry: input.returnCountry })
  if (input.accepted === false) return { ...base, returnPolicyCategory: term('MerchantReturnNotPermitted') }
  const { accepted, method, fees } = input
  return clean({
    ...base,
    returnPolicyCategory: term(accepted === 'unlimited' ? 'MerchantReturnUnlimitedWindow' : 'MerchantReturnFiniteReturnWindow'),
    merchantReturnDays: accepted === 'unlimited' ? undefined : accepted,
    returnMethod: method && terms(method),
    returnFees: fees && term(fees === 'free' ? 'FreeReturn' : fees === 'customer' ? 'ReturnFeesCustomerResponsibility' : 'ReturnShippingFees'),
    returnShippingFeesAmount: typeof fees === 'object' ? money(fees.price, fees.currency) : undefined
  })
}

export interface OfferInput {
  price: number
  // ISO 4217 (`EUR`).
  currency: string
  // Required on purpose: the real stock status of the shop. If the project does not
  // know it, ask the client; do not default to `InStock`.
  availability: Availability
  url?: string
  condition?: 'NewCondition' | 'RefurbishedCondition' | 'UsedCondition'
  // Only for a price with an end date (YYYY-MM-DD).
  priceValidUntil?: string
  validFrom?: string
  shipping?: OfferShippingInput | OfferShippingInput[]
  returns?: ReturnPolicyInput
}

export function offer (input: OfferInput): JsonLd {
  const { currency, availability, condition, shipping, returns, ...rest } = input
  return clean({
    '@type': 'Offer',
    ...rest,
    priceCurrency: currency,
    availability: term(availability),
    itemCondition: condition && term(condition),
    shippingDetails: Array.isArray(shipping) ? shipping.map(shippingDetails) : shipping && shippingDetails(shipping),
    hasMerchantReturnPolicy: returns && returnPolicy(returns)
  })
}

// Several sellers of one product. For sizes or colours, `productGroup`.
export interface AggregateOfferInput { lowPrice: number, highPrice?: number, offerCount?: number, currency: string }

export interface RatingInput { value: number, count: number, best?: number, worst?: number }
export interface ReviewInput { author: string | AuthorInput, rating: number, best?: number, worst?: number, body?: string, date?: string }

const rating = (input: RatingInput): JsonLd => clean({ '@type': 'AggregateRating', ratingValue: input.value, reviewCount: input.count, bestRating: input.best, worstRating: input.worst })
const review = (input: ReviewInput): JsonLd => clean({
  '@type': 'Review',
  author: author(input.author),
  reviewRating: clean({ '@type': 'Rating', ratingValue: input.rating, bestRating: input.best, worstRating: input.worst }),
  reviewBody: input.body,
  datePublished: input.date
})

interface ProductFields {
  id?: string
  name: string
  url?: string
  description?: string
  sku?: string
  // Digits of the barcode (EAN-13, UPC...). Without one, `mpn` + `brand`.
  gtin?: string
  mpn?: string
  brand?: string
  category?: string
  color?: string
  size?: string
  material?: string
  // Real reviews of this product, visible on the page and written by its buyers.
  rating?: RatingInput
  reviews?: ReviewInput[]
}

export interface ProductInput extends ProductFields {
  image: string | string[]
  offers: OfferInput | OfferInput[] | AggregateOfferInput
}

const productFields = ({ id, brand, rating: score, reviews, ...rest }: ProductFields): Fields => ({
  '@id': id,
  ...rest,
  brand: brand && { '@type': 'Brand', name: brand },
  aggregateRating: score && rating(score),
  review: reviews?.length ? reviews.map(review) : undefined
})

// Only on the page of one product, not on listings.
export function product (input: ProductInput): JsonLd {
  const { offers, ...rest } = input
  return clean({
    ...CONTEXT,
    '@type': 'Product',
    ...productFields(rest),
    offers: 'lowPrice' in offers
      ? clean({ '@type': 'AggregateOffer', lowPrice: offers.lowPrice, highPrice: offers.highPrice, offerCount: offers.offerCount, priceCurrency: offers.currency })
      : Array.isArray(offers) ? offers.map(offer) : offer(offers)
  })
}

export interface ProductGroupInput extends ProductFields {
  // SKU of the parent.
  groupId: string
  variesBy: Array<'color' | 'size' | 'material' | 'pattern' | 'suggestedAge' | 'suggestedGender'>
  // Each with its own `sku` or `gtin` and a URL that preselects it.
  variants: ProductInput[]
}

export function productGroup (input: ProductGroupInput): JsonLd {
  const { groupId, variesBy, variants, ...rest } = input
  return clean({
    ...CONTEXT,
    '@type': 'ProductGroup',
    ...productFields(rest),
    productGroupID: groupId,
    variesBy: variesBy.map(term),
    hasVariant: variants.map(variant => nested(product(variant)))
  })
}

// ---- Events and video -------------------------------------------------------

export interface EventInput {
  type?: string
  name: string
  url?: string
  // ISO 8601 with UTC offset (`2027-03-01T20:00:00+01:00`), or only the date if the hour is unknown.
  startDate: string
  endDate?: string
  // Google only lists events with a physical venue.
  location: { name?: string, address: AddressInput | string }
  description?: string
  image?: string | string[]
  status?: 'EventScheduled' | 'EventCancelled' | 'EventPostponed' | 'EventRescheduled'
  // With `EventRescheduled`.
  previousStartDate?: string
  offers?: { price: number, currency: string, availability: 'InStock' | 'SoldOut' | 'PreOrder', url?: string, validFrom?: string }
  organizer?: { name: string, url?: string, type?: 'Organization' | 'Person' }
  performer?: { name: string, type?: 'Person' | 'PerformingGroup' }
}

export function event (input: EventInput): JsonLd {
  const { type = 'Event', location, status, offers, organizer, performer, ...rest } = input
  return clean({
    ...CONTEXT,
    '@type': type,
    ...rest,
    location: clean({ '@type': 'Place', name: location.name, address: typeof location.address === 'string' ? location.address : postalAddress(location.address) }),
    eventStatus: status && term(status),
    offers: offers && offer(offers),
    organizer: organizer && clean({ '@type': organizer.type ?? 'Organization', name: organizer.name, url: organizer.url }),
    performer: performer && { '@type': performer.type ?? 'Person', name: performer.name }
  })
}

export interface VideoInput {
  name: string
  thumbnailUrl: string | string[]
  // ISO 8601 with time zone.
  uploadDate: string
  description?: string
  // The file, or the player (`https://www.youtube.com/embed/…`).
  contentUrl?: string
  embedUrl?: string
  // ISO 8601: `PT1M54S`.
  duration?: string
}

// For the page whose main content is the video.
export function video (input: VideoInput): JsonLd {
  return clean({ ...CONTEXT, '@type': 'VideoObject', ...input })
}

// Serializes for a `<script type="application/ld+json">`: `<` is escaped so a value
// can never close the tag.
export function serializeJsonLd (data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data).replaceAll('<', '\\u003c')
}

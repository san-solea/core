// Small builders for the schema.org types a business site needs. They return plain
// objects: `<Seo jsonLd={...}>` serializes them, and the audit checks they parse.

export type JsonLd = Record<string, unknown>

type Fields = Record<string, unknown>

// Drops undefined values so optional fields never reach the markup.
function clean<T extends Fields> (fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T
}

export interface OrganizationInput {
  // schema.org subtype: `Organization`, `LocalBusiness`, `Dentist`, `Restaurant`, ...
  type?: string
  name: string
  url: string
  logo?: string
  description?: string
  telephone?: string
  // No `email`: the markup would publish it in clear (use `<Email>` on the page).
  // Profiles: Instagram, LinkedIn, Google Business Profile...
  sameAs?: string[]
  address?: { street?: string, locality?: string, region?: string, postalCode?: string, country?: string }
  openingHours?: string[]
  geo?: { latitude: number, longitude: number }
  priceRange?: string
  image?: string
}

export function organization (input: OrganizationInput): JsonLd {
  // Dropped even if an untyped caller passes it.
  const { type = 'Organization', address, geo, email: _email, ...rest } = input as OrganizationInput & { email?: unknown }
  return clean({
    '@context': 'https://schema.org',
    '@type': type,
    ...rest,
    address: address && clean({
      '@type': 'PostalAddress',
      streetAddress: address.street,
      addressLocality: address.locality,
      addressRegion: address.region,
      postalCode: address.postalCode,
      addressCountry: address.country
    }),
    geo: geo && { '@type': 'GeoCoordinates', latitude: geo.latitude, longitude: geo.longitude }
  })
}

export function webSite (input: { name: string, url: string, lang?: string }): JsonLd {
  return clean({ '@context': 'https://schema.org', '@type': 'WebSite', name: input.name, url: input.url, inLanguage: input.lang })
}

export function breadcrumbs (items: Array<{ name: string, url: string }>): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({ '@type': 'ListItem', position: index + 1, name: item.name, item: item.url }))
  }
}

export interface ArticleInput {
  headline: string
  url: string
  image?: string
  datePublished?: string
  dateModified?: string
  author?: string
  publisher?: string
  description?: string
  lang?: string
}

export function article (input: ArticleInput): JsonLd {
  const { author, publisher, lang, url, ...rest } = input
  return clean({
    '@context': 'https://schema.org',
    '@type': 'Article',
    ...rest,
    mainEntityOfPage: url,
    inLanguage: lang,
    author: author && { '@type': 'Person', name: author },
    publisher: publisher && { '@type': 'Organization', name: publisher }
  })
}

export function faq (items: Array<{ question: string, answer: string }>): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map(item => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer }
    }))
  }
}

// Serializes for a `<script type="application/ld+json">`: `<` is escaped so a value
// can never close the tag.
export function serializeJsonLd (data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data).replaceAll('<', '\\u003c')
}

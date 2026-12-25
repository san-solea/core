import assert from 'node:assert/strict'
import { test } from 'vitest'
import { audit } from '../seo/audit.ts'
import type { AuditResult } from '../seo/audit.ts'
import { parsePage } from '../seo/html.ts'
import * as schema from '../seo/jsonld.ts'
import type { JsonLd } from '../seo/jsonld.ts'

const ORIGIN = 'https://example.com'
const IMG = `${ORIGIN}/i.png`

function page (path: string, jsonLd: JsonLd | JsonLd[], body = '', head = '') {
  return parsePage(path, `<!doctype html><html lang="es"><head><title>Título ${path}</title><meta name="description" content="Una descripción suficientemente larga para no recibir el aviso, de ${path}"><link rel="canonical" href="${ORIGIN}${path}"><meta property="og:title" content="t"><meta property="og:description" content="d"><meta property="og:image" content="${IMG}">${head}<script type="application/ld+json">${schema.serializeJsonLd(jsonLd)}</script></head><body><h1>T</h1>${body}</body></html>`)
}
const lines = ({ errors, warnings }: AuditResult) => ({ errors, warnings })
const run = (pages: ReturnType<typeof page>[], schemaOmit?: Record<string, string>) => lines(audit(pages, { origin: ORIGIN, ignoreLinks: ['/api/'], assetExists: path => path === '/i.png', schemaOmit }))
const one = (jsonLd: JsonLd | JsonLd[], body = '', schemaOmit?: Record<string, string>) => run([page('/', jsonLd, body)], schemaOmit)
const has = (messages: string[], pattern: RegExp) => assert.ok(messages.some(message => pattern.test(message)), `${pattern} no está en:\n${messages.join('\n')}`)
const clean = (result: { errors: string[], warnings: string[] }) => assert.deepEqual(result, { errors: [], warnings: [] })

const kit: schema.ProductInput = {
  name: 'Pack de 3 Kits ADN Avanzado',
  url: `${ORIGIN}/`,
  image: IMG,
  description: 'Tres kits de ADN para el aula.',
  sku: '3DNAU-0032',
  mpn: '3DNAU-0032',
  brand: '3DNAU',
  offers: {
    price: 1345.5,
    currency: 'EUR',
    availability: 'InStock',
    url: `${ORIGIN}/`,
    condition: 'NewCondition',
    shipping: { price: 0, currency: 'EUR', country: 'ES', handlingDays: [1, 2], transitDays: [2, 4] },
    returns: { country: 'ES', returnCountry: 'ES', accepted: 14, method: 'ReturnByMail', fees: 'customer' }
  }
}
const KIT = '<p>Pack de 3 <b>kits ADN</b> avanzado</p><p>1.345,50&nbsp;€</p>'

test('a complete product passes without a warning', () => clean(one(schema.product(kit), KIT)))

// Search Console, 15/11/2026: «falta availability (en offers)» in snippets and merchant listings.
test('3DNAU: the real markup without availability is reported by page and field', () => {
  const { errors, warnings } = one({
    '@context': 'http://schema.org',
    '@graph': [
      { '@id': `${ORIGIN}/#schema-img`, '@type': 'ImageObject', contentUrl: IMG, url: IMG, height: 1536, width: 2048 },
      { '@id': `${ORIGIN}/#schema-product`, '@type': 'Product', brand: { '@type': 'Brand', name: '3DNAU' }, description: 'El pack', image: { '@id': `${ORIGIN}/#schema-img` }, inLanguage: 'es', name: 'Pack de 3 Kits ADN Avanzado', offers: { '@type': 'Offer', price: 345, priceCurrency: 'EUR', url: `${ORIGIN}/` }, sku: '3DNAU-0032', url: `${ORIGIN}/` }
    ]
  }, '<p>Pack de 3 Kits ADN Avanzado</p><p>345,00 €</p>')
  assert.deepEqual(errors, [])
  has(warnings, /^\/: Offer\.availability de «Pack de 3 Kits ADN Avanzado» falta/)
  has(warnings, /Offer\.shippingDetails .*falta/)
  has(warnings, /Offer\.hasMerchantReturnPolicy .*falta/)
  has(warnings, /Product\.gtin .*identificador/)
  has(warnings, /Product\.inLanguage .*no es una propiedad de Product/)
})

test('what Google requires in a product breaks the build', () => {
  const product = schema.product(kit)
  const offers = product.offers as JsonLd
  has(one({ ...product, offers: undefined }, KIT).errors, /Product\.offers .*exige/)
  has(one({ ...product, name: undefined }, KIT).errors, /Product\.name falta/)
  has(one({ ...product, image: undefined }, KIT).errors, /Product\.image .*exige/)
  has(one({ ...product, offers: { ...offers, price: '1.345,50 €' } }, KIT).errors, /Offer\.price .*no es un número/)
  has(one({ ...product, offers: { ...offers, price: undefined } }, KIT).errors, /Offer\.price .*falta/)
  has(one({ ...product, offers: { ...offers, priceCurrency: '€' } }, KIT).errors, /priceCurrency .*ISO 4217/)
  has(one({ ...product, offers: { ...offers, availability: 'Disponible' } }, KIT).errors, /availability .*no es un valor admitido/)
  has(one({ ...product, gtin: '8412345678901' }, KIT).errors, /gtin .*código de barras/)
  has(one({ ...product, offers: { ...offers, shippingDetails: { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: 3, currency: 'USD' } } } }, KIT).errors, /deliveryTime .*falta/)
  has(one({ ...product, offers: { ...offers, hasMerchantReturnPolicy: { '@type': 'MerchantReturnPolicy', applicableCountry: 'ES', returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow' } } }, KIT).errors, /merchantReturnDays .*falta/)
})

test('a price or a name that is not on the page is a warning', () => {
  has(one(schema.product(kit), '<p>Otro kit</p><p>20 €</p>').warnings, /Product\.name .*no se ve/)
  has(one(schema.product(kit), '<p>Otro kit</p><p>20 €</p>').warnings, /Offer\.price .*1345\.5 está marcado/)
})

test('one shop-wide policy covers the offers of the whole site', () => {
  const { shipping: _s, returns: _r, ...offers } = kit.offers as schema.OfferInput
  const item = page('/kit/', schema.product({ ...kit, url: `${ORIGIN}/kit/`, offers: { ...offers, url: `${ORIGIN}/kit/` } }), KIT)
  has(run([item]).warnings, /shippingDetails/)
  clean(run([item, page('/envios/', schema.organization({ type: 'OnlineStore', name: '3DNAU', url: `${ORIGIN}/envios/`, logo: IMG, returns: { country: 'ES', returnCountry: 'ES', accepted: false }, shipping: [{ price: 4.9, currency: 'EUR', country: ['ES', 'PT'], transitDays: [1, 3] }] }))]))
})

test('schemaOmit silences a recommendation, never a requirement', () => {
  const { mpn: _mpn, ...rest } = kit
  has(one(schema.product(rest), KIT).warnings, /Product\.gtin/)
  clean(one(schema.product(rest), KIT, { 'Product.gtin': 'Fabricación propia' }))
  has(one({ ...schema.product(rest), offers: undefined }, KIT, { 'Product.offers': 'x' }).errors, /Product\.offers/)
})

test('the same gap on many pages is one line', () => {
  const { brand: _brand, ...rest } = kit
  const pages = Array.from({ length: 8 }, (_, index) => page(`/p${index}/`, schema.product({ ...rest, url: `${ORIGIN}/p${index}/`, offers: { ...kit.offers as schema.OfferInput, url: undefined } }), KIT))
  assert.deepEqual(run(pages).warnings, ['/p0/: Product.brand de «Pack de 3 Kits ADN Avanzado» falta y Google lo recomienda (también en /p1/, /p2/, /p3/, /p4/ y 3 páginas más)'])
})

test('variants inherit from the group and need their own code', () => {
  const variant = (sku: string | undefined, size: string) => ({ ...kit, brand: undefined, sku, size })
  const group = (sku?: string) => schema.productGroup({ name: kit.name, description: 'Kits', brand: '3DNAU', groupId: 'KIT', variesBy: ['size'], variants: [variant('KIT-S', 'S'), variant(sku, 'M')] })
  clean(one(group('KIT-M'), KIT))
  has(one(group(), KIT).errors, /Product\.sku .*cada variante/)
})

test('ratings: real, in range, on a type Google accepts and not about the site owner', () => {
  const rated = (rating: schema.RatingInput) => one(schema.product({ ...kit, rating, reviews: [{ author: 'Ana', rating: 5, body: 'Muy bueno' }] }), `${KIT}<p>4,8 de 5</p><p>Ana: Muy bueno</p>`)
  clean(rated({ value: 4.8, count: 12 }))
  has(rated({ value: 4.8, count: 0 }).errors, /mayor que 0/)
  has(rated({ value: 48, count: 3 }).errors, /fuera de la escala 1-5/)
  const score = { aggregateRating: { '@type': 'AggregateRating', ratingValue: 5, reviewCount: 9 } }
  has(one({ ...schema.service({ name: 'Reforma', url: `${ORIGIN}/` }), ...score }, '5').errors, /no admite valoraciones en Service/)
  has(one({ ...schema.organization({ name: 'X', url: ORIGIN, logo: IMG }), ...score }, '5').warnings, /no dan estrellas/)
  // Search Console, ciauparte.es: a Markdown link as the author's name.
  has(one({ '@context': 'https://schema.org', '@type': 'Review', author: { '@type': 'Person', name: `[Festival](https://example.org/${'x'.repeat(90)})` }, reviewRating: { '@type': 'Rating', ratingValue: 5 }, itemReviewed: { '@type': 'Book', name: 'L' } }).errors, /Review\.author .*100 caracteres/)
})

const place = { street: 'Calle Mayor, 1', locality: 'Murcia', postalCode: '30001', country: 'ES' }

test('local business: address required; hours and URLs in the right format', () => {
  const dentist: schema.OrganizationInput = { type: 'Dentist', name: 'Clínica', url: ORIGIN, image: IMG, telephone: '+34600000000', priceRange: '€€', address: place, geo: { latitude: 37.98765, longitude: -1.12345 }, hours: [{ days: ['Monday'], opens: '09:00', closes: '14:00' }] }
  clean(one(schema.organization(dentist)))
  has(one(schema.organization({ ...dentist, address: undefined })).errors, /Dentist\.address .*exige/)
  has(one(schema.organization({ ...dentist, hours: [{ days: ['Monday'], opens: '8:00', closes: '14:00' }] })).errors, /opens «8:00» no es una hora/)
  has(one(schema.organization({ ...dentist, image: '/i.png' })).errors, /Dentist\.image .*URL absoluta/)
  has(one(schema.organization({ ...dentist, image: `${ORIGIN}/no.png` })).errors, /no existe en el sitio/)
  has(one(schema.organization({ ...dentist, type: 'Dentista' })).errors, /«Dentista» no existe en schema\.org/)
  has(one({ ...schema.organization(dentist), inventada: 1 }).warnings, /Dentist\.inventada .*no existe en schema\.org/)
})

const concert: schema.EventInput = {
  name: 'Convivencia', url: `${ORIGIN}/`, startDate: '2027-03-01T20:00:00+01:00', endDate: '2027-03-01T23:00:00+01:00', location: { name: 'Sala', address: place }, description: 'Un encuentro', image: IMG, status: 'EventScheduled',
  offers: { price: 10, currency: 'EUR', availability: 'InStock', url: `${ORIGIN}/`, validFrom: '2027-01-01' }, organizer: { name: 'X', url: ORIGIN }, performer: { name: 'Ana' }
}

test('event: physical place and ISO dates; the empty objects of elregreso.life fail', () => {
  const body = '<p>Convivencia</p><p>10 €</p>'
  clean(one(schema.event(concert), body))
  has(one({ ...schema.event(concert), location: {}, offers: {}, performer: [] }, body).errors, /Event\.location .*exige/)
  has(one({ ...schema.event(concert), location: {}, offers: {}, performer: [] }, body).warnings, /Event\.offers .*recomienda/)
  has(one({ ...schema.event(concert), location: { '@type': 'VirtualLocation', url: ORIGIN } }, body).errors, /lugar físico/)
  has(one(schema.event({ ...concert, startDate: '1/3/2027' }), body).errors, /ISO 8601/)
  has(one(schema.event({ ...concert, startDate: '2027-02-30' }), body).errors, /ISO 8601/)
  has(one(schema.event({ ...concert, startDate: '2027-03-01T20:00' }), body).warnings, /zona horaria/)
  has(one(schema.event({ ...concert, endDate: '2027-02-01' }), body).errors, /anterior a startDate/)
})

test('video, article and breadcrumbs', () => {
  const clip: schema.VideoInput = { name: 'V', description: 'd', thumbnailUrl: IMG, uploadDate: '2026-01-01T10:00:00Z', duration: 'PT1M54S', embedUrl: 'https://www.youtube.com/embed/x' }
  clean(one(schema.video(clip)))
  has(one(schema.video({ ...clip, uploadDate: '2026-01-01' })).warnings, /sin hora ni zona/)
  has(one(schema.video({ ...clip, duration: '1:54' })).errors, /duration/)
  has(one({ ...schema.video(clip), thumbnailUrl: undefined }).errors, /thumbnailUrl/)

  const post: schema.ArticleInput = { headline: 'Hola', url: `${ORIGIN}/`, image: IMG, datePublished: '2026-01-01T10:00:00Z', author: { name: 'Ana', url: ORIGIN } }
  clean(one(schema.article(post), 'Hola'))
  has(one(schema.article({ ...post, author: undefined }), 'Hola').warnings, /Article\.author .*recomienda/)
  has(one(schema.article({ ...post, dateModified: '2025-01-01T10:00:00Z' }), 'Hola').errors, /anterior a datePublished/)

  clean(one(schema.breadcrumbs([{ name: 'Inicio', url: ORIGIN }, { name: 'Aquí', url: `${ORIGIN}/` }])))
  has(one(schema.breadcrumbs([{ name: 'Inicio', url: ORIGIN }, { name: '', url: `${ORIGIN}/` }])).errors, /ListItem\.name .*nivel 2/)
  has(one({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 0, name: 'a', item: ORIGIN }, { '@type': 'ListItem', position: 1, name: 'b' }] }).errors, /position .*ser 1 y es 0/)
})

test('questions and answers have to be on the page', () => {
  const data = schema.faq([{ question: '¿Hacéis envíos?', answer: 'Sí, a <b>toda España</b>.' }])
  clean(one(data, '<h2>¿Hacéis envíos?</h2><p>Sí, a toda <em>España</em>.</p>'))
  assert.equal(one(data, '<p>nada</p>').warnings.length, 2)
})

test('@id: links within the page, warns across pages and fails when nobody defines it', () => {
  const org = schema.organization({ id: `${ORIGIN}/#org`, name: 'X', url: ORIGIN, logo: IMG })
  const service = schema.service({ name: 'S', url: `${ORIGIN}/`, provider: schema.ref(`${ORIGIN}/#org`) })
  clean(one(schema.graph(org, service)))
  has(one(service).errors, /Service\.provider .*no existe/)
  const across = run([page('/', org), page('/s/', { ...service, url: `${ORIGIN}/s/` })])
  assert.deepEqual(across.errors, [])
  has(across.warnings, /^\/s\/: Service\.provider .*definido solo en \/:/)
  // A list that points to other pages is one line, also when several pages carry it.
  const parts = ['a', 'b', 'c', 'd'].map(name => page(`/${name}/`, schema.service({ id: `${ORIGIN}/${name}/#s`, name: 'S', url: `${ORIGIN}/${name}/` } as Parameters<typeof schema.service>[0])))
  const list = (path: string) => page(path, { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'S', hasPart: ['a', 'b', 'c', 'd'].map(name => ({ '@id': `${ORIGIN}/${name}/#s` })) } as unknown as JsonLd)
  const lines = run([...parts, list('/x/'), list('/y/')]).warnings.filter(line => line.includes('hasPart'))
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /^\/x\/: CollectionPage\.hasPart de «S» apunta a 4 elementos .*\/c\/#s…\).* \(también en \/y\/\)$/)
  has(one({ ...service, provider: { '@id': '#org' } }).errors, /Service\.provider .*«#org», que no existe/)
  has(one(schema.graph({ ...org, '@id': '#org' }, { ...service, provider: { '@id': '#org' } })).warnings, /@id .*URL absoluta/)
  // A page of the site, or something outside it, is a fine target.
  clean(one({ ...service, provider: undefined, mainEntityOfPage: { '@id': `${ORIGIN}/` }, sameAs: { '@id': 'https://www.wikidata.org/wiki/Q1' } }))
})

// Seen in the live SanSoul sites (23/12/2026).
test('markup Google tolerates or half reads is a warning', () => {
  const org = schema.organization({ name: 'X', url: ORIGIN, logo: IMG })
  has(one({ ...org, type: undefined, '@type': 'Physiotherapy', address: 'Calle', openingHoursSpecification: [{ dayOfWeek: ['Monday'], opens: '09:00', closes: '14:00' }] }).warnings, /Physiotherapy\.openingHoursSpecification .*sin @type/)
  has(one({ ...org, priceRange: '€€' }).warnings, /Organization\.priceRange .*no es una propiedad/)
  has(one({ ...org, alternateName: '' }).warnings, /alternateName .*vacío/)
  has(one({ ...org, image: { '@type': 'ImageObject', caption: 'Foto', width: 10 } }).warnings, /ImageObject\.contentUrl falta/)
  has(one(schema.service({ name: 'Implantología <br> Dental', url: `${ORIGIN}/` })).warnings, /Service\.name .*HTML/)
  has(one({ ...schema.product(kit), offers: { price: 1, priceCurrency: 'EUR' } }, KIT).errors, /Product\.offers .*sin @type/)
})

// Cases of the independent review: correct sites that must build.
test('valid variants of the markup are not errors', () => {
  const none = (data: JsonLd | JsonLd[], body = '') => assert.deepEqual(one(data, body).errors, [])
  const base = schema.product(kit)
  none({ '@context': 'https://schema.org', '@type': 'ProductGroup', name: 'Kit', productGroupID: 'K', variesBy: 'https://schema.org/size', hasVariant: [{ '@type': 'Product', url: `${ORIGIN}/` }, { ...base, sku: undefined, mpn: undefined, gtin14: '00012345678905' }] })
  none({ '@context': 'https://schema.org', '@type': 'Review', itemReviewed: { '@type': 'Product', name: 'Kit' }, author: { '@type': 'Person', name: 'Ana' }, reviewRating: { '@type': 'Rating', ratingValue: '9 / 10' } })
  none(schema.graph({ ...base, review: schema.ref(`${ORIGIN}/#r`) }, { '@id': `${ORIGIN}/#r`, '@type': 'Review', author: { '@type': 'Person', name: 'Ana' }, reviewRating: { '@type': 'Rating', ratingValue: 5 } }))
  none(schema.event({ ...concert, endDate: '2027-03-01' }))
  none({ ...schema.service({ name: 'S', url: `${ORIGIN}/` }), image: schema.ref(IMG), mainEntityOfPage: schema.ref(`${ORIGIN}/api/x`) })
  const { '@context': _c, ...variant }: JsonLd = { ...base, '@id': `${ORIGIN}/#v`, brand: undefined, description: undefined }
  none(schema.graph({ '@type': 'ProductGroup', name: 'Kit', brand: base.brand, description: 'd', productGroupID: 'K', variesBy: 'https://schema.org/size', hasVariant: [schema.ref(`${ORIGIN}/#v`)] }, variant))
  none({ '@context': 'https://schema.org', '@type': 'Product', url: `${ORIGIN}/`, isVariantOf: { '@id': `${ORIGIN}/` } })
  const verdict = { '@type': 'Review', author: { '@type': 'Person', name: 'Ana' }, reviewRating: { '@type': 'AggregateRating', ratingValue: 5, reviewCount: 2 } }
  none(schema.graph({ '@id': `${ORIGIN}/#p`, '@type': 'Product', name: 'Kit' }, { ...verdict, itemReviewed: schema.ref(`${ORIGIN}/#p`) }))
  none(schema.graph({ ...verdict, '@id': `${ORIGIN}/#r` }, { ...base, review: { '@type': 'Review', '@id': `${ORIGIN}/#r` } }))
  none({ ...schema.service({ name: 'S', url: `${ORIGIN}/` }), image: schema.ref(`${IMG}#marca`) })
  none({ ...base, image: undefined, offers: { ...base.offers as JsonLd, url: 'https://tienda.example.org/kit' } })
  none({ '@context': 'https://schema.org', '@type': 'QAPage', mainEntity: { '@type': 'Question', name: '¿?', answerCount: 0 } })
})

test('odd markup is reported, never thrown', () => {
  const loop = { '@context': 'https://schema.org', '@id': `${ORIGIN}/#g`, '@type': 'ProductGroup', name: 'G', hasVariant: schema.ref(`${ORIGIN}/#g`) }
  for (const data of [loop, { ...loop, isPartOf: { '@id': `${ORIGIN}/%ZZ` } }, { ...loop, '@type': { toString: null } }, { ...loop, name: { toString: null }, url: { toString: null } }, [null, 3, [loop]], { '@graph': null }] as unknown as JsonLd[]) assert.doesNotThrow(() => one(data))
})

test('impossible amounts and times are errors', () => {
  const offers = kit.offers as schema.OfferInput
  has(one(schema.product({ ...kit, offers: { ...offers, price: -5 } }), KIT).errors, /negativo/)
  has(one(schema.product({ ...kit, offers: { ...offers, currency: 'ZZZ' } }), KIT).errors, /ISO 4217/)
  has(one(schema.product({ ...kit, offers: { ...offers, shipping: { price: 0, currency: 'EUR', country: 'ES', handlingDays: [3, 1], transitDays: [1, 2] } } }), KIT).errors, /de 3 a 1 no es posible/)
  has(one(schema.product({ ...kit, offers: { ...offers, returns: { country: 'ES', accepted: -1 } } }), KIT).errors, /merchantReturnDays .*número de días/)
  has(one(schema.product({ ...kit, offers: { lowPrice: 9, highPrice: 5, offerCount: 2, currency: 'EUR' } }), '9 5').errors, /highPrice/)
  has(one(schema.organization({ name: 'T', url: ORIGIN, shipping: [{ price: -5, currency: 'EUR', country: 'ES', handlingDays: [3, 1] }] })).errors, /MonetaryAmount\.value/)
  has(one(schema.organization({ name: 'T', url: ORIGIN, shipping: [{ price: 5, currency: 'EUR', country: 'ES', handlingDays: [3, 1] }] })).errors, /de 3 a 1/)
  has(one({ ...schema.product(kit), review: 'Muy bueno' }, KIT).errors, /Product\.review .*no un texto/)
  has(one({ '@context': 'https://schema.org', '@type': 'AggregateRating', itemReviewed: { '@type': 'Book', name: 'L' } }).errors, /ratingValue .*exige/)
})

test('each handling time is its own shipping service', () => {
  const store = schema.organization({ name: 'T', url: ORIGIN, shipping: [{ price: 5, currency: 'EUR', country: 'ES', handlingDays: [1, 1] }, { price: 9, currency: 'EUR', country: 'PT', handlingDays: [5, 7] }] })
  assert.deepEqual((store.hasShippingService as Array<{ handlingTime: { duration: { maxValue: number } } }>).map(item => item.handlingTime.duration.maxValue), [1, 7])
})

test('noindex pages and markup without context', () => {
  assert.deepEqual(run([page('/', { '@context': 'https://schema.org', '@type': 'Product' }, '', '<meta name="robots" content="noindex">')]).errors, [])
  has(one({ '@type': 'Service', name: 'S' }).errors, /@context/)
  assert.deepEqual(run([page('/', { '@type': 'Service', name: 'S' }, '', '<meta name="robots" content="noindex">')]).errors, [])
})

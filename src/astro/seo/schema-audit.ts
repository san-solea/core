// Structured data audit: Google's documented requirements for each rich result
// (docs/seo.md has the table, the links and the date it was checked), plus what
// makes any schema.org markup wrong. Errors are what Google rejects or what is
// false; warnings, what it recommends and the project may have to ask for.
import { isBefore } from '../admin/rules.ts'
import type { AuditOptions, AuditResult } from './audit.ts'
import { isIndexable } from './html.ts'
import type { PageInfo } from './html.ts'
import { PROPERTIES, TYPES } from './vocabulary.ts'

type Node = Record<string, unknown>

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value)
const decode = (path: string): string => { try { return decodeURI(path) } catch { return path } }
const list = (value: unknown): unknown[] => value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]
const filled = (value: unknown): boolean => list(value).some(item => typeof item === 'string' ? item.trim() !== '' : isNode(item) ? Object.keys(item).length > 0 : item !== null && item !== undefined)

// ---- Vocabulary -------------------------------------------------------------

const table = (source: string): Map<string, string[]> => new Map(source.split('\n').map(line => {
  const [name, values] = line.split(':') as [string, string]
  return [name, values ? values.split(',') : []]
}))
const parents = table(TYPES)
const domains = table(PROPERTIES)
const ancestors = new Map<string, Set<string>>()

function lineage (type: string): Set<string> {
  const known = ancestors.get(type)
  if (known) return known
  const all = new Set([type])
  ancestors.set(type, all)
  for (const parent of parents.get(type) ?? []) for (const item of lineage(parent)) all.add(item)
  return all
}

// Any JSON as text: `String()` throws on `{ "toString": null }`.
const show = (value: unknown): string => typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)
const bare = (value: unknown): string => show(value).replace(/^(https?:\/\/schema\.org\/|schema:)/, '')
const typesOf = (node: Node): string[] => list(node['@type']).map(bare)
const is = (node: Node, ...types: string[]): boolean => typesOf(node).some(type => types.some(wanted => lineage(type).has(wanted)))

// ---- Values -----------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/
const DATE_FIELDS = new Set(['startDate', 'endDate', 'previousStartDate', 'datePublished', 'dateModified', 'dateCreated', 'uploadDate', 'expires', 'validFrom', 'validThrough', 'priceValidUntil', 'datePosted'])
const URL_FIELDS = new Set(['url', 'image', 'logo', 'item', 'sameAs', 'contentUrl', 'embedUrl', 'thumbnailUrl', 'mainEntityOfPage', 'menu', 'hasMap', 'merchantReturnLink'])
// Markup of these without a type is not read.
const TYPED_FIELDS = new Set(['offers', 'location', 'review', 'aggregateRating', 'reviewRating', 'itemReviewed', 'itemListElement', 'mainEntity', 'acceptedAnswer', 'hasVariant'])
const DURATION = /^P(?!$)(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(?:\.\d+)?S)?)?$/

function isDate (value: unknown): boolean {
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value))) return false
  // `2026-02-30` parses as 2 March in some engines.
  const day = value.slice(0, 10)
  return new Date(`${day}T00:00:00Z`).toISOString().startsWith(day)
}

// Numbers with a dot for decimals and nothing else: no symbols, no comma.
function number (value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  return typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : undefined
}

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'))
const CODES = ['gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14', 'isbn']
// A product mentioned here is not the one for sale: Google asks nothing of it.
const MENTIONS = new Set(['itemReviewed', 'isRelatedTo', 'isSimilarTo', 'isAccessoryOrSparePartFor', 'isConsumableFor', 'isVariantOf', 'itemOffered'])

function gtinOk (value: unknown): boolean {
  const digits = show(value)
  if (!/^(\d{8}|\d{12,14})$/.test(digits)) return false
  const sum = [...digits.slice(0, -1)].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 1 : 3), 0)
  return (10 - sum % 10) % 10 === Number(digits.at(-1))
}

// Letters and digits only: tags, accents, spaces and punctuation do not count.
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// Every amount written on the page: `1.234,50`, `1,234.50`, `345`.
function amounts (text: string): Set<number> {
  const found = new Set<number>()
  for (const [raw] of text.matchAll(/\d[\d.,\u00a0\u202f ]*/g)) {
    const compact = raw.replace(/[\s.,]+$/, '')
    for (const token of [compact.replace(/\s/g, ''), ...compact.split(/\s+/)]) {
      const decimals = /[.,](\d{1,2})$/.exec(token)
      const whole = (decimals ? token.slice(0, decimals.index) : token).replace(/[.,]/g, '')
      found.add(Number(`${whole}.${decimals?.[1] ?? '0'}`))
    }
  }
  return found
}

const AVAILABILITY = ['BackOrder', 'Discontinued', 'InStock', 'InStoreOnly', 'LimitedAvailability', 'OnlineOnly', 'OutOfStock', 'PreOrder', 'PreSale', 'SoldOut']
const CONDITION = ['NewCondition', 'RefurbishedCondition', 'UsedCondition', 'DamagedCondition']
const EVENT_STATUS = ['EventCancelled', 'EventPostponed', 'EventRescheduled', 'EventScheduled', 'EventMovedOnline']
const RETURN_CATEGORY = ['MerchantReturnFiniteReturnWindow', 'MerchantReturnNotPermitted', 'MerchantReturnUnlimitedWindow']
const RETURN_FEES = ['FreeReturn', 'ReturnFeesCustomerResponsibility', 'ReturnShippingFees']
const RETURN_METHOD = ['ReturnAtKiosk', 'ReturnByMail', 'ReturnInStore']
// The only types Google accepts as the thing reviewed.
const REVIEWABLE = ['Book', 'Course', 'CreativeWorkSeason', 'CreativeWorkSeries', 'Episode', 'Event', 'Game', 'HowTo', 'LocalBusiness', 'MediaObject', 'Movie', 'MusicPlaylist', 'MusicRecording', 'Organization', 'Product', 'Recipe', 'SoftwareApplication']

// ---- One page ---------------------------------------------------------------

interface Issue {
  level: 'error' | 'warning'
  page: string
  // `Type.field`: also the key of `schemaOmit`.
  key: string
  text: string
  // Name of the thing, to find it on the page.
  label: string
  // `@id` defined only in another page.
  target?: string
}

interface Site {
  options: AuditOptions
  find: (pathname: string) => PageInfo | undefined
  // `@id` → page that defines it.
  ids: Map<string, string>
  // A shop-wide policy on any page of the site covers every offer.
  returns: boolean
  shipping: boolean
}

interface Parsed {
  page: PageInfo
  roots: Node[]
  nodes: Map<string, Node>
  // `@id` of what hangs from something else of the page by reference: reviews and
  // ratings, things reviewed and variants of a group.
  hung: Set<string>
  reviewed: Set<string>
  variants: Set<string>
}

const RATING_FIELDS = ['review', 'reviews', 'aggregateRating', 'reviewRating']
const onlyHas = (node: Node, ...keys: string[]): boolean => Object.keys(node).every(key => keys.includes(key))
const isRef = (node: Node): boolean => typeof node['@id'] === 'string' && onlyHas(node, '@id', '@type', '@context')

function walk (value: unknown, visit: (node: Node, parent: Node | undefined, field: string) => void, parent?: Node, field = ''): void {
  if (Array.isArray(value)) { for (const item of value) walk(item, visit, parent, field); return }
  if (!isNode(value)) return
  visit(value, parent, field)
  for (const [key, child] of Object.entries(value)) walk(child, visit, value, key)
}

function parseBlocks (page: PageInfo, issue: (issue: Issue) => void): Parsed {
  const roots: Node[] = []
  const nodes = new Map<string, Node>()
  const [hung, reviewed, variants] = [new Set<string>(), new Set<string>(), new Set<string>()]
  for (const block of page.jsonLd) {
    let data: unknown
    try { data = JSON.parse(block) } catch {
      issue({ level: 'error', page: page.path, key: 'JSON-LD', text: 'JSON-LD que no es JSON válido', label: '' })
      continue
    }
    for (const root of list(data)) {
      if (!isNode(root)) continue
      if (isIndexable(page) && !list(root['@context']).some(context => typeof context === 'string' ? /^https?:\/\/schema\.org\/?$/.test(context) : isNode(context) && /^https?:\/\/schema\.org\/?$/.test(show(context['@vocab'])))) {
        issue({ level: 'error', page: page.path, key: 'JSON-LD.@context', text: 'falta "@context": "https://schema.org"', label: '' })
      }
      if ('@graph' in root) roots.push(...list(root['@graph']).filter(isNode))
      else roots.push(root)
    }
  }
  // Nodes with the same @id are one thing: Google merges them, within the page.
  walk(roots, (node, _parent, field) => {
    const id = node['@id']
    if (typeof id !== 'string') return
    if (!isRef(node)) nodes.set(id, { ...nodes.get(id), ...node })
    if (RATING_FIELDS.includes(field)) hung.add(id)
    if (field === 'itemReviewed') reviewed.add(id)
    if (field === 'hasVariant') variants.add(id)
  })
  return { page, roots, nodes, hung, reviewed, variants }
}

// The homepage's organization profiles are also published in llms.txt.
export function siteProfiles (page: PageInfo, origin: string): string[] {
  const { roots } = parseBlocks(page, () => {})
  const profiles = roots.filter(node => is(node, 'Organization')).flatMap(node => list(node.sameAs).flatMap(value => {
    const url = typeof value === 'string' ? URL.parse(value) : null
    return url && ['https:', 'http:'].includes(url.protocol) && url.origin !== origin ? [url.href] : []
  }))
  return [...new Set(profiles)]
}

function auditPage ({ page, roots, nodes, hung, reviewed, variants }: Parsed, site: Site, issue: (issue: Issue) => void): void {
  const text = plain(page.text)
  const prices = amounts(page.text)
  const visible = (value: unknown): boolean => {
    const wanted = plain(show(value).replace(/<[^>]+>/g, ' '))
    return wanted === '' || text.includes(wanted.slice(0, 80))
  }
  const resolve = (value: unknown): unknown => isNode(value) && typeof value['@id'] === 'string' ? nodes.get(value['@id']) ?? value : value
  const all = (node: Node, field: string): unknown[] => list(node[field]).map(resolve)
  const nodesIn = (node: Node, field: string): Node[] => all(node, field).filter(isNode)
  const label = (node: Node): string => {
    const name = node.name ?? node.headline
    return typeof name === 'string' ? name : ''
  }
  const seen = new Set<string>()
  const report = (level: Issue['level'], node: Node, field: string, message: string, owner = node, target?: string): void => {
    const key = field ? `${typesOf(node)[0] ?? 'Thing'}.${field}` : typesOf(node)[0] ?? 'Thing'
    const entry = { level, page: page.path, key, text: message, label: label(owner), ...(target ? { target } : {}) }
    const id = [level, key, message, entry.label].join('|')
    if (seen.has(id)) return
    seen.add(id)
    issue(entry)
  }
  // Already reported as missing: an empty value is not reported twice.
  const missing = new Set<string>()
  const lack = (level: Issue['level'], node: Node, fields: string[], owner: Node): void => {
    for (const field of fields) {
      if (all(node, field).some(filled)) continue
      missing.add(`${label(node)}|${field}`)
      report(level, node, field, `falta y Google lo ${level === 'error' ? 'exige' : 'recomienda'}`, owner)
    }
  }
  const need = (node: Node, fields: string[], owner = node): void => lack('error', node, fields, owner)
  const want = (node: Node, fields: string[], owner = node): void => lack('warning', node, fields, owner)
  const oneOf = (node: Node, field: string, values: string[], owner = node): void => {
    for (const value of list(node[field])) if (!values.includes(bare(isNode(value) ? value['@id'] : value))) report('error', node, field, `«${show(isNode(value) ? value['@id'] : value)}» no es un valor admitido (${values.join(', ')})`, owner)
  }
  const see = (node: Node, field: string): void => {
    for (const value of list(node[field])) if (typeof value === 'string' && !visible(value)) report('warning', node, field, 'está marcado, pero no se ve en la página')
  }
  // Google wants the hour with its offset; without it, it assumes its own.
  const zoned = (node: Node, fields: string[], hour: boolean): void => {
    for (const field of fields) {
      for (const value of list(node[field])) {
        if (!isDate(value)) continue
        const match = DATE.exec(value as string)!
        if (match[1] === undefined && (hour || (value as string).includes('T'))) report('warning', node, field, `«${show(value)}» sin ${(value as string).includes('T') ? 'zona horaria' : 'hora ni zona horaria'}`)
      }
    }
  }

  // --- Any markup

  const onSite = (url: URL): boolean => {
    const path = decode(url.pathname)
    return Boolean(site.options.ignoreLinks?.some(prefix => url.pathname.startsWith(prefix)) || site.find(path) || site.options.assetExists(path))
  }

  const checkUrl = (node: Node, field: string, value: string): void => {
    if (!/^https?:\/\/[^\s/]+\S*$/i.test(value.trim())) { report('error', node, field, `«${value}» no es una URL absoluta`); return }
    let url: URL
    try { url = new URL(value) } catch { report('error', node, field, `«${value}» no es una URL válida`); return }
    if (url.origin !== site.options.origin) return
    if (!onSite(url)) report('error', node, field, `«${value}» no existe en el sitio`)
  }

  const generic = (node: Node, parent: Node | undefined, field: string): void => {
    const id = node['@id']
    if (id !== undefined && typeof id !== 'string') report('error', node, '@id', `«${show(id)}» no es un identificador`)
    else if (id !== undefined && !/^(https?:\/\/|_:|urn:)/i.test(id)) report('warning', node, '@id', `«${id}» no es una URL absoluta`)
    if (typeof id === 'string' && isRef(node) && !nodes.has(id)) {
      const [address, fragment] = id.split('#') as [string, string?]
      let url: URL | undefined
      try { url = new URL(address) } catch { /* reported above */ }
      if (/^#/.test(id)) report('error', parent ?? node, field, `apunta a «${id}», que no existe`)
      else if (url?.origin === site.options.origin && !id.startsWith('_:')) {
        const elsewhere = site.ids.get(id)
        const from = parent ?? node
        if (elsewhere) report('warning', from, field, `apunta a «${id}», definido solo en ${elsewhere}: Google no une páginas, repite aquí sus datos`, from, id)
        else if (site.options.ignoreLinks?.some(prefix => url.pathname.startsWith(prefix))) { /* server page: not in the build */ }
        else if (!onSite(url) || (fragment !== undefined && site.find(decode(url.pathname)))) report('error', from, field, `apunta a «${id}», que no existe`)
      }
    }
    if (isRef(node)) return
    const types = typesOf(node)
    // `"location": {}`: reported as empty in its parent.
    if (Object.keys(node).length === 0) return
    if (types.length === 0) {
      // Google guesses some (it reads untyped opening hours) but not what a result hangs from.
      if (!nodes.get(show(id))?.['@type']) report(TYPED_FIELDS.has(field) ? 'error' : 'warning', parent ?? node, field || '@type', 'hay un elemento sin @type')
      return
    }
    for (const type of types) if (!parents.has(type)) report('error', node, '@type', `«${type}» no existe en schema.org`)
    const known = types.every(type => parents.has(type))
    for (const [key, raw] of Object.entries(node)) {
      if (key.startsWith('@')) continue
      const property = key.replace(/-(input|output)$/, '')
      const carriers = domains.get(property)
      if (!carriers) report('warning', node, key, 'no existe en schema.org')
      else if (known && !carriers.some(carrier => is(node, carrier))) report('warning', node, key, `no es una propiedad de ${types.join(' / ')} en schema.org`)
      if (!filled(raw)) {
        if (!missing.has(`${label(node)}|${key}`)) report('warning', node, key, 'está vacío: quítalo')
        continue
      }
      if (['name', 'headline', 'description'].includes(key) && list(raw).some(value => typeof value === 'string' && /<\/?[a-z][^>]*>|\]\(|&(#\w+|[a-z]+);/i.test(value))) report('warning', node, key, 'lleva HTML o Markdown: solo texto')
      for (const value of list(raw)) {
        if (DATE_FIELDS.has(key) && !isDate(value)) report('error', node, key, `«${show(value)}» no es una fecha ISO 8601`)
        if (URL_FIELDS.has(key) && typeof value === 'string') checkUrl(node, key, value)
      }
    }
    for (const key of ['opens', 'closes']) {
      if (node[key] !== undefined && !/^([01]\d|2[0-4]):[0-5]\d(:[0-5]\d)?$/.test(show(node[key]))) report('error', node, key, `«${show(node[key])}» no es una hora HH:MM`)
    }
  }

  // --- Reviews

  const checkRange = (node: Node, field: string, owner: Node): void => {
    const value = number(node[field])
    const best = number(node.bestRating ?? 5)
    const worst = number(node.worstRating ?? 1)
    // Text such as "6 / 10" or "60%" is also valid.
    if (value === undefined) {
      if (!/^\d+(\.\d+)?\s*(%|\/\s*\d+(\.\d+)?)$/.test(show(node[field]))) report('error', node, field, `«${show(node[field])}» no es un número (los decimales, con punto)`, owner)
    } else if (best !== undefined && worst !== undefined && (value > best || value < worst)) report('error', node, field, `${value} queda fuera de la escala ${worst}-${best}`, owner)
  }

  const checkScore = (score: Node, owner: Node): void => {
    need(score, ['ratingValue'], owner)
    if (filled(score.ratingValue)) checkRange(score, 'ratingValue', owner)
    const counts = [score.ratingCount, score.reviewCount].filter(value => value !== undefined)
    if (counts.length === 0) report('error', score, 'reviewCount', 'falta (o ratingCount) y Google lo exige', owner)
    else if (!counts.some(value => (number(value) ?? 0) > 0)) report('error', score, 'reviewCount', 'tiene que ser mayor que 0: sin valoraciones, no se marca', owner)
    const value = number(score.ratingValue)
    if (value !== undefined && !prices.has(value) && !prices.has(Math.round(value * 10) / 10)) report('warning', score, 'ratingValue', 'está marcado, pero no se ve en la página', owner)
  }

  const checkReviews = (node: Node, owner = node): void => {
    for (const field of ['aggregateRating', 'review']) if (all(node, field).some(value => filled(value) && !isNode(value))) report('error', node, field, 'tiene que ser un elemento con sus campos, no un texto', owner)
    for (const score of nodesIn(node, 'aggregateRating')) checkScore(score, owner)
    for (const review of nodesIn(node, 'review')) checkReview(review, owner)
  }

  const checkReview = (review: Node, owner = review): void => {
    need(review, ['author'], owner)
    for (const by of all(review, 'author')) {
      const name = isNode(by) ? by.name : by
      if (isNode(by) && !filled(name)) report('error', review, 'author', 'falta el nombre del autor', owner)
      else if (show(name).length > 100) report('error', review, 'author', 'el nombre pasa de 100 caracteres y Google lo rechaza: solo el nombre, sin enlaces ni cargo', owner)
      else if (typeof name === 'string' && !visible(name)) report('warning', review, 'author', 'está marcado, pero no se ve en la página', owner)
    }
    const editorial = filled(review.positiveNotes) || filled(review.negativeNotes)
    if (!filled(review.reviewRating) && !editorial) need(review, ['reviewRating'], owner)
    for (const score of nodesIn(review, 'reviewRating')) {
      need(score, ['ratingValue'], owner)
      if (filled(score.ratingValue)) checkRange(score, 'ratingValue', owner)
    }
    see(review, 'reviewBody')
  }

  // --- Shop

  const checkMoney = (node: Node, owner: Node): void => {
    if (!((number(node.value ?? node.maxValue) ?? -1) >= 0)) report('error', node, 'value', 'falta o no es un número de 0 en adelante', owner)
    need(node, ['currency'], owner)
    if (filled(node.currency) && !CURRENCIES.has(show(node.currency))) report('error', node, 'currency', `«${show(node.currency)}» no es un código ISO 4217 (EUR)`, owner)
  }

  const checkDays = (range: Node, owner: Node): void => {
    if (range.value === undefined) need(range, ['minValue', 'maxValue', 'unitCode'], owner)
    const [min, max] = [number(range.minValue ?? range.value), number(range.maxValue ?? range.value)]
    const bad = ['minValue', 'maxValue', 'value'].find(field => range[field] !== undefined && number(range[field]) === undefined)
    if (bad) report('error', range, bad, `«${show(range[bad])}» no es un número de días`, owner)
    else if (min !== undefined && max !== undefined && (min < 0 || max < min)) report('error', range, 'minValue', `el plazo de ${min} a ${max} no es posible`, owner)
  }

  const checkReturns = (policy: Node, owner: Node, shopWide: boolean): void => {
    if (shopWide && filled(policy.merchantReturnLink)) return
    need(policy, ['applicableCountry', 'returnPolicyCategory'], owner)
    oneOf(policy, 'returnPolicyCategory', RETURN_CATEGORY, owner)
    oneOf(policy, 'returnFees', RETURN_FEES, owner)
    oneOf(policy, 'returnMethod', RETURN_METHOD, owner)
    if (bare(policy.returnPolicyCategory) === 'MerchantReturnNotPermitted') return
    if (bare(policy.returnPolicyCategory) === 'MerchantReturnFiniteReturnWindow') {
      need(policy, ['merchantReturnDays'], owner)
      // A number of days or, in some policies, the last date.
      const limit = policy.merchantReturnDays
      if (filled(limit) && !isDate(limit) && !((number(limit) ?? 0) > 0)) report('error', policy, 'merchantReturnDays', `«${show(limit)}» no es un número de días`, owner)
    }
    if (bare(policy.returnFees) === 'ReturnShippingFees') need(policy, ['returnShippingFeesAmount'], owner)
    for (const amount of nodesIn(policy, 'returnShippingFeesAmount')) checkMoney(amount, owner)
    want(policy, ['returnPolicyCountry', 'returnFees', 'returnMethod'], owner)
  }

  const checkShipping = (shipping: Node, currency: unknown, owner: Node): void => {
    need(shipping, ['shippingRate', 'shippingDestination', 'deliveryTime'], owner)
    for (const rate of nodesIn(shipping, 'shippingRate')) {
      checkMoney(rate, owner)
      if (filled(rate.currency) && filled(currency) && rate.currency !== currency) report('error', rate, 'currency', `el envío va en ${show(rate.currency)} y el producto en ${show(currency)}`, owner)
    }
    for (const region of nodesIn(shipping, 'shippingDestination')) need(region, ['addressCountry'], owner)
    for (const time of nodesIn(shipping, 'deliveryTime')) {
      want(time, ['handlingTime', 'transitTime'], owner)
      for (const field of ['handlingTime', 'transitTime']) for (const range of nodesIn(time, field)) checkDays(range, owner)
    }
  }

  const checkPrice = (offer: Node, field: string, currency: unknown, owner: Node): number | undefined => {
    const value = number(offer[field])
    if (value === undefined) report('error', offer, field, `«${show(offer[field])}» no es un número (sin símbolo y con punto decimal)`, owner)
    else if (value < 0) report('error', offer, field, `${value} es negativo`, owner)
    else if (value > 0 && !prices.has(value)) report('warning', offer, field, `${value} está marcado, pero no se ve en la página`, owner)
    if (!CURRENCIES.has(show(currency ?? ''))) report('error', offer, 'priceCurrency', currency === undefined ? 'falta y Google lo exige' : `«${show(currency)}» no es un código ISO 4217 (EUR)`, owner)
    return value
  }

  // Returns true when the offer can be a merchant listing (someone sells it here).
  const checkOffer = (offer: Node, owner: Node): boolean => {
    if (is(offer, 'AggregateOffer')) {
      need(offer, ['lowPrice'], owner)
      if (filled(offer.lowPrice)) checkPrice(offer, 'lowPrice', offer.priceCurrency, owner)
      want(offer, ['highPrice', 'offerCount'], owner)
      const [low, high] = [number(offer.lowPrice), number(offer.highPrice)]
      if (filled(offer.highPrice) && (high === undefined || (low !== undefined && high < low))) report('error', offer, 'highPrice', `«${show(offer.highPrice)}» no es un precio máximo posible`, owner)
      return false
    }
    const specs = nodesIn(offer, 'priceSpecification')
    const priced = filled(offer.price) ? offer : specs.find(spec => filled(spec.price))
    if (!priced) need(offer, ['price'], owner)
    const price = priced && checkPrice(priced, 'price', priced.priceCurrency ?? offer.priceCurrency, owner)
    if (offer.availability === undefined) report('warning', offer, 'availability', 'falta y Google lo recomienda', owner)
    else oneOf(offer, 'availability', AVAILABILITY, owner)
    oneOf(offer, 'itemCondition', CONDITION, owner)
    if (isDate(offer.priceValidUntil) && Date.parse(offer.priceValidUntil as string) + 86_400_000 < Date.now()) report('warning', offer, 'priceValidUntil', `«${show(offer.priceValidUntil)}» ya ha pasado: Google puede dejar de mostrar el producto`, owner)
    for (const shipping of nodesIn(offer, 'shippingDetails')) checkShipping(shipping, priced?.priceCurrency ?? offer.priceCurrency, owner)
    for (const policy of nodesIn(offer, 'hasMerchantReturnPolicy')) checkReturns(policy, owner, false)
    // Sold by another site (affiliates, comparisons): not a merchant listing of this one.
    const elsewhere = typeof offer.url === 'string' && URL.canParse(offer.url) && new URL(offer.url).origin !== site.options.origin
    if (price === 0 || elsewhere) return false
    if (!site.shipping) want(offer, ['shippingDetails'], owner)
    if (!site.returns && !filled(owner.hasMerchantReturnPolicy)) want(offer, ['hasMerchantReturnPolicy'], owner)
    return true
  }

  const checkProduct = (product: Node, group?: Node): void => {
    // On a site with a page per variant, the others are only links.
    if ((group || filled(product.isVariantOf)) && onlyHas(product, '@type', '@id', '@context', 'url', 'name', 'isVariantOf')) return
    // A variant inherits what its group says.
    const item = group ? { ...group, ...product } : product
    need(item, ['name'])
    if (!group) see(product, 'name')
    if (is(product, 'ProductGroup')) {
      want(product, ['productGroupID', 'variesBy', 'hasVariant'])
      for (const variant of nodesIn(product, 'hasVariant')) {
        if (is(variant, 'ProductGroup')) continue
        if (!onlyHas(variant, '@type', '@id', 'url', 'name') && !['sku', ...CODES].some(field => filled(variant[field]))) report('error', variant, 'sku', 'cada variante necesita su sku o gtin')
        checkProduct(variant, { name: product.name, description: product.description, brand: product.brand, image: product.image, aggregateRating: product.aggregateRating, review: product.review })
      }
      checkReviews(product)
      return
    }
    const offers = nodesIn(item, 'offers')
    if (offers.length === 0 && !filled(item.review) && !filled(item.aggregateRating) && !reviewed.has(show(product['@id']))) {
      report('error', product, 'offers', 'Google exige offers, review o aggregateRating (si no hay precio público, usa Service o no lo marques)')
    }
    const merchant = offers.map(offer => checkOffer(offer, item)).some(Boolean)
    if (merchant) need(item, ['image'])
    want(item, offers.length > 0 ? ['image', 'description', 'brand'] : ['offers'])
    const codes = CODES.filter(field => filled(item[field]))
    for (const field of codes) if (field !== 'isbn' && !gtinOk(item[field])) report('error', item, field, `«${show(item[field])}» no es un código de barras válido`)
    if (merchant && codes.length === 0 && !filled(item.mpn)) report('warning', item, 'gtin', 'falta un identificador global (gtin, o mpn con brand) y Google lo recomienda')
    if (typeof item.sku === 'string' && /\s/.test(item.sku)) report('warning', item, 'sku', 'lleva espacios')
    checkReviews(product)
  }

  // --- Every type

  const checkAddress = (owner: Node, value: unknown): void => {
    if (isNode(value)) want(value, ['streetAddress', 'addressLocality', 'postalCode', 'addressCountry'], owner)
  }

  const checkPersonOrOrganization = (node: Node, field: string): void => {
    for (const by of all(node, field)) {
      if (!isNode(by)) report('warning', node, field, 'tiene que ser un elemento Person u Organization con name')
      else if (!filled(by.name)) report('error', node, field, 'falta su name')
    }
  }

  const google = (node: Node, parent: Node | undefined, field: string): void => {
    // Variants are checked from their group, which gives them what they lack.
    if (is(node, 'Product') && field !== 'hasVariant' && !variants.has(show(node['@id']))) checkProduct(node)
    else if (!is(node, 'Product') && (filled(node.aggregateRating) || filled(node.review))) {
      if (!is(node, ...REVIEWABLE)) report('error', node, filled(node.aggregateRating) ? 'aggregateRating' : 'review', `Google no admite valoraciones en ${typesOf(node).join(' / ')}`)
      else {
        checkReviews(node)
        if (is(node, 'Organization')) report('warning', node, filled(node.aggregateRating) ? 'aggregateRating' : 'review', 'las reseñas de un negocio en su propia web no dan estrellas en Google: enséñalas en la página, sin marcarlas')
      }
    }
    const alone = !RATING_FIELDS.includes(field) && !hung.has(show(node['@id']))
    if (is(node, 'Review', 'AggregateRating') && alone && !filled(node.itemReviewed)) report('error', node, 'itemReviewed', 'falta y Google lo exige')
    if (is(node, 'Review') && alone) checkReview(node)
    if (is(node, 'AggregateRating') && alone) checkScore(node, node)
    if (is(node, 'LocalBusiness')) {
      need(node, ['name', 'address'])
      for (const address of all(node, 'address')) checkAddress(node, address)
      if (parent === undefined) want(node, ['telephone', 'url', 'geo', 'openingHoursSpecification', 'priceRange', 'image'])
      for (const geo of nodesIn(node, 'geo').filter(filled)) {
        if (number(geo.latitude) === undefined || number(geo.longitude) === undefined) report('error', geo, 'latitude', 'latitud y longitud tienen que ser números', node)
        else if ([geo.latitude, geo.longitude].every(value => (show(value).split('.')[1] ?? '').length < 5)) report('warning', geo, 'latitude', 'Google pide al menos 5 decimales', node)
      }
      if (typeof node.priceRange === 'string' && node.priceRange.length >= 100) report('error', node, 'priceRange', 'Google exige menos de 100 caracteres')
    } else if (is(node, 'Organization') && parent === undefined) want(node, ['name', 'url', 'logo'])
    if (is(node, 'Organization')) {
      for (const policy of nodesIn(node, 'hasMerchantReturnPolicy')) checkReturns(policy, node, true)
      for (const service of nodesIn(node, 'hasShippingService')) {
        need(service, ['shippingConditions'], node)
        const periods = [...nodesIn(service, 'handlingTime')]
        for (const condition of nodesIn(service, 'shippingConditions')) {
          for (const rate of nodesIn(condition, 'shippingRate')) if (is(rate, 'MonetaryAmount')) checkMoney(rate, node)
          periods.push(...nodesIn(condition, 'transitTime'))
        }
        for (const period of periods) for (const duration of nodesIn(period, 'duration')) checkDays(duration, node)
      }
    }
    if (is(node, 'WebSite') && parent === undefined) {
      need(node, ['name', 'url'])
      if (typeof node.url === 'string' && URL.canParse(node.url) && new URL(node.url).origin !== site.options.origin) report('warning', node, 'url', `«${node.url}» no es el dominio de la compilación (${site.options.origin})`)
    }
    if (is(node, 'BreadcrumbList')) {
      const items = nodesIn(node, 'itemListElement')
      if (items.length === 0) need(node, ['itemListElement'])
      else if (items.length < 2) report('warning', node, 'itemListElement', 'Google pide al menos dos niveles: con uno, no lo marques')
      items.forEach((item, index) => {
        const target = resolve(item.item)
        if (!filled(item.name) && !(isNode(target) && filled(target.name))) report('error', item, 'name', `falta en el nivel ${index + 1}`)
        if (!filled(item.item) && index < items.length - 1) report('error', item, 'item', `falta en el nivel ${index + 1}`)
        if (number(item.position) !== index + 1) report('error', item, 'position', `tiene que ser ${index + 1} y es ${show(item.position)}`)
      })
    }
    if (is(node, 'Article') && !filled(node.itemReviewed)) {
      want(node, ['headline', 'image', 'datePublished', 'author'])
      checkPersonOrOrganization(node, 'author')
      for (const by of nodesIn(node, 'author')) if (filled(by.name) && !filled(by.url) && !filled(by.sameAs)) report('warning', by, 'url', 'falta en el autor (página o perfil) y Google lo recomienda', node)
      see(node, 'headline')
      zoned(node, ['datePublished', 'dateModified'], false)
      const [from, to] = [node.datePublished, node.dateModified]
      if (isDate(to) && isDate(from) && isBefore(to, from)) report('error', node, 'dateModified', 'es anterior a datePublished')
    }
    if (is(node, 'Event')) {
      need(node, ['name', 'startDate', 'location'])
      const places = all(node, 'location').filter(filled)
      const physical = places.filter(isNode).filter(place => !is(place, 'VirtualLocation'))
      if (places.length > 0 && physical.length === 0) report('error', node, 'location', 'tiene que ser un lugar físico (Place): Google ya no muestra eventos solo en línea')
      for (const place of physical) {
        need(place, ['address'], node)
        want(place, ['name'], node)
      }
      want(node, ['endDate', 'description', 'image', 'eventStatus', 'offers', 'organizer', 'performer'])
      oneOf(node, 'eventStatus', EVENT_STATUS)
      if (bare(node.eventStatus) === 'EventRescheduled') want(node, ['previousStartDate'])
      // Every field of the ticket is advice for Google, but a wrong value is wrong.
      for (const offer of nodesIn(node, 'offers')) {
        if (!filled(offer)) continue
        want(offer, ['price', 'priceCurrency', 'availability', 'url', 'validFrom'], node)
        if (filled(offer.price)) checkPrice(offer, 'price', offer.priceCurrency ?? 'EUR', node)
        oneOf(offer, 'availability', AVAILABILITY, node)
      }
      checkPersonOrOrganization(node, 'organizer')
      checkPersonOrOrganization(node, 'performer')
      see(node, 'name')
      zoned(node, ['startDate', 'endDate'], false)
      if (isDate(node.endDate) && isDate(node.startDate) && isBefore(node.endDate, node.startDate)) report('error', node, 'endDate', 'es anterior a startDate')
    }
    if (is(node, 'ImageObject')) want(node, ['contentUrl'])
    if (is(node, 'VideoObject')) {
      need(node, ['name', 'thumbnailUrl', 'uploadDate'])
      want(node, ['description', 'duration'])
      if (!filled(node.contentUrl) && !filled(node.embedUrl)) report('warning', node, 'contentUrl', 'falta (o embedUrl) y Google lo recomienda')
      if (node.duration !== undefined && !DURATION.test(show(node.duration))) report('error', node, 'duration', `«${show(node.duration)}» no es una duración ISO 8601 (PT1M54S)`)
      zoned(node, ['uploadDate'], true)
    }
    if (is(node, 'FAQPage')) {
      need(node, ['mainEntity'])
      for (const question of nodesIn(node, 'mainEntity')) {
        need(question, ['name', 'acceptedAnswer'])
        see(question, 'name')
        for (const answer of nodesIn(question, 'acceptedAnswer')) {
          need(answer, ['text'], question)
          if (typeof answer.text === 'string' && !visible(answer.text)) report('warning', answer, 'text', 'está marcado, pero no se ve en la página', question)
        }
      }
    }
    if (is(node, 'QAPage')) {
      need(node, ['mainEntity'])
      for (const question of nodesIn(node, 'mainEntity')) {
        need(question, ['name', 'answerCount'])
        if (number(question.answerCount) !== 0 && !filled(question.acceptedAnswer) && !filled(question.suggestedAnswer)) report('error', question, 'suggestedAnswer', 'falta (o acceptedAnswer) y Google lo exige')
      }
    }
    if (is(node, 'ProfilePage')) {
      need(node, ['mainEntity'])
      for (const who of nodesIn(node, 'mainEntity')) if (!filled(who.name) && !filled(who.alternateName)) need(who, ['name'], node)
    }
    if (is(node, 'SoftwareApplication')) {
      need(node, ['name', 'offers'])
      for (const offer of nodesIn(node, 'offers')) if (!is(offer, 'AggregateOffer') && !nodesIn(offer, 'priceSpecification').length) need(offer, ['price'], node)
      if (!filled(node.aggregateRating) && !filled(node.review)) report('error', node, 'aggregateRating', 'falta (o review) y Google lo exige')
      want(node, ['applicationCategory', 'operatingSystem'])
    }
    if (is(node, 'Recipe')) {
      need(node, ['name', 'image'])
      want(node, ['author', 'recipeIngredient', 'recipeInstructions', 'recipeYield', 'totalTime', 'description'])
    }
    // Only `courses` on a list page get a result, but the fields are the same.
    if (is(node, 'Course')) {
      need(node, ['name', 'description'])
      want(node, ['provider'])
    }
  }

  const reached = new Set<Node>()
  walk(roots, (node, parent, field) => {
    const whole = typeof node['@id'] === 'string' ? nodes.get(node['@id']) : node
    if (!isRef(node) && whole && !reached.has(whole) && !MENTIONS.has(field)) {
      reached.add(whole)
      google(whole, parent, field)
    }
    generic(node, parent, field)
  })
}

// ---- The site ---------------------------------------------------------------

export function auditSchema (pages: PageInfo[], options: AuditOptions, find: Site['find']): AuditResult {
  const issues: Issue[] = []
  const add = (issue: Issue): void => { issues.push(issue) }
  const parsed = pages.map(page => parseBlocks(page, add))
  const site: Site = { options, find, ids: new Map(), returns: false, shipping: false }
  for (const { page, roots, nodes } of parsed) {
    for (const id of nodes.keys()) if (!site.ids.has(id)) site.ids.set(id, page.path)
    walk(roots, node => {
      if (!is(node, 'Organization')) return
      if (filled(node.hasMerchantReturnPolicy)) site.returns = true
      if (filled(node.hasShippingService)) site.shipping = true
    })
  }
  // Google ignores the markup of a page it does not index.
  for (const item of parsed) {
    if (!isIndexable(item.page)) continue
    try { auditPage(item, site, add) } catch (error) {
      add({ level: 'error', page: item.page.path, key: 'JSON-LD', text: `datos estructurados que no se pueden revisar (${(error as Error).message})`, label: '' })
    }
  }

  const errors = issues.filter(issue => issue.level === 'error').map(issue => `${issue.page}: ${issue.key === 'JSON-LD' ? '' : `${issue.key}${issue.label ? ` de «${issue.label}»` : ''} `}${issue.text}`)
  // The same gap on fifty products is one decision: one line, with where it happens.
  const groups = new Map<string, Issue[]>()
  // Many `@id` of other pages in one property are one mistake of its template, not one per link.
  const from = (issue: Issue): string => [issue.page, issue.key, issue.label].join('|')
  const targets = new Map<string, Set<string>>()
  for (const issue of issues) if (issue.target) targets.set(from(issue), (targets.get(from(issue)) ?? new Set()).add(issue.target))
  for (const issue of issues) {
    if (issue.level === 'error' || (options.schemaOmit && Object.hasOwn(options.schemaOmit, issue.key))) continue
    const many = issue.target ? targets.get(from(issue))! : undefined
    const id = many && many.size > 1 ? `${issue.key}|${[...many].sort().join(' ')}` : `${issue.key}|${issue.text}`
    groups.set(id, [...(groups.get(id) ?? []), issue])
  }
  const warnings = [...groups.values()].map(group => {
    const { page, key, label } = group[0]!
    const elsewhere = [...new Set(group.flatMap(issue => issue.target ?? []))]
    const text = elsewhere.length < 2 ? group[0]!.text : `apunta a ${elsewhere.length} elementos definidos solo en otras páginas (${elsewhere.slice(0, 3).join(', ')}${elsewhere.length > 3 ? '…' : ''}): Google no une páginas, repite aquí sus datos`
    const others = [...new Set(group.map(issue => issue.page))].slice(1)
    const more = others.length === 0 ? '' : ` (también en ${others.slice(0, 4).join(', ')}${others.length > 4 ? ` y ${others.length - 4} páginas más` : ''})`
    return `${page}: ${key}${label ? ` de «${label}»` : ''} ${text}${more}`
  })
  const found = issues
    .filter(issue => issue.level === 'error' || !(options.schemaOmit && Object.hasOwn(options.schemaOmit, issue.key)))
    .map(({ level, page, key, text }) => ({ level, page, code: 'schema' as const, key, text }))
  return { errors: [...new Set(errors)], warnings, issues: found }
}

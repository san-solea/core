import { findSpec } from '../../server/forms/manifest.ts'
import type { FormSpec, Manifest } from '../../server/types.ts'
import type { CartItem, Catalog, CatalogProduct, PlaceRule, ShopEnv } from '../types.ts'
import { normalizeCart } from './catalog.ts'
import { formatMoney } from './money.ts'
import { compose } from './notice-mail.ts'
import type { Row } from './notice-mail.ts'
import { normalizePostalCode, resolveDestinationRule } from './totals.ts'

// The cart as a request for a quote. It is an ordinary form of the site (docs/forms.md) with a hidden field: the browser
// sends only products, quantities and place, and here they become lines with the names and prices of the catalog, and
// the reasons why the order cannot be bought directly. The panel starts the quote from what was stored.

export const QUOTE_REQUEST = 'commerce_quote'

const TEXT = {
  es: { cart: 'Carrito', subtotal: 'Productos', destination: 'Destino', weight: 'Peso', reasons: 'Por qué necesita presupuesto', reason: 'Motivo del presupuesto', panel: 'Preparar el presupuesto', open: 'Abrir en el panel', onRequest: 'A presupuesto', gone: 'Producto que ya no está a la venta', quoteOnly: 'Producto a presupuesto', place: 'Destino sin tarifa de envío', units: 'Demasiadas unidades para la tarifa de envío', heavy: 'Demasiado peso para la tarifa de envío', unweighed: 'Producto sin peso', carrier: 'El precio del envío lo da el transportista', none: 'Lo pide el comprador' },
  en: { cart: 'Cart', subtotal: 'Products', destination: 'Destination', weight: 'Weight', reasons: 'Why it needs a quote', reason: 'Quote reason', panel: 'Prepare the quote', open: 'Open in the panel', onRequest: 'On request', gone: 'Product no longer for sale', quoteOnly: 'Product on request', place: 'Destination without a shipping rate', units: 'Too many units for the shipping rate', heavy: 'Too heavy for the shipping rate', unweighed: 'Product without a weight', carrier: 'The carrier gives the shipping price', none: 'The buyer asks for it' }
}

interface Block { html: string, text: string }
interface Enriched { error?: string, fields?: Array<[string, string]>, owner?: Block, visitor?: Block, hide?: string[] }
interface RequestLine extends CartItem { product: CatalogProduct | null, name: string }

function readCart (value: unknown): { items: CartItem[], country: string, postalCode: string } | null {
  try {
    const cart = JSON.parse(String(value))
    const country = typeof cart.country === 'string' && /^[A-Z]{2}$/.test(cart.country) ? cart.country : ''
    const written = typeof cart.postalCode === 'string' && /^[\p{L}\d -]{1,16}$/u.test(cart.postalCode) ? cart.postalCode.trim().toUpperCase() : ''
    return { items: normalizeCart(cart.items), country, postalCode: country ? normalizePostalCode(country, written) ?? written : written }
  } catch {
    return null
  }
}

const kilos = (grams: number, language: string) => grams < 1000 ? `${grams} g` : `${String(Math.round(grams / 10) / 100).replace('.', language === 'en' ? '.' : ',')} kg`

// All the ones that apply, not only the first the payment would find.
function reasonsOf (catalog: Catalog, lines: RequestLine[], country: string, postalCode: string, t: typeof TEXT.es): string[] {
  const reasons: string[] = []
  for (const { product, name } of lines) if (!product) reasons.push(t.gone); else if (product.quote) reasons.push(`${t.quoteOnly}: ${name}`)
  const { destinations } = catalog.checkout.totalsPolicy
  let place: PlaceRule | null = null
  if (Object.hasOwn(destinations, country)) {
    const country_ = destinations[country]
    if (postalCode && country_.excludedPostalPrefixes.some(prefix => postalCode.startsWith(prefix))) reasons.push(`${t.place}: ${postalCode} (${country})`)
    else place = resolveDestinationRule(country_, country, postalCode).rule
  } else if (country) reasons.push(`${t.place}: ${country}`)
  if (place) {
    const { maxUnits, maxWeightGrams, weightTiers, carrier } = place.shipping
    const limit = weightTiers?.at(-1)!.maxWeightGrams ?? maxWeightGrams
    const known = lines.filter(line => line.product)
    if (maxUnits !== undefined && known.reduce((sum, line) => sum + line.quantity, 0) > maxUnits) reasons.push(t.units)
    const unweighed = known.filter(line => line.product!.weightGrams === null)
    if (limit !== undefined || carrier) {
      if (unweighed.length) reasons.push(`${t.unweighed}: ${unweighed.map(line => line.name).join(', ')}`)
      else if (limit !== undefined && known.reduce((sum, line) => sum + line.product!.weightGrams! * line.quantity, 0) > limit) reasons.push(t.heavy)
    }
    if (carrier && !reasons.length) reasons.push(t.carrier)
  }
  return reasons.length ? [...new Set(reasons)] : [t.none]
}

// For `createSiteWorker({ enrichers })`. The visitor's block says the same without weights nor reasons.
export function quoteRequestEnricher (catalog: Catalog) {
  return ({ spec, fields, site, submissionId }: { spec: FormSpec, fields: Array<[string, string]>, site: string, submissionId: string }): Enriched => {
    const cart = readCart(fields.find(([name]) => name === spec.enrich!.cart)?.[1])
    if (!cart) return { error: 'invalid_cart' }
    const language = spec.lang.startsWith('es') ? 'es' : 'en'
    const t = TEXT[language]
    const money = (minor: number) => formatMoney(minor, catalog.currency, catalog.minorUnit, language)
    const lines = cart.items.map((item): RequestLine => {
      const product = catalog.products.find(({ id, active }) => active && id === item.id) ?? null
      return { ...item, product, name: product ? product.names[spec.lang.slice(0, 2)] ?? product.names[catalog.defaultLocale] ?? Object.values(product.names)[0] : t.gone }
    })
    const price = ({ product, quantity }: RequestLine) => product?.priceMinor === null || !product ? t.onRequest : money(product.priceMinor * quantity)
    const subtotal = lines.reduce((sum, { product, quantity }) => sum + (product?.priceMinor ?? 0) * quantity, 0)
    const grams = lines.reduce((sum, { product, quantity }) => sum + (product?.weightGrams ?? 0) * quantity, 0)
    const place = [cart.country, cart.postalCode].filter(Boolean).join(' ')
    const reasons = reasonsOf(catalog, lines, cart.country, cart.postalCode, t)
    const rows = (reference: boolean): Row[] => [
      ...lines.map((line): Row => [`${line.quantity} × ${line.name}${reference && line.product ? ` (${line.product.sku})` : ''}`, price(line)]),
      ...(subtotal ? [[t.subtotal, money(subtotal)] as Row] : []),
      [t.destination, place]
    ]
    const panel = catalog.quotes ? `https://${site}/admin/orders/#quote=${submissionId}` : null
    const owner = compose('', [
      ...(panel ? [{ rows: [[t.panel, t.open, panel]] as Row[] }] : []),
      { title: t.cart, rows: [...rows(true), [t.weight, grams ? kilos(grams, language) : null]] },
      { title: t.reasons, rows: reasons.map((reason): Row => ['·', reason]) }
    ])
    const visitor = compose('', [{ rows: rows(false) }])
    // What is stored: to be read by people in the panel of the forms, and by `readRequest` in the one of the shop.
    const stored = [...lines.map(line => `${line.quantity} × ${line.name}${line.product ? ` (${line.product.sku})` : ''} · ${price(line)}`), ...(place ? [`${t.destination}: ${place}`] : [])].join('\n')
    return {
      fields: [...fields.map(([name, value]): [string, string] => [name, name === spec.enrich!.cart ? stored : value]), [t.reason, reasons.join('\n')]],
      owner: { html: owner.html, text: owner.text },
      visitor: { html: visitor.html, text: visitor.text },
      hide: [spec.enrich!.cart, t.reason]
    }
  }
}

export function readRequest (stored: string, catalog: Catalog) {
  const lines: Array<{ product_id: string | null, description: string, quantity: number, unit_minor: number }> = []
  let place: string[] = []
  for (const text of stored.split('\n')) {
    const [, quantity, name, sku] = text.match(/^(\d{1,3}) × (.*?)(?: \(([A-Z0-9_-]{3,64})\))? · [^·]*$/) ?? []
    if (quantity) {
      const product = catalog.products.find(entry => entry.sku === sku)
      lines.push({ product_id: product?.id ?? null, description: name, quantity: Number(quantity), unit_minor: product?.priceMinor ?? 0 })
    } else place = text.match(/^\p{L}+: ([A-Z]{2})(?: (.+))?$/u)?.slice(1) ?? place
  }
  return { lines, country: place[0] ?? '', postal_code: place[1] ?? '' }
}

// The requests of the last months that have no quote yet. `enrich.fields` says which box of the form is each thing.
const RECENT_DAYS = 180
export async function listRequests (db: D1Database, env: ShopEnv, catalog: Catalog, forms: Manifest) {
  const specs = Object.values(forms.specs).filter(spec => spec.enrich?.type === QUOTE_REQUEST)
  if (!specs.length || !env.FORMS_DB) return []
  const { results } = await env.FORMS_DB.prepare(`
    SELECT id, form_key, status, fields, created_at FROM forms_submissions
    WHERE created_at > ? AND substr(form_key, instr(form_key, '#') + 1) IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT 50
  `).bind(Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000, JSON.stringify(specs.map(spec => spec.id))).all<{ id: string, form_key: string, status: string, fields: string, created_at: number }>()
  if (!results.length) return []
  const { results: known } = await db.prepare('SELECT submission_id FROM quotes WHERE submission_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(results.map(row => row.id))).all<{ submission_id: string }>()
  return results.filter(row => !known.some(quote => quote.submission_id === row.id)).flatMap(row => {
    const [page, id] = row.form_key.split('#')
    const spec = findSpec(forms, page, id)
    if (spec?.enrich?.type !== QUOTE_REQUEST) return []
    const fields = JSON.parse(row.fields) as Array<[string, string]>
    const { cart, fields: names = {} } = spec.enrich
    const customer = Object.fromEntries(Object.entries(names).map(([key, name]) => [key, fields.find(([field]) => field === name)?.[1] ?? '']))
    // `review`: the filter of the forms took it for spam, and a person decides.
    return { id: row.id, review: row.status === 'review', created_at: Math.floor(row.created_at / 1000), language: spec.lang.startsWith('es') ? 'es' : 'en', customer, ...readRequest(fields.find(([name]) => name === cart)?.[1] ?? '', catalog), fields: fields.filter(([name]) => name !== cart) }
  })
}

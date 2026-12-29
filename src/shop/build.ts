import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import type { CarrierDefinition, ContactsDefinition, DriveFolderDefinition, InvoicesDefinition, NoticeTextDefinition, NoticesDefinition, QuotesDefinition, RecoveryDefinition, SellerDefinition, ShippingDefinition, ShopDefinition, Storefront, TaxDefinition, WeightTierDefinition, ZoneDefinition } from './index.ts'
import { assertCatalog } from './server/catalog.ts'
import { escapeHtml } from '../server/forms/render.ts'
import { LOCALES } from './server/messages.ts'
import { qrToPdf } from './qr.ts'
import { svgToPdf } from './svg-pdf.ts'
import { MAX_ORDER_MINOR, MAX_WEIGHT_GRAMS, PRODUCT_ID, SKU, VERSION } from './server/limits.ts'
import { SESSION_MAX_SECONDS, SESSION_MIN_SECONDS } from './server/stripe.ts'
import { TIME_ZONES } from './server/time-zones.ts'
import { POSTAL_CODE_FORMATS, assertTotalsPolicy, normalizePostalCode } from './server/totals.ts'
import type { CarrierConfig, Catalog, CatalogProduct, CheckoutField, ContactsConfig, DestinationRule, DriveFolder, InvoiceBranding, InvoiceSeries, InvoicesConfig, NoticeKind, NoticeText, NoticesConfig, PlaceRule, PostalZone, QuotesConfig, RecoveryConfig, Seller, ShippingRule, TaxRule, WeightTier } from './types.ts'

// Turns `src/shop.ts` and the product files into the catalog the Worker carries. It runs in the build, so a
// mistake stops the publication and says where it is; the Worker receives only checked data.

export interface ShopSource {
  shop: ShopDefinition
  products: Array<{ file: string, data: unknown }>
  origin: string
  defaultLocale: string
  // Folder of the project, for the logo of the invoices.
  root?: string
}

const FIELDS = ['id', 'sku', 'code', 'name', 'price', 'weightGrams', 'dimensionsCm', 'active', 'quoteOnly', 'stock', 'tax']
const CHECKOUT_FIELDS: CheckoutField[] = ['recipient_phone', 'delivery_notes']
const CODE = /^[\p{L}\p{N}][\p{L}\p{N} ._+/-]{0,39}$/u
const DEFAULT_SESSION_MINUTES = 120
// Six years, like the accounting records of the order.
const DEFAULT_RETENTION_DAYS = 2192

const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value)
const empty = (value: unknown) => value === undefined || value === null || value === ''

class ShopConfigError extends Error {}
const fail = (where: string, what: string): never => { throw new ShopConfigError(`sansolea: ${where}: ${what}`) }

// Exact: 19.99 is 1999, and 19.999 is a mistake, not a rounding.
export function toUnits (value: unknown, decimals: number, where: string, max = MAX_ORDER_MINOR): number {
  const text = String(value)
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+(\.\d+)?$/.test(text)) return fail(where, `«${text}» no es un número positivo (con punto para los decimales)`)
  const [whole, fraction = ''] = text.split('.')
  if (fraction.length > decimals) fail(where, `«${text}» tiene más de ${decimals} decimales`)
  const units = Number(BigInt(whole + fraction.padEnd(decimals, '0')))
  if (units > max) fail(where, `«${text}» es demasiado grande`)
  return units
}

function keys (value: unknown, allowed: string[], where: string): Record<string, any> {
  if (!object(value)) return fail(where, 'falta o no es un grupo de campos')
  const unknown = Object.keys(value).find(key => !allowed.includes(key))
  if (unknown) fail(where, `no conozco «${unknown}» (admite ${allowed.join(', ')})`)
  return value
}

function tax (value: TaxDefinition, where: string): TaxRule {
  keys(value, ['mode', 'ratePercent', 'removeIncludedPercent', 'note'], where)
  if (!['inclusive', 'exclusive', 'exempt'].includes(value.mode)) fail(`${where}.mode`, 'es inclusive, exclusive o exempt')
  if (value.mode === 'exempt' && value.ratePercent) fail(`${where}.ratePercent`, 'una zona exenta no lleva tipo')
  if (value.mode !== 'exempt' && value.ratePercent === undefined) fail(`${where}.ratePercent`, 'falta el tipo')
  if (value.mode !== 'exempt' && value.note !== undefined) fail(`${where}.note`, 'es el motivo de la exención: solo vale con exempt')
  if (value.mode === 'inclusive' && value.removeIncludedPercent !== undefined) fail(`${where}.removeIncludedPercent`, 'solo vale con exclusive o exempt')
  return {
    mode: value.mode,
    rateBps: value.mode === 'exempt' ? 0 : toUnits(value.ratePercent, 2, `${where}.ratePercent`, 10000),
    ...(value.removeIncludedPercent === undefined ? {} : { removeIncludedBps: toUnits(value.removeIncludedPercent, 2, `${where}.removeIncludedPercent`, 10000) }),
    ...(value.note === undefined ? {} : { note: text(value.note, 300, `${where}.note`) })
  }
}

function weightTiers (value: WeightTierDefinition[], minorUnit: number, where: string): WeightTier[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) fail(where, 'entre 1 y 20 tramos')
  const tiers = value.map((tier, index) => {
    const at = `${where}[${index}]`
    keys(tier, ['upToKg', 'amount'], at)
    return { maxWeightGrams: toUnits(tier.upToKg, 3, `${at}.upToKg`, MAX_WEIGHT_GRAMS), amountMinor: toUnits(tier.amount, minorUnit, `${at}.amount`) }
  })
  tiers.forEach((tier, index) => { if (tier.maxWeightGrams <= (tiers[index - 1]?.maxWeightGrams ?? 0)) fail(`${where}[${index}]`, 'van de menos a más peso') })
  return tiers
}

function shipping (value: ShippingDefinition, minorUnit: number, where: string): ShippingRule {
  keys(value, ['tax', 'amount', 'tiers', 'carrier', 'maxKg', 'maxUnits'], where)
  if ([value.amount, value.tiers, value.carrier].filter(entry => entry !== undefined).length !== 1) fail(where, 'lleva `amount` (un importe), `tiers` (tramos de peso) o `carrier` (el precio del transportista), uno de los tres')
  if (value.tiers && value.maxKg !== undefined) fail(`${where}.maxKg`, 'con tramos, el límite es el último tramo')
  const rule: ShippingRule = { tax: tax(value.tax, `${where}.tax`) }
  if (value.tiers) rule.weightTiers = weightTiers(value.tiers, minorUnit, `${where}.tiers`)
  else if (value.carrier) {
    const { surcharge = 0, fallback } = keys(value.carrier, ['surcharge', 'fallback'], `${where}.carrier`) as NonNullable<ShippingDefinition['carrier']>
    const at = `${where}.carrier.fallback`
    rule.carrier = {
      surchargeMinor: toUnits(surcharge, minorUnit, `${where}.carrier.surcharge`),
      ...(fallback === undefined ? {} : { fallbackTiers: Array.isArray(fallback) ? weightTiers(fallback, minorUnit, at) : [{ maxWeightGrams: MAX_WEIGHT_GRAMS, amountMinor: toUnits(fallback, minorUnit, at) }] })
    }
  } else rule.amountMinor = toUnits(value.amount, minorUnit, `${where}.amount`)
  if (value.maxKg !== undefined) rule.maxWeightGrams = toUnits(value.maxKg, 3, `${where}.maxKg`, MAX_WEIGHT_GRAMS)
  if (value.maxUnits !== undefined) {
    if (!Number.isInteger(value.maxUnits) || value.maxUnits < 1 || value.maxUnits > 100) fail(`${where}.maxUnits`, 'es un número entero entre 1 y 100')
    rule.maxUnits = value.maxUnits
  }
  return rule
}

function prefixes (value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length > 1000 || value.some(prefix => typeof prefix !== 'string' || !/^\d{1,5}$/.test(prefix))) return fail(where, "es una lista de comienzos de código postal entre comillas ('35', '07')")
  if (new Set(value).size !== value.length) fail(where, 'hay un prefijo repetido')
  return value
}

type Rated = { product: CatalogProduct, file: string, taxClass: string }

// The classes the products use, as rates of each one in this place. A product whose class has no rate here
// stops the build: selling it with the general one would be deciding a tax by accident.
function taxBySku (classes: Record<string, TaxDefinition> | undefined, rated: Rated[], where: string): { taxBySku?: Record<string, TaxRule> } {
  if (classes !== undefined && !object(classes)) fail(`${where}.taxClasses`, 'no es un grupo de campos')
  const rules = Object.fromEntries(Object.entries(classes ?? {}).map(([name, value]) => [name, tax(value, `${where}.taxClasses.${name}`)]))
  for (const { file, taxClass } of rated) if (!Object.hasOwn(rules, taxClass)) fail(file, `tax: «${taxClass}» no tiene tipo en src/shop.ts, ${where}.taxClasses`)
  return rated.length ? { taxBySku: Object.fromEntries(rated.map(({ product, taxClass }) => [product.sku, rules[taxClass]])) } : {}
}

function compileProduct ({ file, data }: { file: string, data: unknown }, minorUnit: number, defaultLocale: string): { product: CatalogProduct, taxClass: string } {
  if (!object(data)) return fail(file, 'no tiene campos al principio (entre dos líneas ---)')
  const at = (field: string) => `${file}: ${field}`
  if (typeof data.id !== 'string' || !PRODUCT_ID.test(data.id)) fail(at('id'), 'falta o no es un UUID. Se crea una vez (`uuidgen`) y no cambia nunca')
  if (typeof data.sku !== 'string' || !SKU.test(data.sku)) fail(at('sku'), 'falta o no vale: de 3 a 64 letras mayúsculas, cifras, guiones y guiones bajos')
  for (const flag of ['active', 'quoteOnly']) if (!empty(data[flag]) && typeof data[flag] !== 'boolean') fail(at(flag), 'es true o false')
  const names = typeof data.name === 'string' ? { [defaultLocale]: data.name } : data.name
  if (!object(names) || !Object.keys(names).length || Object.values(names).some(name => typeof name !== 'string' || !name.trim() || name.length > 200)) fail(at('name'), 'falta, está vacío o pasa de 200 letras')
  const quote = data.quoteOnly === true
  if (quote && !empty(data.price)) fail(at('price'), 'un producto solo a presupuesto no lleva precio')
  if (!quote && empty(data.price)) fail(at('price'), 'falta el precio')
  if (!empty(data.code) && !CODE.test(String(data.code))) fail(at('code'), 'hasta 40 letras, cifras, espacios y . _ + / -')
  if (!empty(data.weightGrams) && (!Number.isInteger(data.weightGrams) || data.weightGrams < 1 || data.weightGrams > MAX_WEIGHT_GRAMS)) fail(at('weightGrams'), 'gramos con el embalaje, sin decimales')
  if (!empty(data.stock) && (!Number.isInteger(data.stock) || data.stock < 0 || data.stock > 1000000)) fail(at('stock'), 'unidades, sin decimales')
  if (!empty(data.dimensionsCm) && (!Array.isArray(data.dimensionsCm) || data.dimensionsCm.length !== 3 || data.dimensionsCm.some(value => typeof value !== 'number' || value <= 0 || value > 1000))) fail(at('dimensionsCm'), 'son tres medidas en centímetros: [43, 33, 15]')
  if (!empty(data.tax) && typeof data.tax !== 'string') fail(at('tax'), 'es el nombre de una clase de `taxClasses` (src/shop.ts)')
  return {
    taxClass: empty(data.tax) ? '' : data.tax,
    product: {
      id: data.id.toLowerCase(),
      sku: data.sku,
      ...(empty(data.code) ? {} : { code: String(data.code) }),
      active: data.active !== false,
      quote,
      priceMinor: quote ? null : toUnits(data.price, minorUnit, at('price')),
      weightGrams: empty(data.weightGrams) ? null : data.weightGrams,
      ...(empty(data.dimensionsCm) ? {} : { dimensionsCm: data.dimensionsCm }),
      ...(empty(data.stock) ? {} : { stock: data.stock }),
      names: Object.fromEntries(Object.entries(names as Record<string, string>).map(([locale, name]) => [locale, name.trim()]))
    }
  }
}

// Author texts of the mails: paragraphs, bold and links. Escaped here, so the Worker only fills the names.
function noticeText (source: string): NoticeText {
  const LINK = /\[([^\]\n]{1,200})\]\(((?:https?:\/\/|mailto:)[^)\s"]{1,500})\)/g
  const line = (value: string) => escapeHtml(value).replace(LINK, '<a href="$2">$1</a>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  return {
    text: source.trim().replace(LINK, '$1 ($2)').replace(/\*\*([^*\n]+)\*\*/g, '$1'),
    html: source.trim().split(/\n\s*\n/).map(block => `<p>${block.split('\n').map(line).join('<br>')}</p>`).join('')
  }
}

function localized (value: NoticeTextDefinition, max: number, where: string): Record<string, string> {
  const entries = typeof value === 'string' ? [['*', value]] : object(value) ? Object.entries(value) : []
  if (!entries.length || entries.some(([language, text]) => (language !== '*' && !LOCALES.includes(language)) || typeof text !== 'string' || !text.trim() || text.length > max)) {
    fail(where, `es un texto de hasta ${max} letras, o uno por idioma (${LOCALES.join(', ')})`)
  }
  return Object.fromEntries(entries)
}

const NOTICE_KINDS: NoticeKind[] = ['paid', 'shipped', 'refunded']

function notices (value: NoticesDefinition | undefined, where: string): NoticesConfig {
  const source = keys(value ?? {}, ['merchant', 'language', 'buyer', 'senderName', 'texts'], where) as NoticesDefinition
  const merchant = source.merchant ?? 'full'
  if (!['full', 'summary', 'none'].includes(merchant)) fail(`${where}.merchant`, 'es full, summary o none')
  const language = source.language ?? 'es'
  if (!['es', 'en'].includes(language)) fail(`${where}.language`, 'es es o en')
  const chosen = typeof source.buyer === 'object' ? keys(source.buyer, NOTICE_KINDS, `${where}.buyer`) : {}
  if (Object.values(chosen).some(flag => typeof flag !== 'boolean') || !['undefined', 'boolean', 'object'].includes(typeof source.buyer)) fail(`${where}.buyer`, `es true, false o { ${NOTICE_KINDS.map(kind => `${kind}: true`).join(', ')} }`)
  if (source.senderName !== undefined && (typeof source.senderName !== 'string' || !/^[^\p{Cc}"<>\\]{1,80}$/u.test(source.senderName))) fail(`${where}.senderName`, 'hasta 80 letras, sin comillas ni < >')
  const texts = Object.fromEntries(Object.entries(keys(source.texts ?? {}, NOTICE_KINDS, `${where}.texts`)).map(([kind, parts]) => {
    const at = `${where}.texts.${kind}`
    keys(parts, ['subject', 'intro', 'outro'], at)
    return [kind, Object.fromEntries(Object.entries(parts as Record<string, NoticeTextDefinition>).map(([part, text]) => part === 'subject'
      ? [part, localized(text, 150, `${at}.${part}`)]
      : [part, Object.fromEntries(Object.entries(localized(text, 2000, `${at}.${part}`)).map(([language, own]) => [language, noticeText(own)]))]))]
  }))
  return {
    merchant,
    language,
    buyer: Object.fromEntries(NOTICE_KINDS.map(kind => [kind, source.buyer !== false && chosen[kind] !== false])) as NoticesConfig['buyer'],
    ...(source.senderName ? { senderName: source.senderName } : {}),
    ...(Object.keys(texts).length ? { texts } : {})
  }
}

const text = (value: unknown, max: number, where: string): string => typeof value === 'string' && value.trim() && value.length <= max && !/[\p{Cc}]/u.test(value) ? value.trim() : fail(where, `es un texto de hasta ${max} letras, en una línea`)

function sellerOf (value: SellerDefinition | undefined, where: string): Seller | undefined {
  if (value === undefined) return undefined
  keys(value, ['name', 'taxId', 'address', 'email', 'phone'], where)
  if (!Array.isArray(value.address) || !value.address.length || value.address.length > 4) fail(`${where}.address`, 'es una lista de una a cuatro líneas')
  return {
    name: text(value.name, 120, `${where}.name`),
    taxId: text(value.taxId, 40, `${where}.taxId`),
    address: value.address.map((line, index) => text(line, 120, `${where}.address[${index}]`)),
    ...(value.email === undefined ? {} : { email: text(value.email, 120, `${where}.email`) }),
    ...(value.phone === undefined ? {} : { phone: text(value.phone, 40, `${where}.phone`) })
  }
}

const SERIES: Array<keyof InvoiceSeries> = ['simplified', 'simplifiedCredit', 'full', 'fullCredit']

function folder (value: DriveFolderDefinition | undefined, where: string): DriveFolder | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') return { name: text(value, 80, where) }
  keys(value, ['id'], where)
  return typeof value.id === 'string' && /^[\w-]{10,100}$/.test(value.id) ? { id: value.id } : fail(`${where}.id`, 'es el identificador que sale al final de la dirección de la carpeta')
}

function branding (value: Pick<InvoicesDefinition, 'logo' | 'qr'>, origin: string, root: string, where: string): InvoiceBranding {
  const result: InvoiceBranding = {}
  if (value.logo !== undefined) {
    const file = typeof value.logo === 'string' && /\.svg$/i.test(value.logo) ? resolve(root, value.logo) : fail(`${where}.logo`, 'es la ruta de un SVG del proyecto')
    if (relative(root, file).startsWith('..') || !existsSync(file)) fail(`${where}.logo`, `no existe «${value.logo}»`)
    try {
      result.logo = svgToPdf(readFileSync(file, 'utf8'))
    } catch (error) {
      fail(`${where}.logo`, `ese SVG no se puede imprimir (${(error as Error).message}): solo formas y colores planos, sin texto, clases, degradados ni transparencias`)
    }
  }
  if (value.qr) {
    const address = value.qr === true ? origin : value.qr
    if (typeof address !== 'string' || !/^https:\/\/[^\s]{1,200}$/.test(address)) return fail(`${where}.qr`, 'es true o una dirección https')
    result.qr = qrToPdf(address)
  }
  return result
}

// Only what the project says: neither the series nor the notes about taxes have a value of the engine.
function invoicesOf (value: InvoicesDefinition | undefined, { countries, origin, root }: { countries: string[], origin: string, root: string }, where: string): InvoicesConfig | undefined {
  const source = keys(value ?? {}, ['issuer', 'series', 'yearly', 'digits', 'start', 'language', 'timezone', 'itemLabel', 'shippingLabel', 'paymentText', 'exemptNote', 'footer', 'logo', 'qr', 'buyer', 'drive', 'advisor'], where) as InvoicesDefinition
  if (!['own', 'none', undefined].includes(source.issuer)) fail(`${where}.issuer`, 'es own (las emite la tienda) o none (se hacen con otro programa)')
  if (source.issuer !== 'own') return undefined
  const series = keys(source.series, SERIES, `${where}.series`) as InvoiceSeries
  for (const kind of SERIES) if (typeof series[kind] !== 'string' || !/^[A-Za-z0-9]{1,12}$/.test(series[kind])) fail(`${where}.series.${kind}`, 'falta o no vale: de 1 a 12 letras y cifras')
  if (new Set(SERIES.map(kind => series[kind].toUpperCase())).size !== SERIES.length) fail(`${where}.series`, 'cada clase lleva la suya: hay dos iguales')
  if (source.yearly !== undefined && typeof source.yearly !== 'boolean') fail(`${where}.yearly`, 'es true o false')
  const { digits = 4, start = 1, language = 'es', timezone = 'Europe/Madrid', buyer = 'always' } = source
  if (!Number.isInteger(digits) || digits < 1 || digits > 8) fail(`${where}.digits`, 'entre 1 y 8')
  if (!Number.isInteger(start) || start < 1 || start > 999_999_999) fail(`${where}.start`, 'es un número entero, de 1 en adelante')
  if (!['es', 'en'].includes(language)) fail(`${where}.language`, 'es es o en')
  if (!TIME_ZONES.includes(timezone)) fail(`${where}.timezone`, `admite ${TIME_ZONES.join(', ')}`)
  if (!['always', 'requested', 'full', 'never'].includes(buyer)) fail(`${where}.buyer`, 'es always, requested, full o never')
  const names = new Intl.DisplayNames([language], { type: 'region' })
  const drive = folder(source.drive, `${where}.drive`)
  const advisor = folder(source.advisor, `${where}.advisor`)
  if (drive && JSON.stringify(drive) === JSON.stringify(advisor)) fail(`${where}.advisor`, 'es la misma carpeta que drive')
  return {
    language,
    timezone,
    series: Object.fromEntries(SERIES.map(kind => [kind, series[kind]])) as InvoiceSeries,
    yearly: source.yearly !== false,
    digits,
    start,
    itemLabel: source.itemLabel === undefined ? '{name}' : text(source.itemLabel, 120, `${where}.itemLabel`),
    ...(source.shippingLabel === undefined ? {} : { shippingLabel: text(source.shippingLabel, 60, `${where}.shippingLabel`) }),
    ...(source.paymentText === undefined ? {} : { paymentText: source.paymentText === false ? null : text(source.paymentText, 120, `${where}.paymentText`) }),
    ...(source.exemptNote === undefined ? {} : { exemptNote: text(source.exemptNote, 300, `${where}.exemptNote`) }),
    ...(source.footer === undefined ? {} : { footer: text(source.footer, 600, `${where}.footer`) }),
    countries: Object.fromEntries(countries.map(country => [country, names.of(country)!])),
    buyer,
    ...(drive ? { drive } : {}),
    ...(advisor ? { advisor } : {}),
    ...branding(source, origin, root, where)
  }
}

// The last two digits are a checksum: a wrong letter would send the money of the buyers to nobody.
function ibanOf (value: unknown, where: string): string {
  const iban = typeof value === 'string' ? value.replace(/\s/g, '').toUpperCase() : ''
  const digits = `${iban.slice(4)}${iban.slice(0, 4)}`.replace(/[A-Z]/g, letter => String(letter.charCodeAt(0) - 55))
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) || BigInt(digits) % 97n !== 1n) fail(where, 'no es un IBAN correcto: revisa las cifras')
  return iban.replace(/(.{4})(?=.)/g, '$1 ')
}

function quotesOf (value: QuotesDefinition | undefined, { seller, invoices, destinations, terms, origin, root }: { seller?: Seller, invoices?: InvoicesConfig, destinations: Record<string, DestinationRule>, terms: boolean, origin: string, root: string }, where: string): QuotesConfig | undefined {
  if (value === undefined) return undefined
  keys(value, ['validityDays', 'transfer', 'termsPath', 'note', 'exemptNotes', 'language', 'timezone', 'shippingLabel', 'logo', 'qr'], where)
  if (!seller) return fail('src/shop.ts: seller', 'falta: es quien firma los presupuestos')
  const { validityDays = 15, language = invoices?.language ?? 'es', timezone = invoices?.timezone ?? 'Europe/Madrid', shippingLabel = invoices?.shippingLabel, transfer } = value
  if (!Number.isInteger(validityDays) || validityDays < 1 || validityDays > 90) fail(`${where}.validityDays`, 'entre 1 y 90')
  if (!['es', 'en'].includes(language)) fail(`${where}.language`, 'es es o en')
  if (!TIME_ZONES.includes(timezone)) fail(`${where}.timezone`, `admite ${TIME_ZONES.join(', ')}`)
  if (value.termsPath === undefined ? terms : !/^\/(?:[\w-]+\/)*$/.test(value.termsPath)) fail(`${where}.termsPath`, 'es la página de las condiciones de compra, entre barras (/condiciones/): quien paga un presupuesto también las acepta')
  if (value.exemptNotes !== undefined && !Array.isArray(value.exemptNotes)) fail(`${where}.exemptNotes`, 'es una lista de textos')
  if (transfer !== undefined) keys(transfer, ['iban', 'holder', 'paymentText'], `${where}.transfer`)
  // The reasons the shop already has, so the panel offers them.
  const known = Object.values(destinations).flatMap(rule => [rule, ...rule.zones ?? []]).flatMap(rule => [rule.tax.note, rule.businessNote])
  return {
    language,
    timezone,
    validityDays,
    ...(transfer
      ? {
          transfer: {
            iban: ibanOf(transfer.iban, `${where}.transfer.iban`),
            holder: transfer.holder === undefined ? seller.name : text(transfer.holder, 120, `${where}.transfer.holder`),
            ...(transfer.paymentText === undefined ? {} : { paymentText: text(transfer.paymentText, 120, `${where}.transfer.paymentText`) })
          }
        }
      : {}),
    ...(shippingLabel === undefined ? {} : { shippingLabel: text(shippingLabel, 60, `${where}.shippingLabel`) }),
    ...(value.note === undefined ? {} : { note: text(value.note, 600, `${where}.note`) }),
    exemptNotes: [...new Set([...(value.exemptNotes ?? []).map((note, index) => text(note, 300, `${where}.exemptNotes[${index}]`)), ...known, invoices?.exemptNote].filter((note): note is string => Boolean(note)))],
    ...(value.termsPath === undefined ? {} : { termsPath: value.termsPath }),
    // The same as the invoices unless it says another; not stored twice.
    ...branding(value, origin, root, where)
  }
}

const consent = (value: unknown, where: string): string => typeof value === 'string' && VERSION.test(value) ? value : fail(`${where}.consentVersion`, 'falta: es la versión del texto que acepta el comprador (letras, cifras, punto y guiones)')

function recoveryOf (value: RecoveryDefinition | undefined, where: string): RecoveryConfig | undefined {
  if (value === undefined) return undefined
  keys(value, ['consentVersion', 'delayMinutes'], where)
  const { delayMinutes = 60 } = value
  if (!Number.isInteger(delayMinutes) || delayMinutes < 0 || delayMinutes > 7 * 24 * 60) fail(`${where}.delayMinutes`, 'entre 0 y 10080 (una semana)')
  return { consentVersion: consent(value.consentVersion, where), delaySeconds: delayMinutes * 60 }
}

function contactsOf (value: ContactsDefinition | undefined, where: string): ContactsConfig | undefined {
  if (value === undefined) return undefined
  keys(value, ['consentVersion', 'brevoListId'], where)
  if (value.brevoListId !== undefined && (!Number.isInteger(value.brevoListId) || value.brevoListId < 1)) fail(`${where}.brevoListId`, 'es el número de la lista de Brevo')
  return { consentVersion: consent(value.consentVersion, where), ...(value.brevoListId ? { brevoListId: value.brevoListId } : {}) }
}

const PLACE_KEYS = ['tax', 'shipping', 'taxClasses', 'business', 'idDocument']

// What a country and a zone have in common.
function place (value: Omit<ZoneDefinition, 'name' | 'postalPrefixes'>, rated: Rated[], minorUnit: number, where: string): PlaceRule {
  if (value.idDocument !== undefined && typeof value.idDocument !== 'boolean') fail(`${where}.idDocument`, 'es true o false')
  if (value.business !== undefined) keys(value.business, ['exemptNote'], `${where}.business`)
  return {
    tax: tax(value.tax, `${where}.tax`),
    shipping: shipping(value.shipping, minorUnit, `${where}.shipping`),
    ...taxBySku(value.taxClasses, rated, where),
    ...(value.business ? { businessNote: text(value.business.exemptNote, 300, `${where}.business.exemptNote`) } : {}),
    ...(value.idDocument ? { idDocument: true as const } : {})
  }
}

function carrierOf (value: CarrierDefinition | undefined, where: string): CarrierConfig | undefined {
  if (value === undefined) return undefined
  keys(value, ['provider', 'company', 'dropOff', 'from', 'boxCm'], where)
  if (value.provider !== 'packlink') fail(`${where}.provider`, 'admite packlink')
  if (value.dropOff !== undefined && typeof value.dropOff !== 'boolean') fail(`${where}.dropOff`, 'es true o false')
  keys(value.from, ['country', 'postalCode'], `${where}.from`)
  const postalCode = normalizePostalCode(value.from.country, value.from.postalCode) ?? fail(`${where}.from`, "es el país y el código postal de donde salen los paquetes ({ country: 'ES', postalCode: '28001' })")
  if (!Array.isArray(value.boxCm) || value.boxCm.length !== 3 || value.boxCm.some(side => typeof side !== 'number' || !(side > 0 && side <= 300))) fail(`${where}.boxCm`, 'son largo, ancho y alto en centímetros: [40, 30, 15]')
  return { provider: value.provider, company: text(value.company, 60, `${where}.company`), dropOff: value.dropOff !== false, from: { country: value.from.country, postalCode }, boxCm: [...value.boxCm] }
}

// Currencies Stripe charges without decimals. With three, or written one way and charged another (ISK, UGX, MGA), the
// amount would be wrong.
const STRIPE_WHOLE = ['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']
const SHOP_KEYS = ['currency', 'version', 'legalVersion', 'terms', 'country', 'destinations', 'carrier', 'euSalesLimit', 'faceInvoices', 'sessionMinutes', 'deliveryRetentionDays', 'taxId', 'phone', 'fields', 'returnPath', 'notices', 'documents', 'seller', 'invoices', 'quotes', 'recovery', 'contacts', 'products']

export function compileShop ({ shop, products: files, origin, defaultLocale, root = '.' }: ShopSource): Catalog {
  const at = (field: string) => `src/shop.ts: ${field}`
  keys(shop, SHOP_KEYS, 'src/shop.ts')
  if (typeof shop.currency !== 'string' || !/^[a-z]{3}$/.test(shop.currency)) fail(at('currency'), "es el código de la moneda en minúsculas ('eur')")
  for (const field of ['version', 'legalVersion'] as const) if (typeof shop[field] !== 'string' || !VERSION.test(shop[field])) fail(at(field), 'falta o tiene caracteres que no valen (letras, cifras, punto y guiones)')
  for (const flag of ['terms', 'taxId', 'phone', 'documents', 'faceInvoices'] as const) if (shop[flag] !== undefined && typeof shop[flag] !== 'boolean') fail(at(flag), 'es true o false')
  const minorUnit = new Intl.NumberFormat('en', { style: 'currency', currency: shop.currency }).resolvedOptions().maximumFractionDigits ?? 2
  if (minorUnit !== (STRIPE_WHOLE.includes(shop.currency) ? 0 : 2)) fail(at('currency'), 'Stripe cuenta los decimales de esta moneda de otra forma, y se cobraría mal')
  const minutes = shop.sessionMinutes ?? DEFAULT_SESSION_MINUTES
  if (!Number.isInteger(minutes) || minutes * 60 < SESSION_MIN_SECONDS || minutes * 60 > SESSION_MAX_SECONDS) fail(at('sessionMinutes'), 'entre 30 y 1440')
  const retention = shop.deliveryRetentionDays ?? DEFAULT_RETENTION_DAYS
  if (!Number.isInteger(retention) || retention < 30 || retention > 3650) fail(at('deliveryRetentionDays'), 'entre 30 y 3650')
  const fields = shop.fields ?? []
  if (!Array.isArray(fields) || fields.some(field => !CHECKOUT_FIELDS.includes(field)) || new Set(fields).size !== fields.length) fail(at('fields'), `admite ${CHECKOUT_FIELDS.join(' y ')}`)
  const returnPath = shop.returnPath ?? '/'
  if (!/^\/(?:[\w-]+\/)*$/.test(returnPath)) fail(at('returnPath'), 'es una ruta de la web entre barras (/gracias/)')

  const compiled = files.map(file => ({ file: file.file, ...compileProduct(file, minorUnit, defaultLocale) }))
  for (const field of ['id', 'sku'] as const) {
    const seen = new Map<string, string>()
    for (const { file, product } of compiled) {
      const other = seen.get(product[field])
      if (other) fail(file, `${field}: repetido, ya lo usa ${other}`)
      seen.set(product[field], file)
    }
  }
  const rated = compiled.filter(entry => entry.taxClass)

  if (!object(shop.destinations) || !Object.keys(shop.destinations).length) fail(at('destinations'), 'falta al menos un país')
  const destinations = Object.fromEntries(Object.entries(shop.destinations).map(([country, value]): [string, DestinationRule] => {
    const where = at(`destinations.${country}`)
    if (!Object.hasOwn(POSTAL_CODE_FORMATS, country)) fail(where, `no se puede vender a este país: ${Object.keys(POSTAL_CODE_FORMATS).join(', ')}`)
    keys(value, [...PLACE_KEYS, 'excludedPostalPrefixes', 'zones'], where)
    const excluded = prefixes(value.excludedPostalPrefixes ?? [], `${where}.excludedPostalPrefixes`)
    if (value.zones !== undefined && !Array.isArray(value.zones)) fail(`${where}.zones`, 'es una lista')
    const taken = new Map<string, string>(excluded.map(prefix => [prefix, 'excludedPostalPrefixes']))
    const zones = (value.zones ?? []).map((zone, index): PostalZone => {
      const here = `${where}.zones[${index}]`
      keys(zone, ['name', 'postalPrefixes', ...PLACE_KEYS], here)
      if (typeof zone.name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(zone.name)) fail(`${here}.name`, 'minúsculas, cifras y guiones')
      const own = prefixes(zone.postalPrefixes, `${here}.postalPrefixes`)
      if (!own.length) fail(`${here}.postalPrefixes`, 'falta al menos uno')
      for (const prefix of own) {
        const other = [...taken].find(([used, by]) => prefix.startsWith(used) || (by !== 'excludedPostalPrefixes' && used.startsWith(prefix)))
        if (other) fail(`${here}.postalPrefixes`, `«${prefix}» choca con «${other[0]}» de ${other[1]}: un código postal tendría dos precios`)
      }
      for (const prefix of own) taken.set(prefix, zone.name)
      return { name: zone.name, postalPrefixes: own, ...place(zone, rated, minorUnit, here) }
    })
    return [country, {
      ...place(value, rated, minorUnit, where),
      excludedPostalPrefixes: excluded,
      ...(zones.length ? { zones } : {})
    }]
  }))
  const totalsPolicy = { schemaVersion: 2 as const, version: shop.version, currency: shop.currency, minorUnit, destinations }
  try { assertTotalsPolicy(totalsPolicy) } catch { fail(at('destinations'), 'hay una regla que no se puede calcular') }

  const seller = sellerOf(shop.seller, at('seller'))
  const { country } = shop
  if (country !== undefined && !Object.hasOwn(POSTAL_CODE_FORMATS, country)) fail(at('country'), `es el país donde está dada de alta la tienda: ${Object.keys(POSTAL_CODE_FORMATS).join(', ')}`)
  const carrier = carrierOf(shop.carrier, at('carrier'))
  for (const [code, rule] of Object.entries(destinations)) {
    for (const own of [rule, ...rule.zones ?? []]) {
      const where = at(`destinations.${code}${'name' in own ? ` (${own.name})` : ''}`)
      if (own.shipping.carrier && !carrier) fail(where, 'el envío lo calcula un transportista, y falta decir cuál en `carrier`')
      if (own.shipping.carrier && shop.currency !== 'eur') fail(where, 'el transportista solo da precios en euros')
      if (!own.businessNote) continue
      if (!country || !seller || shop.taxId !== true) fail(`${where}.business`, 'necesita `country`, `seller` y `taxId: true`: VIES pregunta quién consulta, y el carrito tiene que pedir el NIF')
      if (code === country) fail(`${where}.business`, 'es para las ventas a otros países de la UE')
    }
  }
  if (shop.euSalesLimit !== undefined && !country) fail(at('euSalesLimit'), 'necesita `country`')
  const invoices = invoicesOf(shop.invoices, { countries: Object.keys(destinations), origin, root }, at('invoices'))
  if (invoices && !seller) fail(at('seller'), 'falta: es quien firma las facturas')
  const quotes = quotesOf(shop.quotes, { seller, invoices, destinations, terms: shop.terms !== false, origin, root }, at('quotes'))
  const recovery = recoveryOf(shop.recovery, at('recovery'))
  const contacts = contactsOf(shop.contacts, at('contacts'))

  const products = compiled.map(entry => entry.product).sort((a, b) => a.id < b.id ? -1 : 1)
  const tracked = products.filter(product => product.active && product.stock !== undefined).length
  const content = {
    schemaVersion: 2 as const,
    origin,
    currency: shop.currency,
    minorUnit,
    stockMode: tracked === 0 ? 'made_to_order' as const : tracked === products.filter(product => product.active).length ? 'finite' as const : 'mixed' as const,
    defaultLocale,
    returnPath,
    checkout: {
      legalVersion: shop.legalVersion,
      termsRequired: shop.terms !== false,
      sessionSeconds: minutes * 60,
      deliveryRetentionDays: retention,
      taxId: shop.taxId === true,
      phoneRequired: shop.phone === true,
      fields,
      totalsPolicy
    },
    notices: notices(shop.notices, at('notices')),
    documents: shop.documents === true,
    ...(country ? { country } : {}),
    ...(carrier ? { carrier } : {}),
    ...(shop.euSalesLimit === undefined ? {} : { euSalesLimitMinor: toUnits(shop.euSalesLimit, minorUnit, at('euSalesLimit')) || fail(at('euSalesLimit'), 'es un importe mayor que cero') }),
    ...(shop.faceInvoices ? { faceInvoices: true as const } : {}),
    ...(seller ? { seller } : {}),
    ...(invoices ? { invoices } : {}),
    ...(quotes ? { quotes } : {}),
    ...(recovery ? { recovery } : {}),
    ...(contacts ? { contacts } : {}),
    products
  }
  return assertCatalog({ ...content, release: createHash('sha256').update(JSON.stringify(content)).digest('hex') })
}

// What the pages of the site receive: only products for sale, and nothing the buyer should not see.
export function storefrontOf (catalog: Catalog): Storefront {
  return {
    currency: catalog.currency,
    minorUnit: catalog.minorUnit,
    defaultLocale: catalog.defaultLocale,
    countries: Object.keys(catalog.checkout.totalsPolicy.destinations),
    termsRequired: catalog.checkout.termsRequired,
    invoiceOnRequest: catalog.invoices?.buyer === 'requested',
    taxId: catalog.checkout.taxId,
    businessCountries: Object.entries(catalog.checkout.totalsPolicy.destinations).filter(([, rule]) => rule.businessNote || rule.zones?.some(zone => zone.businessNote)).map(([country]) => country),
    faceInvoices: catalog.faceInvoices === true,
    quotes: catalog.quotes !== undefined,
    recovery: catalog.recovery !== undefined,
    promotions: catalog.contacts !== undefined,
    legalVersion: catalog.checkout.legalVersion,
    products: catalog.products.filter(product => product.active).map(({ id, sku, names, priceMinor, quote }) => ({ id, sku, names, priceMinor, quote }))
  }
}

export function productFiles (dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.md') && !/(^|[\\/])_/.test(file)).sort().map(file => join(dir, file))
}

function frontMatter (file: string, name: string): unknown {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(readFileSync(file, 'utf8'))?.[1]
  if (block === undefined) return fail(name, 'no tiene campos al principio (entre dos líneas ---)')
  try {
    const data: unknown = parse(block)
    // The page's own fields (image, description…) are the collection's business.
    return object(data) ? Object.fromEntries(Object.entries(data).filter(([key]) => FIELDS.includes(key))) : data
  } catch (error) {
    return fail(name, `YAML no válido: ${(error as Error).message.split('\n')[0]}`)
  }
}

export interface LoadedShop { catalog: Catalog, files: string[] }

// Reads the project. `src/shop.ts` is loaded by Node itself, which understands its types; the date of the
// file in the address makes the development server see the changes.
export async function loadShop (root: string, file: string, options: { origin: string, defaultLocale: string }): Promise<LoadedShop> {
  const source = resolve(root, file)
  if (!existsSync(source)) fail(file, 'no existe (opción `shop` de astro.config)')
  const { default: shop } = await import(`${pathToFileURL(source).href}?v=${statSync(source).mtimeMs}`) as { default: ShopDefinition }
  if (!object(shop)) fail(file, 'falta `export default defineShop({ … })`')
  const dir = resolve(root, shop.products ?? 'src/content/products')
  const files = productFiles(dir)
  const products = files.map(path => ({ file: relative(root, path), data: frontMatter(path, relative(root, path)) }))
  const logo = [shop.invoices?.logo, shop.quotes?.logo].filter(path => typeof path === 'string').map(path => resolve(root, path))
  return { catalog: compileShop({ shop, products, root, ...options }), files: [source, dir, ...files, ...logo] }
}

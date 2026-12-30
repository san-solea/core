import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { compileShop, toUnits } from '../build.ts'
import { assertCatalog } from '../server/catalog.ts'
import { sessionForm } from '../server/payment.ts'
import { quoteOrder } from '../server/quote.ts'
import type { OrderSnapshot } from '../types.ts'
import { MADRID, ORIGIN, PLAIN, QUOTE, SCARCE, catalogWith, definition, products } from './helpers.ts'

const copy = <T>(value: T): T => structuredClone(value)
// One change over a valid shop or its first product, and what it must say.
const shopError = (change: (shop: any) => void, message: RegExp) => {
  const shop = copy(definition)
  change(shop)
  assert.throws(() => compileShop({ shop, products, origin: ORIGIN, defaultLocale: 'es' }), message)
}
const productError = (data: Record<string, unknown>, message: RegExp) => assert.throws(() => catalogWith({}, [{ file: 'p/taza.md', data: { ...products[0].data, ...data } }]), message)

describe('catalog', () => {
  test('prices are exact: a third decimal is a mistake, never a rounding', () => {
    assert.deepEqual([12.5, 19.99, 0.1, 0, 1234567.89, '7.05'].map(value => toUnits(value, 2, 'x')), [1250, 1999, 10, 0, 123456789, 705])
    assert.deepEqual([toUnits(1500, 0, 'x'), toUnits(1.005, 3, 'x')], [1500, 1005])
    for (const wrong of [19.999, -1, '1,5', '', null, Number.NaN, Infinity, 1e21, '1e3']) assert.throws(() => toUnits(wrong, 2, 'precio'), /sansolea: precio: /)
  })

  test('compiles rates, zones, stock and names', () => {
    const catalog = catalogWith()
    const { ES } = catalog.checkout.totalsPolicy.destinations
    assert.deepEqual(ES.tax, { mode: 'inclusive', rateBps: 2100 })
    assert.deepEqual(ES.zones![0].tax, { mode: 'exempt', rateBps: 0, removeIncludedBps: 2100 })
    assert.deepEqual(ES.zones![0].shipping.weightTiers, [{ maxWeightGrams: 2000, amountMinor: 1300 }, { maxWeightGrams: 10000, amountMinor: 4600 }])
    assert.equal(catalog.stockMode, 'mixed')
    assert.equal(catalog.checkout.sessionSeconds, 7200)
    assert.equal(catalog.products.find(product => product.id === QUOTE)!.priceMinor, null)
    assert.match(catalog.release, /^[a-f0-9]{64}$/)
    assert.equal(catalogWith().release, catalog.release)
    assert.equal(catalogWith({}, products.map(product => ({ ...product, data: { ...product.data, stock: 1 } }))).stockMode, 'finite')
    assert.equal(catalogWith({}, [products[0]]).stockMode, 'made_to_order')
  })

  test('a product with its own tax needs its rate in every place', () => {
    const book = [{ file: 'p/libro.md', data: { ...products[0].data, tax: 'libro' } }]
    assert.throws(() => catalogWith({}, book), /p\/libro\.md: tax: «libro» no tiene tipo/)
    const destinations = copy(definition.destinations)
    destinations.ES.taxClasses = { libro: { mode: 'inclusive', ratePercent: 4 } }
    assert.throws(() => catalogWith({ destinations }, book), /zones\[0\]\.taxClasses/)
    destinations.ES.zones![0].taxClasses = { libro: { mode: 'exempt', removeIncludedPercent: 4 } }
    const catalog = catalogWith({ destinations }, book)
    const items = [{ id: PLAIN, quantity: 1 }]
    assert.equal(quoteOrder(catalog, items, MADRID, 'x', 1, 'es').totals.merchandiseTaxMinor, 48)
    assert.equal(quoteOrder(catalog, items, { country: 'ES', postalCode: '35001' }, 'x', 1, 'es').totals.merchandiseTotalMinor, 1202)
  })

  test('a mistake in a product names its file and field', () => {
    productError({ id: '1' }, /p\/taza\.md: id: falta o no es un UUID/)
    productError({ sku: 'a b' }, /sku/)
    productError({ price: undefined }, /price: falta el precio/)
    productError({ price: '12,50' }, /price: «12,50»/)
    productError({ quoteOnly: true }, /price: un producto solo a presupuesto no lleva precio/)
    productError({ name: ' ' }, /name/)
    productError({ weightGrams: 0.4 }, /weightGrams/)
    productError({ stock: -1 }, /stock/)
    productError({ active: 'no' }, /active: es true o false/)
    productError({ dimensionsCm: [1, 2] }, /dimensionsCm/)
    assert.throws(() => catalogWith({}, [products[0], { file: 'p/otra.md', data: { ...products[1].data, sku: 'TAZA-01' } }]), /p\/otra\.md: sku: repetido, ya lo usa products\/taza\.md/)
  })

  test('a mistake in the rates stops the build', () => {
    shopError(shop => { shop.currency = 'EUR' }, /currency/)
    shopError(shop => { shop.version = '' }, /version/)
    shopError(shop => { shop.monedas = 1 }, /no conozco «monedas»/)
    shopError(shop => { shop.sessionMinutes = 10 }, /entre 30 y 1440/)
    shopError(shop => { shop.returnPath = '//otra.example/' }, /returnPath/)
    shopError(shop => { shop.returnPath = 'https://otra.example/' }, /returnPath/)
    shopError(shop => { shop.fields = ['nif'] }, /fields/)
    shopError(shop => { shop.destinations = {} }, /destinations/)
    shopError(shop => { shop.destinations.US = shop.destinations.ES }, /US: no se puede vender a este país/)
    shopError(shop => { delete shop.destinations.ES.tax.ratePercent }, /falta el tipo/)
    shopError(shop => { delete shop.destinations.ES.shipping.amount }, /amount.*tiers/)
    shopError(shop => { shop.destinations.ES.shipping.amount = 6.001 }, /más de 2 decimales/)
    shopError(shop => { shop.destinations.ES.zones[0].postalPrefixes = [35] }, /entre comillas/)
    shopError(shop => { shop.destinations.ES.zones[0].shipping.tiers.reverse() }, /de menos a más peso/)
    shopError(shop => { shop.destinations.ES.zones.push({ ...shop.destinations.ES.zones[0], name: 'otra', postalPrefixes: ['350'] }) }, /tendría dos precios/)
    shopError(shop => { shop.destinations.ES.excludedPostalPrefixes = ['3'] }, /tendría dos precios/)
  })

  test('the Worker refuses a catalog that is not whole', () => {
    for (const change of [(catalog: any) => { catalog.products[0].priceMinor = 1.5 }, (catalog: any) => { catalog.release = '' }, (catalog: any) => { catalog.origin = 'javascript:0' }, (catalog: any) => { catalog.products.push(catalog.products[0]) }, (catalog: any) => { catalog.currency = 'usd' }]) {
      const catalog = copy(catalogWith())
      change(catalog)
      assert.throws(() => assertCatalog(catalog))
    }
  })
})

describe('what Stripe is asked for', () => {
  const total = (form: URLSearchParams) => [...form].filter(([name]) => name.endsWith('[unit_amount]')).reduce((sum, [name, value]) => sum + Number(value) * Number(form.get(name.replace('[price_data][unit_amount]', '[quantity]'))), Number(form.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]') ?? 0))

  test('its lines always add up to the order', () => {
    const exclusive = copy(definition.destinations)
    exclusive.ES.tax = { mode: 'exclusive', ratePercent: 21 }
    exclusive.ES.shipping = { amount: 5.55, tax: { mode: 'exclusive', ratePercent: 21 } }
    for (const catalog of [catalogWith(), catalogWith({ destinations: exclusive })]) {
      for (const postalCode of ['28001', '35001']) {
        for (const quantity of [1, 3, 7]) {
          const { snapshot, totals } = quoteOrder(catalog, [{ id: PLAIN, quantity }, { id: SCARCE, quantity: 1 }], { country: 'ES', postalCode }, PLAIN, 1, 'es')
          const order = { ...snapshot, totalMinor: totals.totalMinor, totals, idempotencyKey: 'k', sessionExpiresAt: 9 } as OrderSnapshot
          assert.equal(total(sessionForm(catalog, order, ORIGIN)), totals.totalMinor, `${postalCode} × ${quantity}`)
        }
      }
    }
  })

  test('the page speaks the language of the purchase', () => {
    const catalog = catalogWith({ phone: true })
    const { snapshot, totals } = quoteOrder(catalog, [{ id: PLAIN, quantity: 1 }], MADRID, PLAIN, 1, 'en')
    const order = { ...snapshot, totals, idempotencyKey: 'k', sessionExpiresAt: 9, locale: 'en' } as OrderSnapshot
    const form = sessionForm(catalog, order, ORIGIN)
    assert.equal(form.get('locale'), 'en')
    assert.equal(form.get('line_items[0][price_data][product_data][name]'), 'Mug')
    assert.equal(form.get('shipping_options[0][shipping_rate_data][display_name]'), 'Shipping')
  })
})

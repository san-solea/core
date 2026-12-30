import assert from 'node:assert/strict'
import { env } from 'cloudflare:workers'
import { describe, test } from 'vitest'
import { MAX_ORDER_MINOR } from '../server/limits.ts'
import { POSTAL_CODE_FORMATS, applyChargedPrices, assertTotalsPolicy, calculateOrderTotals, isEligibleDestination, normalizeDestination, normalizePostalCode, orderWeightGrams, postalCodeSql, publicQuote } from '../server/totals.ts'

// SanSoul's own cases, so both engines charge the same. Rates, destinations and prices are synthetic.
const firstId = '11111111-1111-4111-8111-111111111111'

describe('totals', () => {
  const copy = (value: any) => JSON.parse(JSON.stringify(value))
  const tax = (mode = 'inclusive', rateBps = 2100) => ({ mode, rateBps })
  const MADRID = { country: 'ES', postalCode: '28001' }
  const firstId = '11111111-1111-4111-8111-111111111111'

  function policy (): any {
    return {
      schemaVersion: 2,
      version: 'synthetic-v2',
      currency: 'eur',
      minorUnit: 2,
      destinations: {
        ES: { tax: tax(), shipping: { amountMinor: 605, tax: tax() }, excludedPostalPrefixes: ['35', '38', '51', '52'] }
      }
    }
  }

  function snapshot (amount = 1210, quantity = 1, weightGrams: number | null = null): any {
    return {
      currency: 'eur',
      minorUnit: 2,
      subtotalMinor: amount * quantity,
      items: [{ productId: firstId, sku: 'TEST-001', quantity, unitAmountMinor: amount, lineTotalMinor: amount * quantity, weightGrams }]
    }
  }

  function invalid (change: (p: any) => void, code = 'invalid_totals_policy') {
    const p = policy()
    change(p)
    assert.throws(() => calculateOrderTotals(snapshot(), p, MADRID), (error: any) => error.code === code)
  }

  // What the payment provider is asked to charge: line prices + shipping base + added tax.
  function providerCharge (s: any, result: any) {
    return s.items.reduce((sum: number, item: any) => sum + item.lineTotalMinor, 0) + result.shippingBaseMinor + result.addedTaxMinor
  }

  test('inclusive tax extracts tax without adding it again; shipping has its own breakdown', () => {
    const result = calculateOrderTotals(snapshot(), policy(), MADRID)
    assert.equal(result.schemaVersion, 2)
    assert.equal(result.policyVersion, 'synthetic-v2')
    assert.deepEqual(result.destination, { country: 'ES', excludedPostalPrefixes: ['35', '38', '51', '52'] })
    assert.equal(result.subtotalMinor, 1210)
    assert.equal(result.merchandiseNetMinor, 1000)
    assert.equal(result.merchandiseTaxMinor, 210)
    assert.equal(result.shippingBaseMinor, 605)
    assert.equal(result.shippingNetMinor, 500)
    assert.equal(result.shippingTaxMinor, 105)
    assert.equal(result.shippingTotalMinor, 605)
    assert.equal(result.taxMinor, 315)
    assert.equal(result.addedTaxMinor, 0)
    assert.equal(result.netMinor, 1500)
    assert.equal(result.totalMinor, 1815)
    assert.equal(result.lines[0].totalMinor, 1210)
    assert.equal(providerCharge(snapshot(), result), result.totalMinor)
  })

  test('exclusive tax adds only the authored rate, including separately taxed shipping', () => {
    const p = policy()
    p.destinations.ES = { ...p.destinations.ES, tax: tax('exclusive'), shipping: { amountMinor: 500, tax: tax('exclusive') } }
    const s = snapshot(1000, 2)
    const result = calculateOrderTotals(s, p, MADRID)
    assert.equal(result.subtotalMinor, 2000)
    assert.equal(result.merchandiseNetMinor, 2000)
    assert.equal(result.merchandiseTaxMinor, 420)
    assert.equal(result.shippingTotalMinor, 605)
    assert.equal(result.addedTaxMinor, 525)
    assert.equal(result.totalMinor, 3025)
    const { subtotal_minor: goods, shipping_minor: shipping, tax_minor: added } = publicQuote(result)
    assert.deepEqual([goods, shipping, added, goods + shipping + added], [2000, 500, 525, 3025], 'what the cart lists adds up')
    assert.equal(providerCharge(s, result), result.totalMinor)
  })

  test('exemption and zero shipping require explicit zero values', () => {
    const p = policy()
    p.destinations.ES = { ...p.destinations.ES, tax: tax('exempt', 0), shipping: { amountMinor: 0, tax: tax('exempt', 0) } }
    const result = calculateOrderTotals(snapshot(), p, MADRID)
    assert.equal(result.totalMinor, 1210)
    assert.equal(result.taxMinor, 0)
    assert.equal(result.shippingTotalMinor, 0)
    invalid(p => { p.destinations.ES.tax = tax('exempt', 1) })
    invalid(p => { delete p.destinations.ES.shipping.amountMinor })
  })

  test('rounding is half-up once per extended line, not once per unit', () => {
    const p = policy()
    p.destinations.ES = { ...p.destinations.ES, tax: tax('exclusive', 5000), shipping: { amountMinor: 0, tax: tax('exempt', 0) } }
    const result = calculateOrderTotals(snapshot(1, 3), p, MADRID)
    assert.equal(result.merchandiseTaxMinor, 2)
    assert.equal(result.totalMinor, 5)
    p.destinations.ES.tax = tax('inclusive', 10000)
    assert.equal(calculateOrderTotals(snapshot(1), p, MADRID).merchandiseTaxMinor, 1)
  })

  test('postal zones: excluded prefixes go to quote, malformed codes are rejected, Baleares stays eligible', () => {
    const p = policy()
    for (const postalCode of ['35001', '38400', '51001', '52001']) {
      assert.throws(() => calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode }), (error: any) => error.code === 'destination_quote_required' && error.status === 409)
    }
    for (const postalCode of ['07001', '08001', '28001', '50001', ' 28 001 ']) {
      assert.equal(calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode }).totalMinor, 1815)
    }
    for (const postalCode of ['00000', '53001', '99999', '2800', '280011', 'ABCDE', '', null, 28001]) {
      assert.throws(() => calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode }), (error: any) => error.code === 'invalid_postal_code')
    }
    const zone = { country: 'ES', excludedPostalPrefixes: p.destinations.ES.excludedPostalPrefixes }
    assert.equal(isEligibleDestination(zone, 'ES', '35001'), false)
    assert.equal(isEligibleDestination(zone, 'ES', '07001'), true)
    assert.equal(isEligibleDestination(zone, 'FR', '07001'), false)
    assert.equal(isEligibleDestination(null as any, 'ES', '28001'), false)
  })

  test('destination input is exact, normalized server-side and never trusted for unknown countries', () => {
    assert.deepEqual(normalizeDestination({ country: ' es ', postalCode: '28-001' }), { country: 'ES', postalCode: '28001' })
    for (const value of [null, 'ES', {}, { country: 'ES' }, { country: 'ES', postalCode: '28001', zone: 'peninsula' }, { country: 'ESP', postalCode: '28001' }]) {
      assert.throws(() => normalizeDestination(value), (error: any) => error.code === 'invalid_destination')
    }
    assert.throws(() => normalizeDestination({ country: 'US', postalCode: '10001' }), (error: any) => error.code === 'destination_not_supported')
    const p = policy()
    assert.throws(() => calculateOrderTotals(snapshot(), p, { country: 'FR', postalCode: '75001' }), (error: any) => error.code === 'destination_not_supported')
    assert.throws(() => calculateOrderTotals(snapshot(), p, 'ES'), (error: any) => error.code === 'invalid_destination')
  })

  test('flat shipping limits: unknown weight never counts as light; heavy or many units go to quote', () => {
    const p = policy()
    p.destinations.ES.shipping.maxWeightGrams = 2000
    assert.throws(() => calculateOrderTotals(snapshot(), p, MADRID), (error: any) => error.code === 'shipping_quote_required' && error.status === 409)
    assert.equal(calculateOrderTotals(snapshot(1210, 2, 1000), p, MADRID).shippingTotalMinor, 605)
    assert.throws(() => calculateOrderTotals(snapshot(1210, 3, 1000), p, MADRID), (error: any) => error.code === 'shipping_quote_required')
    delete p.destinations.ES.shipping.maxWeightGrams
    p.destinations.ES.shipping.maxUnits = 1
    assert.equal(calculateOrderTotals(snapshot(1210, 1), p, MADRID).totalMinor, 1815)
    assert.throws(() => calculateOrderTotals(snapshot(1210, 2), p, MADRID), (error: any) => error.code === 'shipping_quote_required')
    invalid(p => { p.destinations.ES.shipping.maxUnits = 0 })
    invalid(p => { p.destinations.ES.shipping.maxWeightGrams = 2.5 })
    const s = snapshot(1210, 1, 0)
    assert.throws(() => calculateOrderTotals(s, policy(), MADRID), (error: any) => error.code === 'invalid_totals_snapshot')
  })

  test('country-specific and per-SKU rules are explicit with no geographic fallback', () => {
    const p = policy()
    p.destinations.PT = { tax: tax('exclusive', 1000), shipping: { amountMinor: 700, tax: tax('exempt', 0) }, excludedPostalPrefixes: ['9'] }
    p.destinations.ES.taxBySku = { 'TEST-001': tax('inclusive', 1000) }
    assert.equal(calculateOrderTotals(snapshot(1100), p, MADRID).merchandiseTaxMinor, 100)
    assert.equal(calculateOrderTotals(snapshot(1000), p, { country: 'PT', postalCode: '1000-001' }).totalMinor, 1800)
    assert.throws(() => calculateOrderTotals(snapshot(1000), p, { country: 'PT', postalCode: '9000-001' }), (error: any) => error.code === 'destination_quote_required')
    for (const destination of [{ country: 'FR', postalCode: '75001' }, { country: 'DE', postalCode: '10115' }]) {
      assert.throws(() => calculateOrderTotals(snapshot(), p, destination), (error: any) => error.code === 'destination_not_supported')
    }
  })

  test('mixed lines reconcile exactly and preserve line order and SKU identity', () => {
    const p = policy()
    p.destinations.ES.taxBySku = { 'TEST-002': tax('exclusive', 1000) }
    const s = snapshot()
    s.items.push({ productId: '22222222-2222-4222-8222-222222222222', sku: 'TEST-002', quantity: 2, unitAmountMinor: 1000, lineTotalMinor: 2000, weightGrams: null })
    s.subtotalMinor = 3210
    const result = calculateOrderTotals(s, p, MADRID)
    assert.deepEqual(result.lines.map(line => line.sku), ['TEST-001', 'TEST-002'])
    assert.equal(result.totalMinor, 4015)
    assert.equal(result.addedTaxMinor, 200)
    assert.equal(result.lines.reduce((sum, line) => sum + line.totalMinor, 0) + result.shippingTotalMinor, result.totalMinor)
    assert.equal(result.netMinor + result.taxMinor, result.totalMinor)
    assert.equal(providerCharge(s, result), result.totalMinor)
  })

  test('policy is required and exact: no unsupported strategies, typos or incomplete rules', () => {
    for (const p of [null, undefined, {}, [], 'included'] as any[]) {
      assert.throws(() => calculateOrderTotals(snapshot(), p, MADRID), (error: any) => error.code === 'invalid_totals_policy')
    }
    invalid(p => { p.schemaVersion = 1 })
    invalid(p => { p.version = '' })
    invalid(p => { p.destinations = {} })
    invalid(p => { p.destinations.es = p.destinations.ES })
    invalid(p => { p.destinations.US = copy(p.destinations.ES) })
    invalid(p => { p.destinations.ES.tax.mode = 'calculated' })
    invalid(p => { p.destinations.ES.tax.rateBps = '2100' })
    invalid(p => { p.destinations.ES.tax.rateBps = -1 })
    invalid(p => { p.destinations.ES.tax.rateBps = 10001 })
    invalid(p => { p.destinations.ES.tax.rateBps = 0.5 })
    invalid(p => { p.destinations.ES.shipping.amountMinor = -1 })
    invalid(p => { p.destinations.ES.shipping.amountMinor = 1.5 })
    invalid(p => { p.destinations.ES.shipping.freeAboveMinor = 500 })
    invalid(p => { delete p.destinations.ES.excludedPostalPrefixes })
    invalid(p => { p.destinations.ES.excludedPostalPrefixes = [35] })
    invalid(p => { p.destinations.ES.excludedPostalPrefixes = ['35', '35'] })
    invalid(p => { p.destinations.ES.excludedPostalPrefixes = ['3a'] })
    invalid(p => { p.destination = 'ES' })
    invalid(p => { p.destinations.ES.taxBySku = { 'bad sku': tax() } })
    invalid(p => { p.destinations.ES.taxBySku = null })
  })

  test('invalid unselected destination also fails instead of partially accepting policy', () => {
    invalid(p => { p.destinations.FR = { tax: tax(), shipping: {}, excludedPostalPrefixes: [] } })
  })

  test('currency and minor unit mismatches fail closed', () => {
    invalid(p => { p.currency = 'usd' }, 'totals_currency_mismatch')
    invalid(p => { p.minorUnit = 0 }, 'totals_currency_mismatch')
    invalid(p => { p.currency = 'EUR' })
    invalid(p => { p.minorUnit = 4 })
  })

  test('snapshot integrity is checked: empty, duplicate, invalid quantity and inconsistent amounts', () => {
    const mutations: Array<(s: any) => void> = [
      s => { s.items = [] },
      s => { s.items.push(copy(s.items[0])); s.subtotalMinor *= 2 },
      s => { s.items[0].quantity = 0 },
      s => { s.items[0].quantity = 11 },
      s => { s.items[0].quantity = 1.5 },
      s => { s.items[0].unitAmountMinor = -1 },
      s => { s.items[0].unitAmountMinor = '1210' },
      s => { s.items[0].lineTotalMinor++ },
      s => { s.subtotalMinor++ },
      s => { s.items[0].productId = 'invalid' },
      s => { s.items[0].sku = 'invalid sku' },
      s => { s.items[0].weightGrams = '500' }
    ]
    for (const change of mutations) {
      const s = snapshot()
      change(s)
      assert.throws(() => calculateOrderTotals(s, policy(), MADRID), (error: any) => error.code === 'invalid_totals_snapshot')
    }
  })

  test('large exact tax arithmetic uses integer rational calculation and bounds the final total', () => {
    const p = policy()
    p.destinations.ES.shipping = { amountMinor: 0, tax: tax('exempt', 0) }
    const result = calculateOrderTotals(snapshot(MAX_ORDER_MINOR), p, MADRID)
    const expectedTax = Number((BigInt(MAX_ORDER_MINOR) * 2100n + 6050n) / 12100n)
    assert.equal(result.merchandiseTaxMinor, expectedTax)
    assert.equal(result.totalMinor, MAX_ORDER_MINOR)
    p.destinations.ES.tax = tax('exclusive')
    assert.throws(() => calculateOrderTotals(snapshot(MAX_ORDER_MINOR), p, MADRID), (error: any) => error.code === 'order_total_too_large')
    p.destinations.ES.tax = tax('exempt', 0)
    p.destinations.ES.shipping.amountMinor = 1
    assert.throws(() => calculateOrderTotals(snapshot(MAX_ORDER_MINOR), p, MADRID), (error: any) => error.code === 'order_total_too_large')
  })

  test('zero and three-decimal currencies use the same authored minor-unit contract', () => {
    for (const [currency, minorUnit] of [['jpy', 0], ['kwd', 3]] as const) {
      const p = policy()
      const s = snapshot()
      p.currency = s.currency = currency
      p.minorUnit = s.minorUnit = minorUnit
      assert.equal(calculateOrderTotals(s, p, MADRID).totalMinor, 1815)
    }
  })

  test('inputs are immutable and repeated calls are deterministic', () => {
    const p = policy()
    const s = snapshot()
    const before = JSON.stringify({ p, s })
    const a = calculateOrderTotals(s, p, MADRID)
    assert.deepEqual(a, calculateOrderTotals(s, p, MADRID))
    a.lines[0].sku = 'CHANGED'
    a.destination.excludedPostalPrefixes.push('28')
    assert.equal(JSON.stringify({ p, s }), before)
    assert.equal(calculateOrderTotals(s, p, MADRID).lines[0].sku, 'TEST-001')
  })

  test('public quote exposes amounts and policy version but never the postal code', () => {
    const quote = publicQuote(calculateOrderTotals(snapshot(), policy(), MADRID))
    assert.deepEqual(quote, {
      policy_version: 'synthetic-v2',
      country: 'ES',
      currency: 'eur',
      subtotal_minor: 1210,
      shipping_minor: 605,
      tax_minor: 315,
      added_tax_minor: 0,
      total_minor: 1815
    })
    assert.doesNotMatch(JSON.stringify(quote), /28001/)
  })
})

// A shop whose prices include 21 % VAT and whose Canarias, Ceuta and Melilla buyers pay without it.
describe('postal zones', () => {
  const ISLANDS = ['35', '38', '51', '52']
  const inclusive = { mode: 'inclusive', rateBps: 2100 }
  const copy = (value: any) => JSON.parse(JSON.stringify(value))

  function policy ({ shippingTax = { mode: 'exempt', rateBps: 0 }, zoneExtra = {} }: any = {}): any {
    return {
      schemaVersion: 2,
      version: 'zones-v1',
      currency: 'eur',
      minorUnit: 2,
      destinations: {
        ES: {
          tax: inclusive,
          shipping: { amountMinor: 600, tax: inclusive },
          excludedPostalPrefixes: [],
          zones: [{
            name: 'canarias-ceuta-melilla',
            postalPrefixes: ISLANDS,
            tax: { mode: 'exempt', rateBps: 0, removeIncludedBps: 2100 },
            shipping: { amountMinor: 600, tax: shippingTax },
            ...zoneExtra
          }]
        }
      }
    }
  }

  function snapshot (quantity = 1, amount = 2290): any {
    return {
      currency: 'eur',
      minorUnit: 2,
      subtotalMinor: amount * quantity,
      items: [{ productId: firstId, sku: 'SKU-001', name: 'Modelo A', quantity, unitAmountMinor: amount, lineTotalMinor: amount * quantity, weightGrams: 500 }]
    }
  }

  test('a zone without VAT takes the included 21 % out of the price: 22,90 € → 18,93 €, shipping 6 € exempt', () => {
    const result = calculateOrderTotals(snapshot(), policy(), { country: 'ES', postalCode: '35001' })
    assert.deepEqual(result.destination, { country: 'ES', zone: 'canarias-ceuta-melilla', excludedPostalPrefixes: [], includedPostalPrefixes: ISLANDS })
    assert.equal(result.subtotalMinor, 1893)
    assert.equal(result.catalogSubtotalMinor, 2290)
    assert.equal(result.removedTaxMinor, 397)
    assert.equal(result.taxMinor, 0)
    assert.equal(result.addedTaxMinor, 0)
    assert.equal(result.shippingBaseMinor, 600)
    assert.deepEqual(result.shippingTax, { mode: 'exempt', rateBps: 0 })
    assert.equal(result.totalMinor, 2493)
    assert.deepEqual(result.lines[0], { productId: firstId, sku: 'SKU-001', quantity: 1, unitAmountMinor: 1893, lineTotalMinor: 1893, taxMode: 'exempt', taxRateBps: 0, netMinor: 1893, taxMinor: 0, totalMinor: 1893 })
    assert.deepEqual(publicQuote(result), { policy_version: 'zones-v1', country: 'ES', zone: 'canarias-ceuta-melilla', currency: 'eur', subtotal_minor: 2290, shipping_minor: 600, tax_minor: 0, added_tax_minor: 0, removed_tax_minor: 397, total_minor: 2493 })
  })

  test('the deduction is per unit, so unit × quantity stays exact for the provider', () => {
    const s = snapshot(3)
    const result = calculateOrderTotals(s, policy(), { country: 'ES', postalCode: '38400' })
    assert.equal(result.subtotalMinor, 1893 * 3)
    assert.equal(result.totalMinor, 1893 * 3 + 600)
    const charged = applyChargedPrices(s, result)
    assert.deepEqual(charged.items[0], { ...s.items[0], catalogUnitAmountMinor: 2290, unitAmountMinor: 1893, lineTotalMinor: 5679 })
    assert.equal(charged.subtotalMinor, 5679)
    assert.equal(charged.items.reduce((sum: number, item: any) => sum + item.lineTotalMinor, 0) + result.shippingBaseMinor + result.addedTaxMinor, result.totalMinor)
    // The catalog snapshot is not mutated.
    assert.equal(s.items[0].unitAmountMinor, 2290)
  })

  test('shipping can also drop its included VAT, and an exclusive zone rate applies on the price without VAT', () => {
    const both = calculateOrderTotals(snapshot(), policy({ shippingTax: { mode: 'exempt', rateBps: 0, removeIncludedBps: 2100 } }), { country: 'ES', postalCode: '51001' })
    assert.equal(both.shippingBaseMinor, 496)
    assert.equal(both.removedTaxMinor, 397 + 104)
    assert.equal(both.totalMinor, 1893 + 496)
    assert.deepEqual(publicQuote(both), { policy_version: 'zones-v1', country: 'ES', zone: 'canarias-ceuta-melilla', currency: 'eur', subtotal_minor: 2290, shipping_minor: 600, tax_minor: 0, added_tax_minor: 0, removed_tax_minor: 501, total_minor: 2389 })
    const p = policy()
    p.destinations.ES.zones[0].tax = { mode: 'exclusive', rateBps: 700, removeIncludedBps: 2100 }
    const igic = calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode: '35001' })
    assert.equal(igic.subtotalMinor, 1893)
    assert.equal(igic.addedTaxMinor, 133)
    assert.equal(igic.totalMinor, 1893 + 133 + 600)
  })

  test('outside the zones nothing changes, and the stored destination excludes every zone prefix', () => {
    const result = calculateOrderTotals(snapshot(), policy(), { country: 'ES', postalCode: '28001' })
    assert.deepEqual(result.destination, { country: 'ES', excludedPostalPrefixes: ISLANDS })
    assert.equal(result.subtotalMinor, 2290)
    assert.equal(result.removedTaxMinor, undefined)
    assert.equal(result.catalogSubtotalMinor, undefined)
    assert.equal(result.totalMinor, 2890)
    assert.equal(result.lines[0].unitAmountMinor, undefined)
    assert.equal(applyChargedPrices(snapshot(), result).items[0].catalogUnitAmountMinor, undefined)
    assert.equal(publicQuote(result).removed_tax_minor, undefined)
    // Excluded prefixes still send a postal area to quote, inside or outside zones.
    const p = policy()
    p.destinations.ES.excludedPostalPrefixes = ['07']
    assert.throws(() => calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode: '07001' }), (error: any) => error.code === 'destination_quote_required')
  })

  test('the address collected later must fall where the quote was priced', () => {
    const island = calculateOrderTotals(snapshot(), policy(), { country: 'ES', postalCode: '35001' }).destination
    const mainland = calculateOrderTotals(snapshot(), policy(), { country: 'ES', postalCode: '28001' }).destination
    assert.equal(isEligibleDestination(island, 'ES', '38 400'), true)
    assert.equal(isEligibleDestination(island, 'ES', '52001'), true)
    assert.equal(isEligibleDestination(island, 'ES', '28001'), false)
    assert.equal(isEligibleDestination(mainland, 'ES', '28001'), true)
    assert.equal(isEligibleDestination(mainland, 'ES', '35001'), false)
    assert.equal(isEligibleDestination({ ...island, includedPostalPrefixes: 'bad' } as any, 'ES', '35001'), false)
  })

  test('zone and deduction settings are validated strictly', () => {
    const bad = (change: (p: any) => void) => {
      const p = policy()
      change(p)
      assert.throws(() => calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode: '28001' }), (error: any) => error.code === 'invalid_totals_policy')
    }
    bad(p => { p.destinations.ES.zones = [] })
    bad(p => { p.destinations.ES.zones[0].postalPrefixes = [] })
    bad(p => { p.destinations.ES.zones[0].name = 'Canarias' })
    bad(p => { p.destinations.ES.zones.push({ ...copy(p.destinations.ES.zones[0]), name: 'other', postalPrefixes: ['350'] }) })
    bad(p => { p.destinations.ES.zones.push({ ...copy(p.destinations.ES.zones[0]), postalPrefixes: ['07'] }) })
    bad(p => { p.destinations.ES.excludedPostalPrefixes = ['3'] })
    bad(p => { p.destinations.ES.zones[0].tax = { mode: 'inclusive', rateBps: 2100, removeIncludedBps: 2100 } })
    bad(p => { p.destinations.ES.zones[0].tax.removeIncludedBps = 0 })
    bad(p => { p.destinations.ES.zones[0].unknown = true })
    // A carve-out inside a zone (excluded prefix longer than the zone one) is allowed.
    const p = policy()
    p.destinations.ES.excludedPostalPrefixes = ['3500']
    assert.throws(() => calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode: '35001' }), (error: any) => error.code === 'destination_quote_required')
    assert.equal(calculateOrderTotals(snapshot(), p, { country: 'ES', postalCode: '35100' }).totalMinor, 2493)
  })
})

// Islands by packed weight, and the EU at a flat rate.
describe('weight tiers and countries', () => {
  const kit = firstId
  const pack = '22222222-2222-4222-8222-222222222222'
  const inclusive = { mode: 'inclusive', rateBps: 2100 }
  const exempt = { mode: 'exempt', rateBps: 0 }
  const TIERS = [{ maxWeightGrams: 2000, amountMinor: 1300 }, { maxWeightGrams: 5000, amountMinor: 3700 }, { maxWeightGrams: 10000, amountMinor: 4600 }]
  const EU = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']

  function policy (): any {
    const europe = { tax: inclusive, shipping: { amountMinor: 1300, tax: inclusive }, excludedPostalPrefixes: [] }
    return {
      schemaVersion: 2,
      version: 'tiers-v1',
      currency: 'eur',
      minorUnit: 2,
      destinations: {
        ES: {
          tax: inclusive,
          shipping: { amountMinor: 600, tax: inclusive },
          excludedPostalPrefixes: [],
          zones: [{ name: 'canarias-ceuta-melilla', postalPrefixes: ['35', '38', '51', '52'], tax: { ...exempt, removeIncludedBps: 2100 }, shipping: { weightTiers: TIERS, tax: exempt } }]
        },
        ...Object.fromEntries(EU.map(country => [country, structuredClone(europe)]))
      }
    }
  }

  // One product line of `grams` per unit (null = no weight recorded).
  function snapshot (grams: number | null, quantity = 1, amount = 12000): any {
    return {
      currency: 'eur',
      minorUnit: 2,
      subtotalMinor: amount * quantity,
      items: [{ productId: kit, sku: 'KIT-001', quantity, unitAmountMinor: amount, lineTotalMinor: amount * quantity, weightGrams: grams }]
    }
  }

  const quote = (grams: number | null, postalCode: string, quantity: number, country = 'ES') => calculateOrderTotals(snapshot(grams, quantity), policy(), { country, postalCode })

  test('weight tiers: 1,5 kg → 13 €, 3 kg → 37 €, 7 kg → 46 €, more than 10 kg → quote; limits are inclusive', () => {
    for (const [grams, quantity, shipping] of [[1500, 1, 1300], [2000, 1, 1300], [2001, 1, 3700], [1500, 2, 3700], [5000, 1, 3700], [3500, 2, 4600], [10000, 1, 4600]]) {
      const totals = quote(grams, '35001', quantity)
      assert.equal(totals.shippingTotalMinor, shipping, `${grams} g × ${quantity}`)
      assert.equal(totals.shippingTaxMinor, 0)
      // Products without the 21 % (120 € → 99,17 €) and shipping exempt.
      assert.equal(totals.subtotalMinor, 9917 * quantity)
      assert.equal(totals.totalMinor, 9917 * quantity + shipping)
      assert.equal(totals.destination.zone, 'canarias-ceuta-melilla')
      assert.equal(publicQuote(totals).shipping_minor, shipping, 'the cart shows the tier amount')
    }
    for (const [grams, quantity] of [[10001, 1], [6000, 2], [null, 1]] as Array<[number | null, number]>) {
      assert.throws(() => quote(grams, '52001', quantity), (error: any) => error.code === 'shipping_quote_required', `${grams} g × ${quantity}`)
    }
    // The mainland keeps its flat 6 € whatever the weight.
    assert.equal(quote(12000, '30140', 1).shippingTotalMinor, 600)
    assert.equal(quote(null, '28001', 1).totalMinor, 12600)
  })

  test('the weight of every line counts, and one line without weight sends the order to quote', () => {
    assert.equal(orderWeightGrams([{ weightGrams: 1100, quantity: 2 }, { weightGrams: 2500, quantity: 1 }] as any), 4700)
    assert.equal(orderWeightGrams([{ weightGrams: 1100, quantity: 1 }, { weightGrams: null, quantity: 1 }] as any), null)
    const two = { ...snapshot(1100, 1), subtotalMinor: 24000, items: [snapshot(1100, 1).items[0], { productId: pack, sku: 'PACK-01', quantity: 1, unitAmountMinor: 12000, lineTotalMinor: 12000, weightGrams: 2500 }] }
    assert.equal(calculateOrderTotals(two, policy(), { country: 'ES', postalCode: '38001' }).shippingTotalMinor, 3700)
    two.items[1].weightGrams = null
    assert.throws(() => calculateOrderTotals(two, policy(), { country: 'ES', postalCode: '38001' }), (error: any) => error.code === 'shipping_quote_required')
  })

  test('weight tiers are validated strictly and stay compatible with flat shipping', () => {
    const withShipping = (shipping: any) => {
      const value = policy()
      value.destinations.ES.zones[0].shipping = shipping
      return value
    }
    assert.doesNotThrow(() => assertTotalsPolicy(withShipping({ weightTiers: TIERS, tax: exempt, maxUnits: 50 })))
    assert.doesNotThrow(() => assertTotalsPolicy(withShipping({ amountMinor: 600, tax: exempt, maxWeightGrams: 2000 })))
    for (const bad of [
      { weightTiers: TIERS, amountMinor: 600, tax: exempt },
      { weightTiers: TIERS, maxWeightGrams: 10000, tax: exempt },
      { weightTiers: [], tax: exempt },
      { weightTiers: [TIERS[1], TIERS[0]], tax: exempt },
      { weightTiers: [TIERS[0], TIERS[0]], tax: exempt },
      { weightTiers: [{ maxWeightGrams: 0, amountMinor: 100 }], tax: exempt },
      { weightTiers: [{ maxWeightGrams: 2000, amountMinor: -1 }], tax: exempt },
      { weightTiers: [{ maxWeightGrams: 2000, amountMinor: 100, label: 'x' }], tax: exempt },
      { weightTiers: Array.from({ length: 21 }, (_, index) => ({ maxWeightGrams: (index + 1) * 1000, amountMinor: 100 })), tax: exempt },
      { tax: exempt }
    ]) assert.throws(() => assertTotalsPolicy(withShipping(bad)), (error: any) => error.code === 'invalid_totals_policy', JSON.stringify(bad))
  })

  test('EU countries: Spanish VAT included in prices and in the 13 € shipping, no weight limit', () => {
    const totals = quote(25000, '75001', 3, 'FR')
    assert.equal(totals.destination.country, 'FR')
    assert.equal(totals.subtotalMinor, 36000)
    assert.equal(totals.shippingTotalMinor, 1300)
    assert.equal(totals.shippingTaxMinor, 226)
    assert.equal(totals.totalMinor, 37300)
    assert.equal(totals.addedTaxMinor, 0)
    assert.equal(totals.taxMinor, Math.round(36000 * 2100 / 12100) + 226)
    assert.equal(quote(null, 'D02 X285', 1, 'IE').totalMinor, 13300, 'a product without weight still has flat EU shipping')
    // Unknown countries and malformed codes are refused before any pricing.
    assert.throws(() => quote(1000, '8001', 1, 'CH'), (error: any) => error.code === 'destination_not_supported')
    assert.throws(() => quote(1000, '7500', 1, 'FR'), (error: any) => error.code === 'invalid_postal_code')
  })

  test('postal codes of the 27 EU countries: normalized forms, rejects, and the SQL predicate agrees with the regex', async () => {
    const samples: Record<string, string[]> = {
      AT: ['1010', 'A-1010'], BE: ['1000'], BG: ['1000'], CY: ['1010'], CZ: ['110 00'], DE: ['10115', 'D-10115'], DK: ['1050'], EE: ['10111'],
      ES: ['28001', '35001', '52001'], FI: ['00100'], FR: ['75001', '97100'], GR: ['104 31'], HR: ['10000'], HU: ['1051'], IE: ['D02 X285', 'D6W XY12', 'A65 F4E2'],
      IT: ['00184'], LT: ['LT-01100'], LU: ['L-1111', '1111'], LV: ['LV-1050'], MT: ['VLT 1117'], NL: ['1012 ab'], PL: ['00-950'], PT: ['1000-001'],
      RO: ['010011'], SE: ['111 20'], SI: ['1000'], SK: ['811 01']
    }
    const rejects: Record<string, string[]> = { AT: ['0100', '10100'], CZ: ['01000'], DE: ['1011'], ES: ['53001', '00001'], GR: ['90431'], IE: ['B02X285', 'D02 X28', 'D02X2855', 'D6WXY1'], LV: ['6050'], MT: ['VL1117'], NL: ['0123AB', '1012'], PT: ['0100001'], SK: ['71101'] }
    assert.deepEqual(Object.keys(POSTAL_CODE_FORMATS).sort(), [...EU, 'ES'].sort())
    const matches = async (country: string, code: string) => (await env.COMMERCE_DB.prepare(`SELECT ${postalCodeSql(country, '?1')} AS ok`).bind(code).first<{ ok: number }>())!.ok === 1
    for (const [country, codes] of Object.entries(samples)) {
      for (const code of codes) {
        const normalized = normalizePostalCode(country, code)
        assert.ok(normalized, `${country} ${code}`)
        assert.ok(await matches(country, normalized), `SQL ${country} ${normalized}`)
      }
    }
    for (const [country, codes] of Object.entries(rejects)) {
      for (const code of codes) {
        assert.equal(normalizePostalCode(country, code), null, `${country} ${code}`)
        assert.ok(!await matches(country, code.replace(/[\s-]/g, '').toUpperCase()), `SQL ${country} ${code}`)
      }
    }
    assert.equal(normalizePostalCode('LV', 'lv-1050'), '1050')
    assert.equal(normalizePostalCode('IE', 'd02 x285'), 'D02X285')
    assert.equal(postalCodeSql('CH', 'x'), '0')
  })
})

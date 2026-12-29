import assert from 'node:assert/strict'
import { test } from 'vitest'
import '../../astro/admin/quotes-panel.js'
import { buildItemCreditNoteData } from '../server/invoice-data.ts'
import { readQuote, requireQuotes } from '../server/quotes.ts'
import { refundableLines } from '../server/refunds.ts'
import { catalogWith } from './helpers.ts'

interface Panel { own: { setup: unknown }, parse: (text: string, digits?: number) => number | null, totals: (body: unknown) => { total: number, tax: number, less: number } }
const panel = (lang: string): Panel => {
  const made = (globalThis as unknown as { soleaQuotes: (deps: unknown) => Panel }).soleaQuotes({ lang, state: {} })
  made.own.setup = { minor_unit: 2, currency: 'eur' }
  return made
}

test('amounts are read as people write them', () => {
  const es = panel('es')
  const en = panel('en')
  assert.deepEqual(['12,50', '1.234,5', '12.50', '7', '', '12,505', 'doce', '-3', ' 1.234 € '].map(text => es.parse(text)), [1250, 123450, 1250, 700, 0, null, null, null, 123400])
  for (const read of [es, en]) assert.deepEqual(['12 50', '1 2', '1 234', '1 234 567', '12.34.56', '1.2345,00', '1,,5', '1234567890'].map(text => read.parse(text)), [null, null, 123400, 123456700, null, null, null, null])
  assert.deepEqual(['12.50', '1,234.5', '1,234', '12.505'].map(text => en.parse(text)), [1250, 123450, 123400, null])
})

test('the total that is seen while writing is the one the Worker saves', () => {
  const catalog = requireQuotes(catalogWith({ seller: { name: 'Tienda', taxId: 'B12345674', address: ['Calle Mayor 1', '28001 Madrid'] }, quotes: { termsPath: '/condiciones/' } }))
  const { totals } = panel('es')
  const taxes = [{ mode: 'inclusive', rate_bps: 2100 }, { mode: 'exempt', rate_bps: 0 }, { mode: 'exclusive', rate_bps: 2100 }]
  catalog.checkout.totalsPolicy.destinations.ES.zones![0].tax = { mode: 'exclusive', rateBps: 2100 }
  let seed = 7
  const next = (max: number) => { seed = (seed * 48271) % 2147483647; return seed % max }
  for (let round = 0; round < 300; round++) {
    const lines = Array.from({ length: 1 + next(4) }, () => ({ product_id: null, description: 'x', quantity: 1 + next(9), unit_minor: next(20000) }))
    const discount = [null, { type: 'percent', value: next(5000) }, { type: 'amount', value: Math.min(...lines.map(line => line.unit_minor)) }, { type: 'percent', value: 9990 + next(11) }, { type: 'amount', value: lines.reduce((sum, line) => sum + line.quantity * line.unit_minor, 0) - next(2) }][round % 5]
    const body = { lines, discount, shipping_minor: next(3000), tax: taxes[round % 7 % 3] }
    const saved = readQuote(body, catalog)
    assert.ok(saved.netMinor >= 0 && saved.taxMinor >= 0 && saved.netMinor + saved.taxMinor === saved.totalMinor, JSON.stringify(body))
    const seen = totals(body)
    assert.deepEqual([seen.total, seen.tax, seen.less], [saved.totalMinor, saved.taxMinor, saved.discount?.totalMinor ?? 0], JSON.stringify(body))
  }
})

test('unit by unit, in any order, the credit notes take the tax and the discount of the quote to the cent', () => {
  let seed = 11
  const next = (max: number) => { seed = (seed * 48271) % 2147483647; return seed % max }
  const config = { digits: 4, timezone: 'Europe/Madrid' } as never
  for (let round = 0; round < 400; round++) {
    const mode = round % 2 ? 'inclusive' : 'exclusive'
    const tax = (amount: number) => Math.round(amount * 2100 / (mode === 'inclusive' ? 12100 : 10000))
    const amounts = (totalMinor: number, taxMinor = tax(totalMinor)) => ({ totalMinor, netMinor: mode === 'inclusive' ? totalMinor - taxMinor : totalMinor, taxMinor, taxMode: mode, taxRateBps: 2100 })
    const lines = Array.from({ length: 1 + next(3) }, () => { const [quantity, unitMinor] = [1 + next(4), 1 + next(round % 3 ? 5000 : 120)]; return { description: 'x', quantity, unitMinor, ...amounts(quantity * unitMinor) } })
    const all = (key: 'totalMinor' | 'netMinor' | 'taxMinor') => lines.reduce((sum, line) => sum + line[key], 0)
    const whole = round % 5 === 0
    const taken = whole ? all('totalMinor') : 1 + next(all('totalMinor'))
    const less = amounts(taken, Math.min(all('taxMinor'), Math.max(tax(taken), mode === 'inclusive' ? taken - all('netMinor') : 0, taken === all('totalMinor') ? all('taxMinor') : 0)))
    const discount = { ...less, description: 'Descuento', totalMinor: -less.totalMinor, netMinor: -less.netMinor, taxMinor: -less.taxMinor }
    const paid = { net: all('netMinor') - less.netMinor, tax: all('taxMinor') - less.taxMinor }
    const invoice = { data_json: JSON.stringify({ date: '2026-12-29', customer: {}, lines, discount, shipping: null, taxes: [] }), series: 'WEB', number: 1 } as never
    const snapshot = { quote: {}, totals: { discountNetMinor: less.netMinor, discountTaxMinor: less.taxMinor, shippingTotalMinor: 0, lines: lines.map(line => ({ quantity: line.quantity, totalMinor: line.netMinor + line.taxMinor })) } } as never
    const before = lines.map(() => 0)
    const returned = { net: 0, tax: 0 }
    while (before.some((units, index) => units < lines[index].quantity)) {
      const line = next(lines.length)
      const left = lines[line].quantity - before[line]
      if (!left) continue
      const quantity = 1 + next(left)
      const money = refundableLines(snapshot, before.map((units, index) => ({ item: `line-${index + 1}`, quantity: units })))[line].steps[quantity - 1]
      const note = buildItemCreditNoteData({ invoice, config, issuedAt: 1798500000 }, [{ line, quantity, before: before[line] }])
      const [group] = note.taxes
      const what = JSON.stringify({ round, lines, discount, line, quantity, note })
      assert.equal(note.totalMinor, -money || 0, what)
      assert.ok(group.taxMinor <= 0, what)
      assert.equal(note.lines[0].taxMinor + (note.discount?.taxMinor ?? 0), group.taxMinor, what)
      before[line] += quantity
      returned.net -= group.baseMinor
      returned.tax -= group.taxMinor
    }
    assert.deepEqual(returned, paid, JSON.stringify({ round, lines, discount }))
  }
})

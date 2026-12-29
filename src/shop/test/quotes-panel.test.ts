import assert from 'node:assert/strict'
import { test } from 'vitest'
import '../../astro/admin/quotes-panel.js'
import { readQuote, requireQuotes } from '../server/quotes.ts'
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
  const taxes = [{ mode: 'inclusive', rate_bps: 2100 }, { mode: 'exempt', rate_bps: 0 }]
  let seed = 7
  const next = (max: number) => { seed = (seed * 48271) % 2147483647; return seed % max }
  for (let round = 0; round < 300; round++) {
    const lines = Array.from({ length: 1 + next(4) }, () => ({ product_id: null, description: 'x', quantity: 1 + next(9), unit_minor: next(20000) }))
    const discount = [null, { type: 'percent', value: next(5000) }, { type: 'amount', value: Math.min(...lines.map(line => line.unit_minor)) }, { type: 'percent', value: 9990 + next(11) }, { type: 'amount', value: lines.reduce((sum, line) => sum + line.quantity * line.unit_minor, 0) - next(2) }][round % 5]
    const body = { lines, discount, shipping_minor: next(3000), tax: taxes[round % 2] }
    const saved = readQuote(body, catalog)
    assert.ok(saved.netMinor >= 0 && saved.taxMinor >= 0 && saved.netMinor + saved.taxMinor === saved.totalMinor, JSON.stringify(body))
    const seen = totals(body)
    assert.deepEqual([seen.total, seen.tax, seen.less], [saved.totalMinor, saved.taxMinor, saved.discount?.totalMinor ?? 0], JSON.stringify(body))
  }
})

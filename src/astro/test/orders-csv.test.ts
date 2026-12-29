import assert from 'node:assert/strict'
import { test } from 'vitest'
import '../admin/orders-csv.js'

const csv = (globalThis as unknown as { soleaOrdersCsv: (orders: unknown[], options: { lang: string, states: Record<string, string> }) => string }).soleaOrdersCsv

const order = {
  id: 'o1',
  created_at: 1_798_000_000,
  payment_status: 'partially_refunded',
  fulfillment_status: 'ready',
  amount_total_minor: 3100,
  refund_amount_minor: 1500,
  currency: 'eur',
  minor_unit: 2,
  items: JSON.stringify([{ name: 'Taza "grande"; azul' }]),
  totals: JSON.stringify({ lines: [{ productId: 'p', sku: 'TAZA-01', quantity: 2, netMinor: 2066, taxRateBps: 2100, taxMinor: 434, totalMinor: 2500 }], shippingTotalMinor: 600, shippingNetMinor: 496, shippingTaxMinor: 104, shippingTax: { rateBps: 2100 } }),
  refunded_items: JSON.stringify([{ item: 'p', amount_minor: 1250 }]),
  buyer_name: '=HYPERLINK("https://mala.example")',
  buyer_phone: '+34 600 000 000',
  recipient_name: '@SUM(1)',
  address_line1: '-1+2',
  postal_code: '08001'
}

test('one row per line, that adds up, with the numbers a Spanish spreadsheet reads', () => {
  const [head, item, shipping, loose, end] = csv([order], { lang: 'es', states: { ready: 'Por preparar' } }).split('\r\n')
  assert.ok(head.startsWith('\ufeffPedido;Fecha;'))
  assert.match(item, /;TAZA-01;"Taza ""grande""; azul";2;20,66;21;4,34;25,00;12,50;EUR;/)
  assert.match(shipping, /;;Envío;1;4,96;21;1,04;6,00;0,00;EUR;/)
  // 2,50 € were returned from Stripe, without an item.
  assert.match(loose, /;Devolución sin artículo;;0,00;0;0,00;0,00;2,50;EUR;/)
  assert.equal(end, '')
  assert.match(item, /;Por preparar;/)
})

test('what a buyer wrote never runs as a formula', () => {
  const [, item] = csv([order], { lang: 'en', states: {} }).split('\r\n')
  assert.match(item, /,"'=HYPERLINK\(""https:\/\/mala.example""\)",/)
  assert.match(item, /,'@SUM\(1\),'-1\+2,08001,/)
  assert.match(item, /,\+34 600 000 000,/)
  const [, wide] = csv([{ ...order, buyer_name: '＝1+1', recipient_name: ' =1+1' }], { lang: 'en', states: {} }).split('\r\n')
  assert.match(wide, /,'＝1\+1,.*,' =1\+1,/)
  assert.match(item, /,20.66,21,4.34,25.00,12.50,EUR,/)
})

test('a quote paid by transfer: its lines have no product, and the discount is another row', () => {
  const quoted = {
    ...order,
    quote: 'P-2026-0001',
    payment_method: 'transfer',
    refund_amount_minor: 1000,
    items: JSON.stringify([{ name: 'Diseño' }]),
    totals: JSON.stringify({ lines: [{ productId: null, sku: null, quantity: 1, netMinor: 10000, taxRateBps: 2100, taxMinor: 2100, totalMinor: 12100 }], discountMinor: 1210, discountNetMinor: 1000, discountTaxMinor: 210, discountTax: { rateBps: 2100 }, shippingTotalMinor: 0, shippingTax: { rateBps: 2100 } }),
    refunded_items: JSON.stringify([{ item: 'line-1', amount_minor: 1000 }])
  }
  const [, item, discount, end] = csv([quoted], { lang: 'es', states: {} }).split('\r\n')
  assert.match(item, /;Diseño;1;100,00;21;21,00;121,00;10,00;EUR;.*;Transferencia;.*;P-2026-0001$/)
  assert.match(discount, /;Descuento;1;-10,00;21;-2,10;-12,10;0,00;EUR;/)
  // Prices without tax: the discount keeps its own as well.
  const added = { ...quoted, totals: quoted.totals.replace('"discountMinor":1210', '"discountMinor":1000') }
  assert.match(csv([added], { lang: 'es', states: {} }).split('\r\n')[2], /;-10,00;21;-2,10;-12,10;/)
  assert.equal(end, '')
})

// Writes sansoul-invoices.json: documents of every kind as SanSoul issues them, to check that this engine makes
// the same ones. Everything in them is invented.
//   node src/shop/test/sansoul-invoices.mjs <commerce folder of SanSoul> [folder for the PDFs]
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [, , source, output] = process.argv
const load = file => import(pathToFileURL(join(resolve(source), file)).href)
const sansoul = await load('invoice.js')
const { calculateOrderTotals } = await load('totals.js')
const { svgToPdf } = await load('svg-pdf.js')
const { encodeQr } = await load('qr.js')

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" fill="#0a6"/><g transform="translate(20 20) rotate(15)" fill="none" stroke="#fff" stroke-width="3"><circle r="12"/><path d="M-8 0a8 8 0 0116 0q4 6 10 2t8-4l3-3h4v6z"/></g><polygon points="70,8 110,8 90,32" fill="rgb(255, 200, 0)"/></svg>'
const ADDRESS = 'https://tienda.example'
const branding = { logo: svgToPdf(LOGO), qr: { text: ADDRESS, modules: encodeQr(ADDRESS).map(row => row.map(dark => dark ? 1 : 0).join('')) } }
const SOLD = Date.UTC(2026, 11, 28, 10) / 1000
const LATER = SOLD + 5 * 86400

const config = {
  language: 'es',
  timezone: 'Europe/Madrid',
  seller: { name: 'Titular Ficticia', taxId: '00000000T', address: ['Calle Inventada 4', '30000 Ciudad (Provincia)'], email: 'tienda@example.test' },
  series: { prefix: 'WEB', creditPrefix: 'RWEB', fullPrefix: 'FWEB', fullCreditPrefix: 'RFWEB', year: true, digits: 4, start: 1 },
  itemLabel: 'Venta ({code}) {name}',
  exemptNote: 'Operación exenta (texto inventado de la gestoría).',
  footer: 'Texto al pie, también inventado, que es bastante largo para ocupar más de una línea del documento y comprobar que se parte por donde debe sin salirse del margen.',
  simplified: true,
  ...branding
}

const rate = ratePercent => ({ mode: 'inclusive', rateBps: ratePercent * 100 })
const IVA = rate(21)
const EXEMPT = { mode: 'exempt', rateBps: 0 }
const product = index => `${String(index).repeat(8)}-1111-4111-8111-111111111111`

function order (id, items, { tax = IVA, taxBySku, shipping = 600, buyer = {} } = {}) {
  const lines = items.map(([name, unit, quantity], index) => ({ productId: product(index), sku: `SKU-${index}`, code: `C${index}`, name, quantity, unitAmountMinor: unit, lineTotalMinor: unit * quantity, weightGrams: 100 }))
  const snapshot = { orderId: id, currency: 'eur', minorUnit: 2, subtotalMinor: lines.reduce((sum, line) => sum + line.lineTotalMinor, 0), items: lines }
  const totals = calculateOrderTotals(snapshot, { schemaVersion: 2, version: 'x', currency: 'eur', minorUnit: 2, destinations: { ES: { tax, ...(taxBySku && { taxBySku }), shipping: { amountMinor: shipping, tax }, excludedPostalPrefixes: [] } } }, { country: 'ES', postalCode: '28001' })
  return {
    id,
    snapshot_json: JSON.stringify({ ...snapshot, totals, totalMinor: totals.totalMinor }),
    amount_total_minor: totals.totalMinor,
    payment_status: 'paid',
    buyer_name: 'Persona Ficticia',
    buyer_email: 'compra@example.test',
    recipient_name: 'Persona Ficticia',
    buyer_business_name: null,
    buyer_tax_id: null,
    address_line1: 'Calle Falsa 1',
    address_line2: '2.º B',
    locality: 'Ciudad',
    administrative_area: 'M',
    postal_code: '28001',
    country_code: 'ES',
    ...buyer
  }
}

const company = { buyer_business_name: 'Empresa Inventada, S. L.', buyer_tax_id: 'B12345674' }
const orders = {
  plain: order('plain', [['Ovillo «grande»', 1250, 3], ['Cabo de 10 €', 1999, 1]]),
  company: order('company', [['Ovillo', 1250, 3], ['Cabo', 1999, 1]], { buyer: company }),
  exempt: order('exempt', [['Ovillo', 1033, 2]], { tax: EXEMPT, shipping: 1300 }),
  exclusive: order('exclusive', [['Ovillo', 1033, 3]], { tax: { mode: 'exclusive', rateBps: 2100 }, buyer: company }),
  mixed: order('mixed', [['Ovillo', 1250, 3], ['Libro de nudos', 1995, 1]], { taxBySku: { 'SKU-1': rate(4) } }),
  long: order('long', Array.from({ length: 10 }, (_, index) => [`Red número ${index} con un nombre muy largo, de los que ocupan varias líneas en la columna del concepto y obligan a pasar de página cuando hay muchos seguidos, ${'como en este caso, '.repeat(6)}y ya`, 25000 + index, 10]), { buyer: company })
}

const issue = (order, issuedAt = SOLD) => sansoul.buildInvoiceData({ order, details: order, config, issuedAt })
const row = (data, series, number, kind = 'invoice', issuedAt = SOLD) => ({ id: number, kind, order_id: 'x', reference: 'order', series, number, issued_at: issuedAt, total_minor: data.totalMinor, data_json: JSON.stringify(data) })
const buyer = { name: 'Empresa Inventada, S. L.', address: ['Calle Nueva 3', '28002 Madrid'], taxId: 'B12345674' }

const rows = {}
for (const name of Object.keys(orders)) rows[name] = row(issue(orders[name]), orders[name].buyer_tax_id ? 'FWEB-2026' : 'WEB-2026', 7)
rows.creditPlain = row(sansoul.buildCreditNoteData(rows.plain, config, LATER), 'RWEB-2027', 1, 'credit_note', LATER)
rows.creditCompany = row(sansoul.buildCreditNoteData(rows.company, config, SOLD), 'RFWEB-2026', 2, 'credit_note')
rows.amountMixed = row(sansoul.buildPartialCreditNoteData(rows.mixed, config, SOLD, 1001), 'RWEB-2026', 3, 'credit_note')
rows.replacement = row(sansoul.buildReplacementData(rows.plain, { customer: buyer, config, issuedAt: LATER }), 'FWEB-2027', 1, 'invoice', LATER)
rows.replacementCredit = row(sansoul.buildReplacementCreditData(rows.creditPlain, rows.replacement, { config, issuedAt: LATER }), 'FWEB-2027', 2, 'invoice', LATER)
rows.draft = { ...rows.replacement, number: null }

// Up to its index, which only counts bytes. The name of the program is the one thing that changes.
const drawing = bytes => Buffer.from(bytes).toString('latin1').split('\nxref\n')[0].replace('/Producer (SanSoul)', '/Producer (Sansolea)')
const documents = Object.fromEntries(Object.entries(rows).map(([name, invoice]) => {
  const { data_json: data, ...rest } = invoice
  const bytes = sansoul.renderInvoicePdf(invoice, config)
  if (output) writeFileSync(join(output, `${name}.pdf`), bytes)
  return [name, { ...rest, data: JSON.parse(data), sha256: createHash('sha256').update(drawing(bytes), 'latin1').digest('hex'), plain: createHash('sha256').update(drawing(sansoul.renderInvoicePdf(invoice)), 'latin1').digest('hex') }]
}))
writeFileSync(new URL('./sansoul-invoices.json', import.meta.url), `${JSON.stringify({ logo: LOGO, address: ADDRESS, sold: SOLD, later: LATER, config: { ...config, logo: undefined, qr: undefined }, buyer, orders, documents }, null, 1)}\n`)

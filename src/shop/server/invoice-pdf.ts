import type { InvoiceBranding } from '../types.ts'
import { formatMoney } from './money.ts'
import { createPdf, textWidth, wrapText } from './pdf.ts'

// Draws an invoice from what was stored with it (`data_json`). The formats are SanSoul's, so the documents of a
// shop that comes from there look the same.

export interface TaxGroup { mode: string, rateBps: number, baseMinor: number, taxMinor: number }

export interface InvoiceLine {
  description: string
  quantity?: number | null
  unitMinor?: number | null
  totalMinor: number
  netMinor: number
  taxMinor: number
  taxMode: string
  taxRateBps: number
}

export interface InvoiceReference { number: string, date: string }

export interface InvoiceCustomer { name: string, address: string[], taxId?: string }

export interface InvoiceData {
  version: 1
  language: string
  // Of a test shop: its numbers are apart from the real ones.
  test?: true
  numberDigits: number
  date: string
  // When it was sold, if it is not the day the document is issued.
  operationDate?: string
  currency: string
  minorUnit: number
  seller: { name: string, taxId: string, address: string[], email?: string, phone?: string }
  customer: InvoiceCustomer
  simplified?: true
  // Prices without tax: a full invoice must show them so. Kept with the document, never deduced later.
  netPrices?: true
  lines: InvoiceLine[]
  // Only in the ones of a quote.
  discount?: InvoiceLine
  shipping: InvoiceLine | null
  taxes: TaxGroup[]
  totalMinor: number
  pricesIncludeTax: boolean | null
  paymentText: string | null
  exemptNote: string | null
  footer: string | null
  rectifies?: InvoiceReference
  replaces?: InvoiceReference & { credit?: true }
  refundOf?: InvoiceReference
}

export interface InvoiceRow {
  id: number
  kind: 'invoice' | 'credit_note'
  order_id: string
  reference: string
  series: string
  // Without it, a draft.
  number: number | null
  issued_at: number
  total_minor: number
  data_json: string
}

const LABELS = {
  es: {
    invoice: 'FACTURA',
    creditNote: 'FACTURA RECTIFICATIVA',
    simplifiedInvoice: 'FACTURA SIMPLIFICADA',
    simplifiedCreditNote: 'FACTURA RECTIFICATIVA SIMPLIFICADA',
    number: 'Nº',
    date: 'Fecha',
    customer: 'CLIENTE',
    taxId: 'NIF',
    concept: 'Concepto',
    quantity: 'Cant.',
    price: 'Precio',
    amount: 'Importe',
    base: 'Base imponible',
    vat: 'IVA',
    exemptBase: 'Base exenta',
    total: 'TOTAL',
    payment: 'Forma de pago',
    inclusive: 'Precios con IVA incluido.',
    exclusive: 'Precios sin IVA.',
    rectifies: 'Rectifica la factura',
    replaces: 'Sustituye a la factura simplificada',
    replacesCredit: 'Sustituye a la factura rectificativa simplificada',
    refundOf: 'Devolución de la factura',
    operationDate: 'Fecha de la operación',
    draft: 'BORRADOR',
    draftNumber: 'sin asignar (serie {series})',
    draftNote: 'Borrador sin validez fiscal: el número y la fecha se asignan al emitir la factura.',
    partialRefund: 'Devolución parcial del pedido',
    shipping: 'Envío',
    discount: 'Descuento',
    paid: 'Pagado con tarjeta',
    paidTransfer: 'Pagado por transferencia'
  },
  en: {
    invoice: 'INVOICE',
    creditNote: 'CREDIT NOTE',
    simplifiedInvoice: 'SIMPLIFIED INVOICE',
    simplifiedCreditNote: 'SIMPLIFIED CREDIT NOTE',
    number: 'No.',
    date: 'Date',
    customer: 'CUSTOMER',
    taxId: 'Tax ID',
    concept: 'Description',
    quantity: 'Qty',
    price: 'Price',
    amount: 'Amount',
    base: 'Taxable amount',
    vat: 'VAT',
    exemptBase: 'Exempt amount',
    total: 'TOTAL',
    payment: 'Payment',
    inclusive: 'Prices include VAT.',
    exclusive: 'Prices exclude VAT.',
    rectifies: 'Corrects invoice',
    replaces: 'Replaces simplified invoice',
    replacesCredit: 'Replaces simplified credit note',
    refundOf: 'Refund of invoice',
    operationDate: 'Date of supply',
    draft: 'DRAFT',
    draftNumber: 'not assigned (series {series})',
    draftNote: 'Draft without fiscal validity: number and date are assigned when the invoice is issued.',
    partialRefund: 'Partial refund of the order',
    shipping: 'Shipping',
    discount: 'Discount',
    paid: 'Paid by card',
    paidTransfer: 'Paid by bank transfer'
  }
}

export type InvoiceLabels = typeof LABELS.es
export const labelsFor = (language: string): InvoiceLabels => language === 'en' ? LABELS.en : LABELS.es

export const displayDate = (isoDate: string) => isoDate.split('-').reverse().join('/')

export const numberText = (series: string, number: number | null, digits?: number) => `${series}-${String(number).padStart(digits || 4, '0')}`
export const invoiceNumber = (row: Pick<InvoiceRow, 'series' | 'number'>, data: Pick<InvoiceData, 'numberDigits'>) => numberText(row.series, row.number, data.numberDigits)

export const invoiceFilename = (row: InvoiceRow) => row.number === null ? 'borrador.pdf' : `${invoiceNumber(row, JSON.parse(row.data_json)).replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`

export const rateText = (rateBps: number, language: string) => `${String(rateBps / 100).replace('.', language === 'es' ? ',' : '.')} %`

// Without a tax ID it is a simplified invoice; the ones issued before that existed say nothing.
function titleOf (labels: InvoiceLabels, data: InvoiceData, credit: boolean): string {
  if (data.simplified && !data.customer.taxId) return credit ? labels.simplifiedCreditNote : labels.simplifiedInvoice
  return credit ? labels.creditNote : labels.invoice
}

const MARGIN = 50
const RIGHT = 595.28 - MARGIN
const BOTTOM = 780
const LOGO_MAX_HEIGHT = 44
const LOGO_MAX_WIDTH = 170
const QR_SIZE = 66

// Unit price without tax, with the decimals it takes to give the net line back.
function netUnitPrice (netMinor: number, quantity: number, { currency, minorUnit, language }: Drawing['data']): string {
  // On the absolute amount, so a refund prints the price of its invoice.
  const net = Math.abs(netMinor)
  let extra = 0
  while (extra < 6 && Math.round(Math.round(net * 10 ** extra / quantity) * quantity / 10 ** extra) !== net) extra++
  return formatMoney(Math.sign(netMinor) * Math.round(net * 10 ** extra / quantity), currency, minorUnit + extra, language)
}

type Lines = Array<string | false | null | undefined>
// What every document has: an invoice, or a quote (quote-document.ts).
export interface Drawing {
  data: Pick<InvoiceData, 'language' | 'currency' | 'minorUnit' | 'seller' | 'customer' | 'netPrices' | 'lines' | 'discount' | 'shipping' | 'taxes' | 'totalMinor'>
  title: string
  number: string
  created: Date
  draft?: boolean
  // Below the title, and at the end.
  head: Lines
  notes: Lines
}

// The logo and the QR are not part of the stored document: they are the shop's of today.
export function renderInvoicePdf (row: InvoiceRow, branding: InvoiceBranding = {}): Uint8Array {
  const data = JSON.parse(row.data_json) as InvoiceData
  const labels = labelsFor(data.language)
  const draft = row.number === null
  const number = draft ? labels.draftNumber.replace('{series}', row.series) : invoiceNumber(row, data)
  const reference = ({ number, date }: InvoiceReference) => `${number} (${displayDate(date)})`
  const { rectifies, replaces, refundOf } = data
  return drawDocument({
    data,
    title: titleOf(labels, data, row.kind === 'credit_note'),
    number,
    created: new Date(row.issued_at * 1000),
    draft,
    head: [
      `${labels.number} ${number}`,
      `${labels.date}: ${displayDate(data.date)}`,
      data.operationDate && `${labels.operationDate}: ${displayDate(data.operationDate)}`,
      // In two lines: one would run into the seller's address.
      ...(!replaces ? [] : !replaces.credit ? [`${labels.replaces} ${reference(replaces)}`] : [labels.replacesCredit, reference(replaces), refundOf && `${labels.refundOf} ${reference(refundOf)}`]),
      rectifies && `${labels.rectifies} ${reference(rectifies)}`
    ],
    notes: [
      draft && labels.draftNote,
      data.paymentText && `${labels.payment}: ${data.paymentText}`,
      data.pricesIncludeTax === true ? labels.inclusive : data.pricesIncludeTax === false ? labels.exclusive : null,
      data.exemptNote,
      data.footer
    ]
  }, branding)
}

export function drawDocument ({ data, title, number, created, draft = false, head, notes }: Drawing, branding: InvoiceBranding = {}): Uint8Array {
  const labels = labelsFor(data.language)
  const money = (minor: number) => formatMoney(minor, data.currency, data.minorUnit, data.language)
  const pdf = createPdf({ title: `${title} ${number}`, author: data.seller.name, created })
  const addPage = () => {
    const added = pdf.addPage()
    if (draft) added.text(labels.draft, (MARGIN + RIGHT) / 2, 560, { size: 84, bold: true, align: 'center', gray: 0.85 })
    return added
  }
  let page = addPage()

  // Header: logo and seller on the left, title and number on the right.
  let y = 62
  const { logo, qr } = branding
  if (logo) {
    const height = Math.min(LOGO_MAX_HEIGHT, LOGO_MAX_WIDTH * logo.height / logo.width)
    page.vector(logo.ops, MARGIN, 40, height * logo.width / logo.height, height, { sourceWidth: logo.width, sourceHeight: logo.height })
    y = 40 + height + 22
  }
  page.text(data.seller.name, MARGIN, y, { size: 14, bold: true })
  for (const line of [...data.seller.address, data.seller.taxId && `${labels.taxId}: ${data.seller.taxId}`, data.seller.email, data.seller.phone]) {
    if (!line) continue
    y += 13
    page.text(line, MARGIN, y, { size: 9, gray: 0.25 })
  }
  let titleY = 62
  page.text(title, RIGHT, titleY, { size: 18, bold: true, align: 'right' })
  for (const line of head) {
    if (!line) continue
    titleY += 15
    page.text(line, RIGHT, titleY, { size: 10, align: 'right' })
  }
  y = Math.max(y, titleY) + 30

  page.rect(MARGIN, y - 11, RIGHT - MARGIN, 16, { gray: 0.92 })
  page.text(labels.customer, MARGIN + 5, y, { size: 9, bold: true })
  y += 17
  for (const line of [data.customer.name, ...data.customer.address, data.customer.taxId && `${labels.taxId}: ${data.customer.taxId}`]) {
    if (!line) continue
    for (const part of wrapText(line, 10, false, RIGHT - MARGIN - 10)) {
      page.text(part, MARGIN + 5, y, { size: 10 })
      y += 13
    }
  }
  y += 14

  // Lines.
  const columns = { concept: MARGIN + 5, quantity: 350, price: 450, amount: RIGHT - 5 }
  const header = () => {
    page.rect(MARGIN, y - 11, RIGHT - MARGIN, 16, { gray: 0.92 })
    page.text(labels.concept, columns.concept, y, { size: 9, bold: true })
    page.text(labels.quantity, columns.quantity, y, { size: 9, bold: true, align: 'right' })
    page.text(labels.price, columns.price, y, { size: 9, bold: true, align: 'right' })
    page.text(labels.amount, columns.amount, y, { size: 9, bold: true, align: 'right' })
    y += 18
  }
  const newPage = () => {
    page = addPage()
    y = 62
  }
  header()
  for (const line of [...data.lines, data.discount, data.shipping]) {
    if (!line) continue
    const wrapped = wrapText(line.description, 9.5, false, columns.quantity - 40 - columns.concept)
    const height = wrapped.length * 12 + 6
    if (y + height > BOTTOM) {
      newPage()
      header()
    }
    wrapped.forEach((part, index) => page.text(part, columns.concept, y + index * 12, { size: 9.5 }))
    if (line.quantity) {
      page.text(String(line.quantity), columns.quantity, y, { size: 9.5, align: 'right' })
      page.text(data.netPrices ? netUnitPrice(line.netMinor, line.quantity, data) : money(line.unitMinor!), columns.price, y, { size: 9.5, align: 'right' })
    }
    page.text(money(data.netPrices ? line.netMinor : line.totalMinor), columns.amount, y, { size: 9.5, align: 'right' })
    y += height
    // Halfway between the two rows: capitals with an accent are almost 9 points high.
    page.line(MARGIN, y - 11.5, RIGHT, y - 11.5, { width: 0.4, gray: 0.8 })
  }
  y += 6

  // Taxes by rate and the total.
  const totals = data.taxes.flatMap(group => group.mode === 'exempt'
    ? [[labels.exemptBase, money(group.baseMinor)]]
    : [[`${labels.base} (${rateText(group.rateBps, data.language)})`, money(group.baseMinor)], [`${labels.vat} ${rateText(group.rateBps, data.language)}`, money(group.taxMinor)]])
  if (y + Math.max(totals.length * 14 + 40, qr ? QR_SIZE + 16 : 0) > BOTTOM) newPage()
  if (qr) {
    // Below the last line, with a quiet zone of at least four modules.
    const top = y + 2
    page.vector(qr.ops, MARGIN, top, QR_SIZE, QR_SIZE, { sourceWidth: qr.size, sourceHeight: qr.size })
    const address = qr.text.replace(/^https:\/\//, '').replace(/\/$/, '')
    // Centred, unless it is wider than the code: it would leave the page by the left.
    page.text(address, Math.max(MARGIN + textWidth(address, 7.5) / 2, MARGIN + QR_SIZE / 2), top + QR_SIZE + 10, { size: 7.5, align: 'center', gray: 0.35 })
  }
  const totalsTop = y
  for (const [label, value] of totals) {
    page.text(label, columns.price + 20, y, { size: 9.5, align: 'right' })
    page.text(value, columns.amount, y, { size: 9.5, align: 'right' })
    y += 14
  }
  page.line(columns.price - 70, y - 8, RIGHT, y - 8, { width: 0.8 })
  y += 8
  page.text(labels.total, columns.price + 20, y, { size: 12, bold: true, align: 'right' })
  page.text(money(data.totalMinor), columns.amount, y, { size: 12, bold: true, align: 'right' })
  y = Math.max(y + 30, qr ? totalsTop + QR_SIZE + 40 : 0)

  for (const note of notes) {
    if (!note) continue
    const wrapped = wrapText(note, 9, false, RIGHT - MARGIN)
    if (y + wrapped.length * 12 > 800) newPage()
    for (const line of wrapped) {
      page.text(line, MARGIN, y, { size: 9, gray: 0.2 })
      y += 12
    }
    y += 4
  }
  return pdf.toBytes()
}

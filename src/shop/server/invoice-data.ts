import type { InvoicesConfig, OrderSnapshot, Seller } from '../types.ts'
import { invoiceNumber, labelsFor, rateText } from './invoice-pdf.ts'
import type { InvoiceCustomer, InvoiceData, InvoiceLine, InvoiceRow, TaxGroup } from './invoice-pdf.ts'
import { spread } from './money.ts'
import { regionName } from './regions.ts'
import { localDate } from './time-zones.ts'

// What each document says, without touching the database. Everything comes from the stored order, or from the
// document it corrects.

// The order or the request does not allow this document. Its code is safe to show.
export class InvoiceError extends Error {
  code: string

  constructor (code: string) {
    super(code)
    this.code = code
  }
}

export interface InvoiceOrder {
  id: string
  snapshot_json: string
  amount_total_minor: number
  buyer_name: string | null
  buyer_email: string | null
  recipient_name: string | null
  buyer_business_name: string | null
  buyer_tax_id: string | null
  address_line1: string | null
  address_line2: string | null
  postal_code: string | null
  locality: string | null
  administrative_area: string | null
  country_code: string | null
  // Tax address written in the cart, as JSON.
  billing_address?: string | null
}

const taxKey = (group: { mode: string, rateBps: number }) => `${group.mode}:${group.rateBps}`

export function groupTaxes (entries: InvoiceLine[]): TaxGroup[] {
  const groups = new Map<string, TaxGroup>()
  for (const entry of entries) {
    const key = `${entry.taxMode}:${entry.taxRateBps}`
    const group = groups.get(key) ?? { mode: entry.taxMode, rateBps: entry.taxRateBps, baseMinor: 0, taxMinor: 0 }
    group.baseMinor += entry.netMinor
    group.taxMinor += entry.taxMinor
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => b.rateBps - a.rateBps)
}

// A full invoice shows the unit price without tax (art. 6.1.f RD 1619/2012).
const withNetPrices = (data: InvoiceData): InvoiceData => ({ ...data, netPrices: true, pricesIncludeTax: data.taxes.some(group => group.mode !== 'exempt') ? false : data.pricesIncludeTax })

// Dated the day it is issued. When it was sold goes apart, only if it was another day.
const dates = (config: InvoicesConfig, issuedAt: number, operation: string): Pick<InvoiceData, 'date' | 'operationDate'> => {
  const date = localDate(issuedAt, config.timezone)
  return { date, ...(operation === date ? {} : { operationDate: operation }) }
}

export function buildInvoiceData ({ order, seller, config, issuedAt, paidAt = issuedAt }: { order: InvoiceOrder, seller: Seller, config: InvoicesConfig, issuedAt: number, paidAt?: number }): InvoiceData {
  const { totals, items, test, quote, paymentText } = JSON.parse(order.snapshot_json) as OrderSnapshot
  if (!Array.isArray(totals?.lines) || !totals.shippingTax || totals.lines.length !== items?.length) throw new InvoiceError('invoice_totals_missing')
  const labels = labelsFor(config.language)
  const lines = items.map((item, index): InvoiceLine => {
    const tax = totals.lines[index]
    if (tax.productId !== item.productId) throw new InvoiceError('invoice_totals_missing')
    return {
      // A line a quote added by hand is printed as it was written.
      description: item.productId ? config.itemLabel.replaceAll('{name}', item.name || item.sku!).replaceAll('{sku}', item.sku!).replaceAll('{code}', item.code || item.sku!) : item.name,
      quantity: item.quantity,
      unitMinor: item.unitAmountMinor,
      totalMinor: item.lineTotalMinor,
      netMinor: tax.netMinor,
      taxMinor: tax.taxMinor,
      taxMode: tax.taxMode,
      taxRateBps: tax.taxRateBps
    }
  })
  const shipping: InvoiceLine | null = totals.shippingBaseMinor > 0
    ? {
        description: config.shippingLabel || labels.shipping,
        totalMinor: totals.shippingBaseMinor,
        netMinor: totals.shippingNetMinor,
        taxMinor: totals.shippingTaxMinor,
        taxMode: totals.shippingTax.mode,
        taxRateBps: totals.shippingTax.rateBps
      }
    : null
  const discount: InvoiceLine | null = totals.discountMinor
    ? {
        description: labels.discount,
        totalMinor: -totals.discountMinor,
        netMinor: -totals.discountNetMinor!,
        taxMinor: minus(totals.discountTaxMinor!),
        taxMode: totals.discountTax!.mode,
        taxRateBps: totals.discountTax!.rateBps
      }
    : null
  const entries = [...lines, ...(discount ? [discount] : []), ...(shipping ? [shipping] : [])]
  const taxes = groupTaxes(entries)
  const sum = taxes.reduce((total, group) => total + group.baseMinor + group.taxMinor, 0)
  if (sum !== totals.totalMinor || sum !== order.amount_total_minor) throw new InvoiceError('invoice_total_mismatch')
  const modes = new Set(entries.map(entry => entry.taxMode))
  // A company gave its tax ID when buying: the invoice is in its name and with its tax address.
  const taxId = order.buyer_tax_id || null
  const data: InvoiceData = {
    version: 1,
    language: config.language,
    ...(test ? { test } : {}),
    numberDigits: config.digits,
    ...dates(config, issuedAt, localDate(paidAt, config.timezone)),
    currency: totals.currency,
    minorUnit: totals.minorUnit,
    seller,
    customer: {
      name: (taxId && order.buyer_business_name) || order.buyer_name || order.recipient_name || order.buyer_email || '',
      address: taxId && order.billing_address ? JSON.parse(order.billing_address) as string[] : [
        order.address_line1,
        order.address_line2,
        [order.postal_code, order.locality].filter(Boolean).join(' '),
        regionName(order.country_code, order.administrative_area),
        order.country_code && (config.countries[order.country_code] ?? quote?.countryName ?? order.country_code)
      ].filter((line): line is string => Boolean(line)),
      ...(taxId ? { taxId } : {})
    },
    ...(taxId ? {} : { simplified: true }),
    lines,
    ...(discount ? { discount } : {}),
    shipping,
    taxes,
    totalMinor: totals.totalMinor,
    pricesIncludeTax: modes.size === 1 && modes.has('inclusive') ? true : modes.size === 1 && modes.has('exclusive') ? false : null,
    // The one of the shop speaks of its card payments.
    paymentText: paymentText ?? (config.paymentText === null ? null : config.paymentText ?? labels.paid),
    // The one of the rule the sale was made with; the shop's general one if it had none.
    exemptNote: modes.has('exempt') ? totals.exemptNote ?? config.exemptNote ?? null : null,
    footer: config.footer || null
  }
  return taxId ? withNetPrices(data) : data
}

// Its data as the base of a new document, which follows today's rules even if the invoice is older.
function creditSource (invoice: InvoiceRow): InvoiceData {
  const data = JSON.parse(invoice.data_json) as InvoiceData
  return data.customer?.taxId ? withNetPrices(data) : data
}

const minus = (value: number) => value ? -value : 0
const negate = (line: InvoiceLine): InvoiceLine => ({ ...line, ...(line.unitMinor == null ? {} : { unitMinor: minus(line.unitMinor) }), totalMinor: minus(line.totalMinor), netMinor: minus(line.netMinor), taxMinor: minus(line.taxMinor) })
const negateGroup = (group: TaxGroup): TaxGroup => ({ ...group, baseMinor: minus(group.baseMinor), taxMinor: minus(group.taxMinor) })

interface CreditContext { invoice: InvoiceRow, config: InvoicesConfig, issuedAt: number, refundedAt?: number }

function creditNote ({ invoice, config, issuedAt, refundedAt = issuedAt }: CreditContext, lines: InvoiceLine[], shipping: InvoiceLine | null, taxes: TaxGroup[], discount?: InvoiceLine): InvoiceData {
  const { discount: _discount, operationDate: _operation, ...data } = creditSource(invoice)
  return {
    ...data,
    numberDigits: config.digits,
    ...dates(config, issuedAt, localDate(refundedAt, config.timezone)),
    lines,
    ...(discount ? { discount } : {}),
    shipping,
    taxes,
    totalMinor: taxes.reduce((sum, group) => sum + group.baseMinor + group.taxMinor, 0),
    // «Paid by card» would read as a payment.
    paymentText: null,
    rectifies: { number: invoiceNumber(invoice, data), date: data.date }
  }
}

// Everything at once: the invoice, in negative.
export function buildCreditNoteData (context: CreditContext): InvoiceData {
  const data = creditSource(context.invoice)
  return creditNote(context, data.lines.map(negate), data.shipping && negate(data.shipping), data.taxes.map(negateGroup), data.discount && negate(data.discount))
}

export interface RefundedUnits {
  // Position of the line in the invoice, or `shipping`.
  line: number | 'shipping'
  quantity: number
  // Units of the same line returned before.
  before: number
}

// Some units of some lines, each with its own tax. A line that does not divide exactly spreads its cents as the
// refund did (refunds.ts), so returning it unit by unit adds up to the line.
export function buildItemCreditNoteData (context: CreditContext, units: RefundedUnits[]): InvoiceData {
  const data = creditSource(context.invoice)
  const share = (total: number, { quantity, before }: RefundedUnits, of: number) => Math.round(total * (before + quantity) / of) - Math.round(total * before / of)
  const amounts = (line: InvoiceLine, grossMinor: number, taxMinor: number) => ({ totalMinor: line.taxMode === 'exclusive' ? grossMinor - taxMinor : grossMinor, netMinor: grossMinor - taxMinor, taxMinor })
  const part = (line: InvoiceLine, entry: RefundedUnits, taxMinor = share(line.taxMinor, entry, line.quantity || 1)): InvoiceLine =>
    ({ ...line, ...(line.quantity ? { quantity: entry.quantity } : {}), ...amounts(line, share(line.netMinor + line.taxMinor, entry, line.quantity || 1), taxMinor) })
  const returned = units.find(entry => entry.line === 'shipping')
  const shipping = returned && data.shipping ? part(data.shipping, returned) : null
  // What the discount had taken from each line (refunds.ts), and from its tax.
  const less = spread(-(data.discount ? data.discount.netMinor + data.discount.taxMinor : 0), data.lines.map(line => line.netMinor + line.taxMinor))
  const lessTax = spread(-(data.discount?.taxMinor ?? 0), data.lines.map(line => line.taxMinor))
  let [grossMinor, discountTax] = [0, 0]
  const lines = units.filter(entry => entry.line !== 'shipping').map(entry => {
    const index = entry.line as number
    const line = data.lines[index]
    const of = line.quantity || 1
    // The tax that is really returned is rounded once, on what was paid: it is never negative nor loses a cent.
    const taxMinor = share(line.taxMinor - lessTax[index], entry, of)
    const gross = line.netMinor + line.taxMinor
    const taken = share(gross - less[index], entry, of) - share(gross, entry, of)
    if (!taken) return part(line, entry, taxMinor)
    const full = part(line, entry)
    grossMinor += taken
    discountTax += taxMinor - full.taxMinor
    return full
  })
  const discount = data.discount && grossMinor ? { ...data.discount, ...amounts(data.discount, grossMinor, discountTax) } : null
  const entries = [...lines, ...(discount ? [discount] : []), ...(shipping ? [shipping] : [])]
  return creditNote(context, lines.map(negate), shipping && negate(shipping), groupTaxes(entries).map(negateGroup), discount ? negate(discount) : undefined)
}

// What each rate of the invoice has not had returned yet.
export function openTaxes (invoice: InvoiceRow, notes: Array<Pick<InvoiceRow, 'data_json'>>): TaxGroup[] {
  const credited = notes.flatMap(note => (JSON.parse(note.data_json) as InvoiceData).taxes)
  return creditSource(invoice).taxes.map(group => credited.filter(other => taxKey(other) === taxKey(group))
    .reduce((left, other) => ({ ...left, baseMinor: left.baseMinor + other.baseMinor, taxMinor: left.taxMinor + other.taxMinor }), group))
}

// Money returned without saying for what (from Stripe). Each rate takes a share in proportion to what it has
// left, and the one that completes the invoice, exactly what is left of each.
export function buildAmountCreditNoteData (context: CreditContext, amountMinor: number, taxes: TaxGroup[]): InvoiceData {
  const { language } = creditSource(context.invoice)
  const labels = labelsFor(language)
  const open = taxes.filter(group => group.baseMinor + group.taxMinor > 0)
  const remaining = open.reduce((total, group) => total + group.baseMinor + group.taxMinor, 0)
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > remaining) throw new InvoiceError('credit_note_amount_invalid')
  let groups = open
  if (amountMinor < remaining) {
    const shares = open.map((group, index) => {
      const exact = amountMinor * (group.baseMinor + group.taxMinor)
      return { index, minor: Math.floor(exact / remaining), rest: exact % remaining }
    })
    let left = amountMinor - shares.reduce((total, share) => total + share.minor, 0)
    for (const share of [...shares].sort((a, b) => b.rest - a.rest || a.index - b.index)) {
      if (!left) break
      share.minor++
      left--
    }
    groups = open.map((group, index) => {
      const gross = shares[index].minor
      const taxMinor = Math.round(group.taxMinor * gross / (group.baseMinor + group.taxMinor))
      return { ...group, baseMinor: gross - taxMinor, taxMinor }
    }).filter(group => group.baseMinor + group.taxMinor > 0)
  }
  const lines = groups.map((group): InvoiceLine => ({
    description: groups.length > 1 ? `${labels.partialRefund} (${group.mode === 'exempt' ? labels.exemptBase : `${labels.vat} ${rateText(group.rateBps, language)}`})` : labels.partialRefund,
    quantity: null,
    unitMinor: null,
    totalMinor: minus(group.baseMinor + group.taxMinor),
    netMinor: minus(group.baseMinor),
    taxMinor: minus(group.taxMinor),
    taxMode: group.mode,
    taxRateBps: group.rateBps
  }))
  return creditNote(context, lines, null, groups.map(negateGroup))
}

export interface FiscalBuyer { taxId: string, name?: string, address?: string[] }

// The full invoice that takes the place of a simplified one when the buyer gives a tax ID later. It is not a
// correction (art. 15.6 RD 1619/2012): the amounts are the same and the simplified one stays on file.
export function buildReplacementData (invoice: InvoiceRow, buyer: FiscalBuyer, config: InvoicesConfig, issuedAt: number): InvoiceData {
  const { simplified, ...data } = JSON.parse(invoice.data_json) as InvoiceData
  if (!simplified || data.customer.taxId) throw new InvoiceError('replacement_not_simplified')
  const customer: InvoiceCustomer = { name: buyer.name || data.customer.name, address: buyer.address ?? data.customer.address, taxId: buyer.taxId }
  if (!customer.name || customer.name.includes('@') || !customer.address.length) throw new InvoiceError('replacement_customer_incomplete')
  return {
    ...withNetPrices(data),
    numberDigits: config.digits,
    ...dates(config, issuedAt, data.operationDate ?? data.date),
    customer,
    replaces: { number: invoiceNumber(invoice, data), date: data.date }
  }
}

// A refund after that: the credit note corrects the simplified invoice, and this negative full invoice takes its
// place for the buyer (AEAT, developer FAQ of VERI*FACTU, 26, cases 2 and 3).
export function buildReplacementCreditData (credit: InvoiceRow, replacement: InvoiceRow, config: InvoicesConfig, issuedAt: number): InvoiceData {
  const { simplified: _simplified, rectifies: _rectifies, ...data } = JSON.parse(credit.data_json) as InvoiceData
  const own = JSON.parse(replacement.data_json) as InvoiceData
  return {
    ...withNetPrices(data),
    numberDigits: config.digits,
    ...dates(config, issuedAt, data.operationDate ?? data.date),
    customer: own.customer,
    replaces: { number: invoiceNumber(credit, data), date: data.date, credit: true },
    refundOf: { number: invoiceNumber(replacement, own), date: own.date }
  }
}

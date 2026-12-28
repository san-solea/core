import { escapeHtml } from '../../server/forms/render.ts'
import type { Catalog, NoticeKind, OrderSnapshot } from '../types.ts'
import { validTaxId } from './fiscal-buyer.ts'
import { invoiceNumber } from './invoice-pdf.ts'
import type { InvoiceData, InvoiceRow } from './invoice-pdf.ts'
import { formatMoney } from './money.ts'
import { regionName } from './regions.ts'
import { buyerText, merchantText } from './notice-texts.ts'
import type { BuyerText } from './notice-texts.ts'

// An order with what its mails need. The personal data may be missing: not arrived yet, or already erased.
export interface NoticeOrder {
  fulfillment_status: string
  id: string
  currency: string
  amount_total_minor: number
  refund_amount_minor: number
  payment_intent_id: string | null
  snapshot_json: string
  buyer_name: string | null
  buyer_email: string | null
  buyer_phone: string | null
  recipient_name: string | null
  address_line1: string | null
  address_line2: string | null
  locality: string | null
  administrative_area: string | null
  postal_code: string | null
  country_code: string | null
  buyer_business_name: string | null
  buyer_tax_id: string | null
  recipient_phone: string | null
  delivery_notes: string | null
  id_document: string | null
  billing_address: string | null
  rate_json: string | null
  carrier: string | null
  tracking: string | null
}

export interface RenderedNotice { subject: string, text: string, html: string }

export type Row = [label: string, value: string | null | undefined, link?: string]
export type Block = { text: string, html?: string } | { title?: string, rows: Row[] }

const FONT = 'font-family:Arial,sans-serif;font-size:15px;line-height:1.5'
const CELL = 'padding:6px 10px 6px 0;border-bottom:1px solid #e5e5e5;vertical-align:top;text-align:left'

const isLink = (value: string) => /^https:\/\/[^\s"<>]+$/i.test(value)

// One content, two versions: the same rows as a table and as plain text.
export function compose (subject: string, blocks: Block[]): RenderedNotice {
  const html: string[] = []
  const text: string[] = []
  for (const block of blocks) {
    if ('text' in block) {
      html.push(block.html ?? `<p>${escapeHtml(block.text)}</p>`)
      text.push(block.text)
      continue
    }
    const rows = block.rows.filter(([, value]) => value)
    if (!rows.length) continue
    const cell = (value: string, link?: string) => link || isLink(value) ? `<a href="${escapeHtml(link ?? value)}">${escapeHtml(value)}</a>` : escapeHtml(value).replaceAll('\n', '<br>')
    html.push(`${block.title ? `<p><strong>${escapeHtml(block.title)}</strong></p>` : ''}<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;${FONT}">${rows.map(([label, value, link]) => `<tr><td style="${CELL}">${escapeHtml(label)}</td><td style="${CELL}">${cell(value!, link)}</td></tr>`).join('')}</table>`)
    text.push([...(block.title ? [`${block.title}:`] : []), ...rows.map(([label, value, link]) => `${label}: ${value!.replaceAll('\n', ', ')}${link ? ` (${link})` : ''}`)].join('\n'))
  }
  return { subject, text: `${text.join('\n\n')}\n`, html: `<div style="${FONT}">${html.join('')}</div>` }
}

const snapshotOf = (order: NoticeOrder) => JSON.parse(order.snapshot_json) as OrderSnapshot
export const shortId = (id: string) => id.slice(0, 8).toUpperCase()

function amounts (order: NoticeOrder, snapshot: OrderSnapshot, language: string, labels: BuyerText): Row[] {
  const money = (minor: number) => formatMoney(minor, order.currency, snapshot.minorUnit ?? 2, language)
  const { totals } = snapshot
  return [
    ...snapshot.items.map((item): Row => [`${item.quantity} × ${item.name}`, money(item.lineTotalMinor)]),
    ...(totals?.discountMinor ? [[labels.discount, money(-totals.discountMinor)] as Row] : []),
    ...(totals?.shippingBaseMinor ? [[labels.shipping, money(totals.shippingBaseMinor)] as Row] : []),
    ...(totals?.addedTaxMinor ? [[labels.tax, money(totals.addedTaxMinor)] as Row] : []),
    [labels.total, money(order.amount_total_minor)],
    ...(totals && totals.taxMinor > totals.addedTaxMinor ? [[labels.taxIncluded, money(totals.taxMinor - totals.addedTaxMinor)] as Row] : []),
    ...(order.refund_amount_minor ? [[labels.refunded, money(order.refund_amount_minor)] as Row] : [])
  ]
}

const regionOf = (order: NoticeOrder) => {
  const region = regionName(order.country_code, order.administrative_area)
  return region === order.locality ? null : region
}

const address = (order: NoticeOrder) => [
  order.recipient_name || order.buyer_name,
  order.address_line1,
  order.address_line2,
  [order.postal_code, order.locality].filter(Boolean).join(' '),
  regionOf(order),
  order.country_code
].filter(Boolean).join('\n')

const pick = <T>(texts: Record<string, T> | undefined, language: string, fallback: string): T | undefined => texts && (texts[language] ?? texts['*'] ?? texts[fallback])

export function buyerNotice (kind: NoticeKind, order: NoticeOrder, catalog: Catalog, site: string, refundedMinor: number | null = null): RenderedNotice {
  const snapshot = snapshotOf(order)
  const language = snapshot.locale ?? catalog.defaultLocale
  const t = buyerText(language)
  const money = (minor: number) => formatMoney(minor, order.currency, snapshot.minorUnit ?? 2, language)
  const own = catalog.notices.texts?.[kind]
  const values: Record<string, string> = { site, name: order.buyer_name ?? '', order: shortId(order.id), total: money(order.amount_total_minor) }
  const fill = (text: string, html = false) => text.replace(/\{(site|name|order|total)\}/g, (_, key: string) => html ? escapeHtml(values[key]) : values[key])
  const part = (name: 'intro' | 'outro'): Block | undefined => {
    const text = pick(own?.[name], language, catalog.defaultLocale)
    return text && { text: fill(text.text), html: fill(text.html, true) }
  }
  const subject = pick(own?.subject, language, catalog.defaultLocale)
  const intro = part('intro')
  return compose(subject ? fill(subject) : `${t.subject[kind]} · ${site}`, [
    ...(intro ? [intro] : [{ text: t.greeting(order.buyer_name ?? '') }, { text: t.intro[kind] }]),
    kind === 'shipped'
      ? { rows: [[t.order, shortId(order.id)], [t.carrier, order.carrier], [t.tracking, order.tracking]] }
      : kind === 'refunded'
        ? { rows: [[t.order, shortId(order.id)], [t.refunded, money(refundedMinor ?? order.refund_amount_minor)]] }
        // Without what was refunded: this mail tells the purchase.
        : { rows: [[t.order, shortId(order.id)], ...amounts({ ...order, refund_amount_minor: 0 }, snapshot, language, t)] },
    ...(kind === 'refunded' ? [] : [{ rows: [[t.shipTo, order.address_line1 ? address(order) : null]] as Row[] }]),
    part('outro') ?? { text: t.reply }
  ])
}

// Short: what matters is the document it carries.
export function documentNotice (invoice: InvoiceRow, order: NoticeOrder, catalog: Catalog, site: string): RenderedNotice {
  const data = JSON.parse(invoice.data_json) as InvoiceData
  const language = snapshotOf(order).locale ?? catalog.defaultLocale
  const t = buyerText(language)
  // Also the negative full invoice, which for the buyer is a refund.
  const [subject, intro] = t.document[data.totalMinor < 0 ? 'credit' : 'invoice']
  const number = invoiceNumber(invoice, data)
  return compose(`${subject} ${number} · ${site}`, [
    { text: t.greeting(order.buyer_name ?? '') },
    { text: intro },
    { rows: [[t.number, number], [t.order, shortId(order.id)], [t.total, formatMoney(data.totalMinor, data.currency, data.minorUnit, language)]] },
    { text: t.reply }
  ])
}

export function merchantNotice (type: string, order: NoticeOrder, catalog: Catalog, site: string): RenderedNotice {
  const snapshot = snapshotOf(order)
  const { language } = catalog.notices
  const m = merchantText(language)
  const labels = buyerText(language)
  const [subject, explain] = m.events[type]
  // Only to prepare the order: a refund does not need the address again.
  const full = catalog.notices.merchant === 'full' && !['payment.partially_refunded', 'payment.refunded'].includes(type)
  // What has to be done by hand with this order, before sending it.
  const todo = full || catalog.notices.merchant === 'summary' && !type.includes('refund')
    ? [
        ...(order.rate_json && JSON.parse(order.rate_json).status === 'failed' ? [m.reserve] : []),
        ...(snapshot.totals?.destination.idDocument && !(order.id_document && validTaxId(order.id_document)) ? [m.wrongDocument] : []),
        ...(snapshot.faceInvoice ? [m.face] : [])
      ]
    : []
  const panel = `${catalog.origin}/admin/orders/#${order.id}`
  return compose(`${subject} ${shortId(order.id)} · ${site}`, [
    { text: explain },
    ...todo.map(text => ({ text })),
    { rows: amounts(order, snapshot, language, labels) },
    ...(full
      ? [{ title: m.buyer, rows: [[m.name, order.buyer_name], [m.company, order.buyer_business_name], [m.taxId, order.buyer_tax_id], [m.taxAddress, order.billing_address && (JSON.parse(order.billing_address) as string[]).join('\n')], [m.email, order.buyer_email], [m.phone, order.buyer_phone], [labels.shipTo, order.address_line1 ? address(order) : null], [m.recipientPhone, order.recipient_phone], [m.idDocument, order.id_document], [m.notes, order.delivery_notes]] as Row[] }]
      : [{ rows: [[m.place, [order.postal_code, order.country_code].filter(Boolean).join(' · ')]] as Row[] }, { text: m.noDetails }]),
    { rows: [[m.payment, order.payment_intent_id], [labels.quote, snapshot.quote?.reference], [m.transfer, snapshot.paymentMethod === 'transfer' ? snapshot.paymentText : null], [labels.order, m.panel, panel]] }
  ])
}

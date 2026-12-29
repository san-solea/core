import { escapeHtml } from '../../server/forms/render.ts'
import type { ShopEnv } from '../types.ts'
import { requireOpenShop } from './approval.ts'
import { groupTaxes } from './invoice-data.ts'
import { displayDate, drawDocument, labelsFor, rateText } from './invoice-pdf.ts'
import type { InvoiceLine } from './invoice-pdf.ts'
import { formatMoney } from './money.ts'
import { compose } from './notice-mail.ts'
import type { RenderedNotice } from './notice-mail.ts'
import { DAY, cardAccepted, customerAddress, quoteReference } from './quotes.ts'
import type { QuoteData, QuoteRow, QuotesCatalog } from './quotes.ts'
import { localDate } from './time-zones.ts'

// How a quote is shown: its PDF, its mail and its lines, which its page shares.

const TEXT = {
  es: {
    title: 'FACTURA PROFORMA',
    validUntil: 'Válida hasta',
    delivery: 'Plazo de envío',
    subtotal: 'Subtotal',
    shipping: 'Envío',
    discount: 'Descuento',
    tax: 'IVA',
    taxIncluded: 'IVA incluido',
    exempt: 'Sin IVA',
    total: 'Total',
    card: 'Pago con tarjeta: con el enlace del correo que acompaña a esta proforma.',
    transferNote: (iban: string, holder: string, reference: string) => `Transferencia bancaria: IBAN ${iban} (titular: ${holder}). Concepto: ${reference}.`,
    notInvoice: 'Este documento no es una factura. La factura se emite al recibir el pago.',
    subject: (reference: string, site: string) => `Tu presupuesto ${reference} · ${site}`,
    greeting: (name: string) => `Hola, ${name}:`,
    intro: 'Te enviamos el presupuesto que nos pediste. Va también en el PDF adjunto (factura proforma).',
    pay: (total: string) => `Pagar ${total} con tarjeta`,
    transfer: 'O por transferencia bancaria',
    transferAlone: 'Se paga por transferencia bancaria',
    holder: 'Titular',
    concept: 'Concepto',
    transferAfter: 'Cuando la recibamos, te confirmamos el pedido.',
    onlyOne: 'Si haces la transferencia, no pagues también con tarjeta.',
    noPayment: 'Responde a este correo y te decimos cómo pagar.',
    terms: 'Al pagar aceptas las condiciones de compra:',
    reply: 'Si quieres cambiar algo, responde a este correo.',
    page: {
      title: (reference: string) => `Presupuesto ${reference}`,
      secure: 'El pago se hace en la página segura de Stripe.',
      accept: ['Acepto las ', 'condiciones de compra', ''],
      acceptFirst: 'Marca la casilla de las condiciones de compra para seguir.',
      invalid: 'Este enlace no es válido o lo sustituye uno más reciente. Usa el del último correo que te enviamos.',
      paid: 'Este presupuesto ya está pagado. ¡Gracias!',
      cancelled: 'Este presupuesto ya no está disponible. Responde a nuestro correo si quieres retomarlo.',
      draft: 'Estamos actualizando este presupuesto. Te llegará uno nuevo por correo.',
      expired: (date: string) => `Este presupuesto caducó el ${date}. Responde a nuestro correo y te lo renovamos.`,
      cardOff: 'El pago con tarjeta no está disponible ahora mismo.',
      processing: 'Tu pago se está procesando en el banco. Te avisaremos cuando se confirme; no hace falta que pagues otra vez.',
      retry: 'No hemos podido abrir el pago. Vuelve a intentarlo en un momento.',
      home: 'Ir a la web'
    }
  },
  en: {
    title: 'PRO FORMA INVOICE',
    validUntil: 'Valid until',
    delivery: 'Delivery time',
    subtotal: 'Subtotal',
    shipping: 'Shipping',
    discount: 'Discount',
    tax: 'VAT',
    taxIncluded: 'VAT included',
    exempt: 'No VAT',
    total: 'Total',
    card: 'Card payment: with the link in the email that came with this pro forma.',
    transferNote: (iban: string, holder: string, reference: string) => `Bank transfer: IBAN ${iban} (holder: ${holder}). Reference: ${reference}.`,
    notInvoice: 'This document is not an invoice. The invoice is issued once the payment arrives.',
    subject: (reference: string, site: string) => `Your quote ${reference} · ${site}`,
    greeting: (name: string) => `Hello ${name},`,
    intro: 'Here is the quote you asked for. It is also attached as a PDF (pro forma invoice).',
    pay: (total: string) => `Pay ${total} by card`,
    transfer: 'Or by bank transfer',
    transferAlone: 'To pay by bank transfer',
    holder: 'Holder',
    concept: 'Reference',
    transferAfter: 'We will confirm the order once it arrives.',
    onlyOne: 'If you make the transfer, do not pay by card as well.',
    noPayment: 'Reply to this email and we will tell you how to pay.',
    terms: 'By paying you accept the terms of sale:',
    reply: 'If you want to change anything, reply to this email.',
    page: {
      title: (reference: string) => `Quote ${reference}`,
      secure: 'Payment happens on the secure Stripe page.',
      accept: ['I accept the ', 'terms of sale', ''],
      acceptFirst: 'Tick the box of the terms of sale to continue.',
      invalid: 'This link is not valid or has been replaced by a newer one. Use the one in our latest email.',
      paid: 'This quote is already paid. Thank you!',
      cancelled: 'This quote is no longer available. Reply to our email if you want to pick it up again.',
      draft: 'We are updating this quote. You will get a new one by email.',
      expired: (date: string) => `This quote expired on ${date}. Reply to our email and we will renew it.`,
      cardOff: 'Card payment is not available right now.',
      processing: 'Your bank is processing your payment. We will let you know once it is confirmed; there is no need to pay again.',
      retry: 'We could not open the payment. Please try again in a moment.',
      home: 'Go to the website'
    }
  }
}

export const quoteText = (language: string) => language === 'en' ? TEXT.en : TEXT.es
export const quoteMoney = (data: QuoteData, minor: number) => formatMoney(minor, data.currency, data.minorUnit, data.language)

export interface PaymentWays { card: boolean, transfer: QuotesCatalog['quotes']['transfer'] | null }

export function paymentWays (catalog: QuotesCatalog, env: ShopEnv, data: QuoteData): PaymentWays {
  let open = true
  try { requireOpenShop(env) } catch { open = false }
  return { card: open && cardAccepted(data), transfer: catalog.quotes.transfer ?? null }
}

const discountLabel = (data: QuoteData) => data.discount?.type === 'percent' ? `${quoteText(data.language).discount} (${rateText(data.discount.value, data.language)})` : quoteText(data.language).discount
const shippingLabel = (data: QuoteData, catalog: QuotesCatalog) => (data.language === catalog.quotes.language && catalog.quotes.shippingLabel) || quoteText(data.language).shipping

export function quoteRows (data: QuoteData, catalog: QuotesCatalog): Array<[label: string, value: string]> {
  const t = quoteText(data.language)
  const money = (minor: number) => quoteMoney(data, minor)
  return [
    ...data.lines.map((line): [string, string] => [`${line.quantity} × ${line.description}`, money(line.totalMinor)]),
    ...(data.discount || data.shipping ? [[t.subtotal, money(data.subtotalMinor)] as [string, string]] : []),
    ...(data.discount ? [[discountLabel(data), money(-data.discount.totalMinor)] as [string, string]] : []),
    ...(data.shipping ? [[shippingLabel(data, catalog), money(data.shipping.totalMinor)] as [string, string]] : []),
    ...(data.tax.mode === 'exclusive' ? [[t.tax, money(data.taxMinor)] as [string, string]] : []),
    [t.total, money(data.totalMinor)],
    ...(data.tax.mode === 'inclusive' && data.taxMinor ? [[t.taxIncluded, money(data.taxMinor)] as [string, string]] : [])
  ]
}

export function transferRows (data: QuoteData, reference: string, { iban, holder }: NonNullable<PaymentWays['transfer']>): Array<[label: string, value: string]> {
  const t = quoteText(data.language)
  return [['IBAN', iban], [t.holder, holder], [t.concept, reference]]
}

export const quoteFilename = (row: QuoteRow) => `${quoteReference(row)}.pdf`

export function renderQuotePdf (row: QuoteRow, data: QuoteData, catalog: QuotesCatalog, issuedAt: number, { card, transfer }: PaymentWays): Uint8Array {
  const { quotes, seller, invoices } = catalog
  const t = quoteText(data.language)
  const labels = labelsFor(data.language)
  const reference = quoteReference(row)
  const { mode, rateBps, note } = data.tax
  const taxed = { taxMode: mode, taxRateBps: rateBps }
  const lines = data.lines.map(({ description, quantity, unitMinor, totalMinor, netMinor, taxMinor }): InvoiceLine => ({ description, quantity, unitMinor, totalMinor, netMinor, taxMinor, ...taxed }))
  const discount: InvoiceLine | undefined = data.discount ? { description: discountLabel(data), totalMinor: -data.discount.totalMinor, netMinor: -data.discount.netMinor, taxMinor: -data.discount.taxMinor, ...taxed } : undefined
  const { totalMinor, netMinor, taxMinor } = data.shipping ?? { totalMinor: 0, netMinor: 0, taxMinor: 0 }
  const shipping: InvoiceLine | null = data.shipping ? { description: shippingLabel(data, catalog), totalMinor, netMinor, taxMinor, ...taxed } : null
  const { customer: c } = data
  const day = (seconds: number) => displayDate(localDate(seconds, quotes.timezone))
  return drawDocument({
    data: {
      language: data.language,
      currency: data.currency,
      minorUnit: data.minorUnit,
      seller,
      customer: {
        name: (c.taxId && c.businessName) || c.name,
        address: customerAddress(c),
        ...(c.taxId ? { taxId: c.taxId } : {})
      },
      lines,
      discount,
      shipping,
      taxes: groupTaxes([...lines, ...(discount ? [discount] : []), ...(shipping ? [shipping] : [])]),
      totalMinor: data.totalMinor
    },
    title: t.title,
    number: reference,
    created: new Date(issuedAt * 1000),
    head: [`${labels.number} ${reference}`, `${labels.date}: ${day(issuedAt)}`, `${t.validUntil}: ${day(issuedAt + data.validityDays * DAY)}`],
    notes: [
      data.delivery && `${t.delivery}: ${data.delivery}`,
      card && t.card,
      transfer && t.transferNote(transfer.iban, transfer.holder, reference),
      mode === 'inclusive' ? labels.inclusive : mode === 'exclusive' ? labels.exclusive : note,
      ...data.note.split('\n'),
      quotes.note,
      // Without `invoices` another program issues it, or nobody does: this document cannot promise it.
      invoices ? t.notInvoice : t.notInvoice.split('. ')[0].replace(/\.?$/, '.')
    ]
  }, { logo: quotes.logo ?? invoices?.logo, qr: quotes.qr ?? invoices?.qr })
}

export function quoteMail (row: QuoteRow, data: QuoteData, catalog: QuotesCatalog, link: string, { card, transfer }: PaymentWays, site: string): RenderedNotice {
  const t = quoteText(data.language)
  const reference = quoteReference(row)
  const terms = catalog.quotes.termsPath && `${catalog.origin}${catalog.quotes.termsPath}`
  const pay = t.pay(quoteMoney(data, data.totalMinor))
  return compose(t.subject(reference, site), [
    { text: t.greeting(data.customer.name) },
    { text: t.intro },
    { rows: [...quoteRows(data, catalog), ...(data.tax.mode === 'exempt' ? [[t.exempt, data.tax.note ?? '—'] as [string, string]] : [])] },
    { rows: [[t.delivery, data.delivery], [t.validUntil, displayDate(localDate(row.valid_until!, catalog.quotes.timezone))]] },
    ...(data.note ? [{ text: data.note, html: `<p>${escapeHtml(data.note).replaceAll('\n', '<br>')}</p>` }] : []),
    ...(card ? [{ text: `${pay}: ${link}`, html: `<p style="margin:20px 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;font-weight:bold">${escapeHtml(pay)}</a></p>` }] : []),
    ...(transfer ? [{ title: card ? t.transfer : t.transferAlone, rows: transferRows(data, reference, transfer) }, { text: [card && t.onlyOne, t.transferAfter].filter(Boolean).join(' ') }] : []),
    ...(!card && !transfer ? [{ text: t.noPayment }] : []),
    ...(terms && (card || transfer) ? [{ text: `${t.terms} ${terms}`, html: `<p>${escapeHtml(t.terms)} <a href="${escapeHtml(terms)}">${escapeHtml(terms)}</a></p>` }] : []),
    { text: t.reply }
  ])
}

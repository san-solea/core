// Buyer contact and delivery address of a Stripe Checkout Session, from a webhook event
// or from the API (same object).
import type { DeliveryDetails } from '../types.ts'
import { normalizePostalCode } from './totals.ts'

function boundedText (value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  // Reject C0 and DEL characters after trimming.
  return text && text.length <= maxLength && !Array.from(text).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ? text : null
}

export function deliveryDetails (object: any): DeliveryDetails | null {
  const customer = object.customer_details && typeof object.customer_details === 'object' ? object.customer_details : {}
  // Stripe API 2025-03-31 moved Checkout's shipping details under collected_information;
  // accept both shapes so the account or webhook API version cannot drop the address.
  const collected = object.collected_information && typeof object.collected_information === 'object' ? object.collected_information.shipping_details : null
  const legacy = object.shipping_details
  const shipping = collected && typeof collected === 'object' ? collected : legacy && typeof legacy === 'object' ? legacy : {}
  const address = shipping.address && typeof shipping.address === 'object' ? shipping.address : {}
  const email = boundedText(customer.email, 254)
  const countryCode = typeof address.country === 'string' && /^[A-Z]{2}$/.test(address.country) ? address.country : null
  const rawPostalCode = boundedText(address.postal_code, 32)
  // Store the canonical form when it is valid for the country, so zone checks in SQL
  // cannot be fooled by spacing variants; anything else is kept and fails the check.
  const postalCode = rawPostalCode && countryCode ? normalizePostalCode(countryCode, rawPostalCode) ?? rawPostalCode : rawPostalCode
  const details = {
    buyerName: boundedText(customer.name, 120),
    buyerEmail: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    buyerPhone: boundedText(customer.phone, 32),
    recipientName: boundedText(shipping.name, 120),
    line1: boundedText(address.line1, 200),
    line2: boundedText(address.line2, 200),
    city: boundedText(address.city, 100),
    state: boundedText(address.state, 100),
    postalCode,
    countryCode,
    ...companyDetails(customer),
    ...customFields(object.custom_fields)
  }
  return Object.values(details).some(value => value !== null) ? details : null
}

// Company buyers of orders made in SanSoul, which asks Stripe for the tax ID. This engine's come from the cart.
const TAX_ID_TYPE = /^[a-z]{2,3}_[a-z]{2,6}$/
function companyDetails (customer: any) {
  const taxId = Array.isArray(customer.tax_ids) ? customer.tax_ids.find((entry: unknown) => entry && typeof entry === 'object') : null
  const type = taxId && typeof taxId.type === 'string' && TAX_ID_TYPE.test(taxId.type) ? taxId.type : null
  const value = taxId ? boundedText(taxId.value, 40) : null
  return {
    businessName: boundedText(customer.business_name, 200),
    taxId: value,
    taxIdType: value ? type : null
  }
}

// Checkout custom fields the engine creates (see payment.ts); others are ignored.
// Notes may hold line breaks: they are folded into one line.
function customFields (fields: unknown) {
  const values: { recipientPhone?: string | null, deliveryNotes?: string | null, idDocument?: string | null } = {}
  for (const field of Array.isArray(fields) ? fields : []) {
    if (!field || typeof field !== 'object' || field.type !== 'text') continue
    const raw = typeof field.text?.value === 'string' ? field.text.value.replace(/[\r\n\t]+/g, ' ') : null
    if (field.key === 'recipientphone') values.recipientPhone = boundedText(raw, 40)
    if (field.key === 'deliverynotes') values.deliveryNotes = boundedText(raw, 255)
    if (field.key === 'iddocument') values.idDocument = boundedText(raw, 40)?.replace(/[\s.-]/g, '').toUpperCase() || null
  }
  return { recipientPhone: values.recipientPhone ?? null, deliveryNotes: values.deliveryNotes ?? null, idDocument: values.idDocument ?? null }
}

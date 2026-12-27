import type { CheckoutSession, ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'

// Bounds Stripe puts on the life of a payment page.
export const SESSION_MIN_SECONDS = 30 * 60
export const SESSION_MAX_SECONDS = 24 * 60 * 60
// Fixed in every request, so a change in the account's default version never changes what is read here.
// The webhook endpoint must be created with the same one (docs/tienda.md).
export const STRIPE_VERSION = '2026-12-16.endive'
const API = 'https://api.stripe.com/v1'
export const SESSION_ID = /^cs_(?:(?:test|live)_)?[A-Za-z0-9]+$/
export const INTENT_ID = /^pi_[A-Za-z0-9]+$/

// Test keys only in the test environment and live keys only in the live one.
export function stripeKey (env: ShopEnv): string {
  const secret = env.STRIPE_SECRET_KEY
  if (!['test', 'live'].includes(env.COMMERCE_ENV || '') || typeof secret !== 'string') throw new ShopError('payment_configuration_missing', 503)
  // Restricted keys (rk_) are preferred: they carry only the permissions the shop needs.
  if (!new RegExp(`^(?:sk|rk)_${env.COMMERCE_ENV}_`).test(secret)) throw new ShopError('payment_configuration_invalid', 503)
  return secret
}

export function webhookSecret (env: ShopEnv): string {
  if (!['test', 'live'].includes(env.COMMERCE_ENV || '') || !env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')) throw new ShopError('webhook_configuration_missing', 503)
  return env.STRIPE_WEBHOOK_SECRET
}

export async function stripeRequest (env: ShopEnv, path: string, { form, idempotencyKey, method = 'GET' }: { form?: URLSearchParams, idempotencyKey?: string, method?: string } = {}): Promise<any> {
  const secret = stripeKey(env)
  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      method,
      body: form,
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization: `Bearer ${secret}`,
        'stripe-version': STRIPE_VERSION,
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {})
      }
    })
  } catch {
    throw new ShopError('payment_provider_unavailable', 502)
  }
  const payload: any = await response.json().catch(() => null)
  // Another request with the same key is still in flight at Stripe: asking again returns its session.
  if (response.status === 409) throw new ShopError('checkout_in_progress', 409)
  if (!response.ok) {
    const error = new ShopError(response.status >= 500 ? 'payment_provider_unavailable' : 'payment_provider_rejected', 502)
    error.providerStatus = response.status
    error.providerCode = typeof payload?.error?.code === 'string' ? payload.error.code : null
    throw error
  }
  if (!payload) throw new ShopError('payment_provider_invalid_response', 502)
  return payload
}

export function parseCheckoutSession (payload: any): CheckoutSession {
  const invalid = (): never => { throw new ShopError('payment_provider_invalid_response', 502) }
  if (!payload || !SESSION_ID.test(payload.id || '') || !['open', 'complete', 'expired'].includes(payload.status) || !['paid', 'unpaid', 'no_payment_required'].includes(payload.payment_status)) invalid()
  if (!Number.isSafeInteger(payload.amount_total) || payload.amount_total < 0 || !/^[a-z]{3}$/.test(payload.currency || '')) invalid()
  if (!Number.isSafeInteger(payload.created) || !Number.isSafeInteger(payload.expires_at)) invalid()
  if (typeof payload.livemode !== 'boolean' || payload.id.startsWith('cs_live_') !== payload.livemode) invalid()
  let url: string | null = null
  if (payload.status === 'open' || payload.url) {
    let parsed: URL | undefined
    try { parsed = new URL(payload.url) } catch { invalid() }
    // The buyer is sent to this address: only Stripe's own page is acceptable.
    if (parsed!.origin !== 'https://checkout.stripe.com' || parsed!.username || parsed!.password) invalid()
    url = parsed!.href
  }
  return {
    id: payload.id,
    url,
    createdAt: payload.created,
    expiresAt: payload.expires_at,
    paymentStatus: payload.payment_status,
    sessionStatus: payload.status,
    paymentIntentId: typeof payload.payment_intent === 'string' ? payload.payment_intent : payload.payment_intent?.id || null,
    clientReferenceId: typeof payload.client_reference_id === 'string' ? payload.client_reference_id : null,
    commerceOrderId: typeof payload.metadata?.commerce_order_id === 'string' ? payload.metadata.commerce_order_id : null,
    amountTotal: payload.amount_total,
    currency: payload.currency,
    livemode: payload.livemode
  }
}

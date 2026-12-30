import type { ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'
import { stripeKey, webhookSecret } from './stripe.ts'

// One switch opens the shop: COMMERCE_CHECKOUT_APPROVED. Closing it stops new purchases; payment events
// and the buyer's page of an order already made keep working. The keys must belong to the environment, so
// a purchase never starts with a key that could not finish it.
export function requireOpenShop (env: ShopEnv): void {
  try {
    if (env.COMMERCE_CHECKOUT_APPROVED !== 'true' || (env.COMMERCE_PROVIDER ?? 'stripe') !== 'stripe') throw new ShopError('closed')
    stripeKey(env)
    webhookSecret(env)
  } catch {
    throw new ShopError('checkout_not_approved', 503)
  }
}

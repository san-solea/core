// `sansolea/shop/server`: the shop's part of the Worker. Only a project that sells imports it.
import { registerMailKind } from '../../server/mail/kinds.ts'
import type { Catalog, ShopEnv } from '../types.ts'
import { assertCatalog } from './catalog.ts'
import { handleCheckout } from './checkout.ts'
import { ShopError, errorResponse, requireDatabase } from './http.ts'
import { maintain } from './maintenance.ts'
import { handleQuote } from './quote.ts'
import { handleCancel, handleStatus } from './status.ts'
import { handleWebhook } from './webhook.ts'

export type { Catalog, ShopEnv } from '../types.ts'
export { WEBHOOK_EVENTS } from './webhook.ts'
export { STRIPE_VERSION } from './stripe.ts'

registerMailKind({ id: 'commerce.merchant', group: 'commerce', es: 'Avisos de pedidos (a la tienda)', en: 'Order notices (to the shop)' })
registerMailKind({ id: 'commerce.buyer', group: 'commerce', es: 'Correos al comprador (confirmación, envío, factura)', en: 'Buyer mail (confirmation, shipping, invoice)' })

export interface ShopServer {
  fetch: (request: Request, env: any) => Promise<Response>
  scheduled: (env: any) => Promise<void>
}

export function createShopServer (catalog: Catalog): ShopServer {
  assertCatalog(catalog)
  return {
    async fetch (request: Request, env: ShopEnv) {
      try {
        const route = new URL(request.url).pathname.replace(/^\/api\/commerce\//, '').replace(/\/$/, '')
        const [name, orderId, ...rest] = route.split('/')
        if (route === 'quote') return await handleQuote(request, env, catalog)
        if (route === 'checkout') return await handleCheckout(request, env, catalog)
        if (route === 'webhook') return await handleWebhook(request, env, catalog)
        if (name === 'status' && orderId && !rest.length) return await handleStatus(request, env, orderId.toLowerCase())
        if (name === 'cancel' && orderId && !rest.length) return await handleCancel(request, env, catalog, orderId.toLowerCase())
        throw new ShopError('not_found', 404)
      } catch (error) {
        return errorResponse(error)
      }
    },
    async scheduled (env: ShopEnv) {
      await maintain(env, requireDatabase(env), catalog.checkout.deliveryRetentionDays)
    }
  }
}

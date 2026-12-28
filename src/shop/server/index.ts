// `sansolea/shop/server`: the shop's part of the Worker. Only a project that sells imports it.
import { registerMailKind } from '../../server/mail/kinds.ts'
import type { Catalog, ShopEnv } from '../types.ts'
import { handleAdmin } from './admin.ts'
import type { AdminContext } from './admin.ts'
import { assertCatalog } from './catalog.ts'
import { handleCheckout } from './checkout.ts'
import { handleBrevo } from './contacts.ts'
import { ShopError, errorResponse, requireDatabase } from './http.ts'
import { maintain } from './maintenance.ts'
import { handleNotices } from './notices.ts'
import { handleQuote } from './quote.ts'
import { handleQuoteLink } from './quote-page.ts'
import { QUOTE_REQUEST, quoteRequestEnricher } from './quote-request.ts'
import { handleCancel, handleStatus } from './status.ts'
import { handleWebhook } from './webhook.ts'

export type { Catalog, ShopEnv } from '../types.ts'
export { WEBHOOK_EVENTS } from './webhook.ts'
export { STRIPE_VERSION } from './stripe.ts'

registerMailKind({ id: 'commerce.merchant', group: 'commerce', es: 'Avisos de pedidos (a la tienda)', en: 'Order notices (to the shop)' })
registerMailKind({ id: 'commerce.buyer', group: 'commerce', es: 'Correos al comprador (confirmación, envío, factura, presupuesto)', en: 'Buyer mail (confirmation, shipping, invoice, quote)' })

export interface ShopServer {
  // `site` comes from `composeSiteWorker`: who may enter the panel, and how to go on after answering.
  fetch: (request: Request, env: any, site?: AdminContext) => Promise<Response>
  scheduled: (env: any) => Promise<void>
  // For `createSiteWorker`: the cart as a request, in a form of the site (docs/tienda.md, «Presupuestos»).
  enrichers: { [QUOTE_REQUEST]: ReturnType<typeof quoteRequestEnricher> }
}

export function createShopServer (catalog: Catalog): ShopServer {
  assertCatalog(catalog)
  return {
    enrichers: { [QUOTE_REQUEST]: quoteRequestEnricher(catalog) },
    async fetch (request: Request, env: ShopEnv, site?: AdminContext) {
      try {
        const route = new URL(request.url).pathname.replace(/^\/api\/commerce\//, '').replace(/\/$/, '')
        const [name, orderId, ...rest] = route.split('/')
        if (route === 'quote') return await handleQuote(request, env, catalog)
        if (name === 'quote' && orderId && rest.length < 2) return await handleQuoteLink(request, env, catalog, orderId, rest[0])
        if (route === 'checkout') return await handleCheckout(request, env, catalog)
        if (route === 'webhook') return await handleWebhook(request, env, catalog, site?.ctx)
        if (name === 'status' && orderId && !rest.length) return await handleStatus(request, env, orderId.toLowerCase())
        if (name === 'cancel' && orderId && !rest.length) return await handleCancel(request, env, catalog, orderId.toLowerCase())
        if (route === 'audience/brevo') return await handleBrevo(request, env, catalog)
        if (route === 'notices') return await handleNotices(request, { env, db: requireDatabase(env), catalog }, site?.ctx)
        if (name === 'admin') return await handleAdmin(request, env, catalog, route.slice('admin/'.length), site)
        throw new ShopError('not_found', 404)
      } catch (error) {
        return errorResponse(error)
      }
    },
    async scheduled (env: ShopEnv) {
      await maintain(env, requireDatabase(env), catalog)
    }
  }
}

import { createFormsWorker } from '../server/forms/worker.ts'
import type { Env, Manifest, WaitContext } from '../server/types.ts'

type FormsOptions = NonNullable<Parameters<typeof createFormsWorker>[1]>
export type Handle = (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>

export interface SiteOptions {
  // Manifest of the project forms (`virtual:sansolea/forms`).
  forms: Manifest
  enrichers?: FormsOptions['enrichers']
  // Optional shop: `createShopServer(catalog)` of `sansolea/shop/server` (docs/tienda.md).
  shop?: {
    fetch: (request: Request, env: Env, site: { forms: Manifest, ctx: WaitContext }) => Promise<Response>
    scheduled: (env: Env) => Promise<void>
  }
}

// `/api/forms/*`, `/api/mail/*`, `/api/publish/*`, `/api/access/*` and `/api/cms/*` go to the
// sansolea server; `/api/commerce/*`, to the shop of the sites that have one; the rest, to Astro.
// `handle` is Astro's Cloudflare handler (injected so the routing is testable
// in workerd, where Astro's virtual modules do not exist).
export function composeSiteWorker ({ forms, enrichers, shop }: SiteOptions, handle: Handle) {
  const server = createFormsWorker(forms, { enrichers })
  return {
    async fetch (request: Request, env: Env, ctx: ExecutionContext) {
      const { pathname } = new URL(request.url)
      if (/^\/api\/(forms|mail|publish|access|cms)\//.test(pathname)) return server.fetch(request, env, ctx as unknown as WaitContext)
      if (shop && pathname.startsWith('/api/commerce/')) return shop.fetch(request, env, { forms, ctx: ctx as unknown as WaitContext })
      return handle(request, env, ctx)
    },
    async scheduled (controller: ScheduledController, env: Env, ctx: ExecutionContext) {
      // Side by side: a failure in one does not leave the other without its turn, and both are reported.
      const results = await Promise.allSettled([server.scheduled(controller, env, ctx as unknown as WaitContext), shop?.scheduled(env)])
      const failed = results.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
    }
  }
}

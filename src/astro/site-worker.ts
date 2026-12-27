import { createFormsWorker } from '../server/forms/worker.ts'
import type { Env, Manifest, WaitContext } from '../server/types.ts'

type FormsOptions = NonNullable<Parameters<typeof createFormsWorker>[1]>
export type Handle = (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>

export interface SiteOptions {
  // Manifest of the project forms (`virtual:sansolea/forms`).
  forms: Manifest
  enrichers?: FormsOptions['enrichers']
}

// `/api/forms/*`, `/api/mail/*`, `/api/publish/*`, `/api/access/*` and `/api/cms/*` go to the
// sansolea server; the rest, to Astro.
// `handle` is Astro's Cloudflare handler (injected so the routing is testable
// in workerd, where Astro's virtual modules do not exist).
export function composeSiteWorker ({ forms, enrichers }: SiteOptions, handle: Handle) {
  const server = createFormsWorker(forms, { enrichers })
  return {
    async fetch (request: Request, env: Env, ctx: ExecutionContext) {
      const { pathname } = new URL(request.url)
      if (/^\/api\/(forms|mail|publish|access|cms)\//.test(pathname)) return server.fetch(request, env, ctx as unknown as WaitContext)
      return handle(request, env, ctx)
    },
    async scheduled (controller: ScheduledController, env: Env, ctx: ExecutionContext) {
      await server.scheduled(controller, env, ctx as unknown as WaitContext)
    }
  }
}

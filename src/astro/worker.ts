import { handle } from '@astrojs/cloudflare/handler'
import { composeSiteWorker } from './site-worker.ts'
import type { SiteOptions } from './site-worker.ts'

export type { SiteOptions }

// Entry of a site Worker: `export default createSiteWorker({ forms })`. The
// project can spread the result and add routes or a longer `scheduled`.
export function createSiteWorker (options: SiteOptions) {
  return composeSiteWorker(options, handle)
}

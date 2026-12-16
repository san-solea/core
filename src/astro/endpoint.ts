// On-demand route injected by the integration. With every page prerendered Astro
// would build a static site and drop the Worker (and its custom entry); this
// route keeps the server build. It is never reached when `src/worker.ts` uses
// `createSiteWorker`, which answers `/api/forms/*` before Astro does.
export const prerender = false

export const ALL = (): Response => Response.json({ result: 'error', error: 'site_worker_missing' }, { status: 501 })

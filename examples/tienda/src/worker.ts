import forms from 'virtual:sansolea/forms'
import catalog from 'virtual:sansolea/shop'
import { createSiteWorker } from 'sansolea/astro/worker'
import { createShopServer } from 'sansolea/shop/server'

const shop = createShopServer(catalog)
const site = createSiteWorker({ forms, shop, enrichers: shop.enrichers })

const worker: ExportedHandler<Env> = {
  fetch: (request, env, ctx) => site.fetch(request, env, ctx),
  scheduled: (controller, env, ctx) => site.scheduled(controller, env, ctx)
}

export default worker

// Entrada del Worker: sansolea atiende /api/forms/* y /api/mail/* y el cron; el resto, Astro.
import forms from 'virtual:sansolea/forms'
import { createSiteWorker } from 'sansolea/astro/worker'

const site = createSiteWorker({ forms })

// Para añadir rutas propias (/api/...), envolver `site.fetch` aquí. Tipo anotado, no `satisfies`:
// `Env` se deduce de cloudflare.config.ts, que importa este archivo, y quedaría circular.
const worker: ExportedHandler<Env> = {
  fetch: (request, env, ctx) => site.fetch(request, env, ctx),
  scheduled: (controller, env, ctx) => site.scheduled(controller, env, ctx)
}

export default worker

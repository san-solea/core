import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { CliError } from '../project.ts'

const RETRY_DELAY = 3_000
const ATTEMPTS = 3

// Always probe the origin the visitor uses, including a Netlify proxy.
export async function checkPublishedForms (site: string, {
  fetch: request = globalThis.fetch,
  attempts = ATTEMPTS,
  delayMs = RETRY_DELAY
} = {}): Promise<void> {
  const origin = URL.parse(site)
  if (!origin || origin.protocol !== 'https:' || origin.username || origin.password) {
    throw new CliError('falta una URL pública https en la propiedad site de astro.config.mjs')
  }
  let url = new URL('/api/forms/submit', origin)
  let result = ''
  for (let attempt = 0; attempt < attempts; attempt++) {
    const id = randomUUID()
    const body = new URLSearchParams({
      _form: `vigilancia-inexistente-${id}`,
      _page: `/vigilancia-inexistente-${id}/`,
      _submission_id: id
    })
    try {
      const response = await request(url, {
        method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(6_000),
        headers: { Origin: url.origin, 'User-Agent': 'Mozilla/5.0' }
      })
      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (response.status === 404 && contentType === 'application/json') {
        const data = await response.json().catch(() => null) as { error?: string } | null
        if (data?.error === 'form_unknown') return
      } else {
        await response.body?.cancel()
      }
      result = `HTTP ${response.status} sin form_unknown en JSON`
      const location = response.headers.get('location')
      if (location && [301, 302, 307, 308].includes(response.status)) {
        const target = URL.parse(location, url)
        if (target?.protocol === 'https:' && !target.username && !target.password &&
            target.port === url.port && target.hostname.replace(/^www\./, '') === origin.hostname.replace(/^www\./, '') &&
            target.pathname === url.pathname) url = target
      }
    } catch (error) {
      result = (error as Error).message
    }
    if (attempt + 1 < attempts) await delay(delayMs)
  }
  throw new CliError(`${url.origin}/api/forms/submit: ${result}. Revisa la ruta /api/* al Worker y la última publicación del dominio.`)
}

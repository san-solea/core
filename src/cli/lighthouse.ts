import { fetchWhenReady } from './commands.ts'
import { CliError, run } from './project.ts'
import type { Project } from './project.ts'

const API = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed'
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'] as const
// Google could not open the page: the only failures that a local run can stand in for.
const UNREACHABLE = /\b(?:FAILED_DOCUMENT_REQUEST|DNS_FAILURE)\b/

export interface Report {
  fetchTime: string
  runtimeError?: { code?: string, message?: string }
  categories: Record<string, { score: number | null, auditRefs: Array<{ id: string, weight: number }> }>
  audits: Record<string, { score: number | null, numericValue?: number }>
}

export interface Measure { scores: Record<string, number>, lcp: number, tbt: number, cls: number }

// One URL per first path segment from the deployed sitemap, the home page first.
export function pickUrls (sitemap: string, max = 5): string[] {
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim())
  const seen = new Set<string>()
  const picked: string[] = []
  for (const url of urls.toSorted((a, b) => new URL(a).pathname.length - new URL(b).pathname.length)) {
    const segments = new URL(url).pathname.split('/').filter(Boolean)
    // Section index and one detail page per section.
    const key = segments.length > 1 ? `${segments[0]}/*` : segments[0] ?? ''
    if (seen.has(key)) continue
    seen.add(key)
    picked.push(url)
    if (picked.length >= max) break
  }
  return picked
}

// With an even number of runs, the lower of the two in the middle: never round a score up.
export const median = (values: number[]): number => values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)]

export async function isNoindex (url: string, fetch = globalThis.fetch): Promise<boolean> {
  const response = await fetch(url)
  if (/\bnoindex\b/i.test(response.headers.get('x-robots-tag') ?? '')) return true
  return [...(await response.text()).split(/<\/head>/i)[0]!.matchAll(/<meta\b[^>]*>/gi)].some(([tag]) => /\bname\s*=\s*["']?robots\b/i.test(tag) && /\bnoindex\b/i.test(tag))
}

// A preview is out of search engines on purpose: `is-crawlable` alone would take its SEO down to 69,
// so the category is weighed again without it, as Lighthouse does with --skip-audits.
export function readReport (report: Report, hidden = false): Measure {
  if (report.runtimeError?.code && report.runtimeError.code !== 'NO_ERROR') throw new CliError(`Lighthouse: ${report.runtimeError.code} ${report.runtimeError.message ?? ''}`.trim())
  const scores = Object.fromEntries(CATEGORIES.map(id => {
    const category = report.categories[id]
    let score = category?.score
    if (id === 'seo' && hidden && category) {
      const audits = category.auditRefs.filter(ref => ref.id !== 'is-crawlable' && ref.weight > 0 && typeof report.audits[ref.id]?.score === 'number')
      score = audits.reduce((sum, ref) => sum + ref.weight * report.audits[ref.id].score!, 0) / audits.reduce((sum, ref) => sum + ref.weight, 0)
    }
    if (typeof score !== 'number' || Number.isNaN(score)) throw new CliError(`Lighthouse no ha podido puntuar ${id}`)
    return [id, Math.round(score * 100)]
  }))
  const metric = (id: string): number => {
    const value = report.audits[id]?.numericValue
    if (typeof value !== 'number') throw new CliError(`Lighthouse no ha medido ${id}`)
    return value
  }
  return { scores, lcp: metric('largest-contentful-paint'), tbt: metric('total-blocking-time'), cls: metric('cumulative-layout-shift') }
}

export interface PageSpeedOptions { key: string, desktop?: boolean, fetch?: typeof globalThis.fetch, attempts?: number, delay?: number }

// One run in Google's servers, or null if Google cannot open the page. The key travels in a header so
// that it never shows up in a URL or an error.
export async function pageSpeed (url: string, { key, desktop = false, fetch = globalThis.fetch, attempts = 3, delay = 5000 }: PageSpeedOptions): Promise<Report | null> {
  for (let attempt = 1; ; attempt++) {
    // Google repeats its last result for about a minute, which would make a median of copies. A new
    // fragment forces a new run and never reaches the server: the page measured is the same.
    const target = new URL(url)
    target.hash = `solea-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const query = new URLSearchParams({ url: target.href, strategy: desktop ? 'desktop' : 'mobile' })
    for (const id of CATEGORIES) query.append('category', id.toUpperCase().replace('-', '_'))
    let status = 0
    let message: string
    try {
      const response = await fetch(`${API}?${query}`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(180_000) })
      status = response.status
      const body = await response.json() as { lighthouseResult?: Report, error?: { message?: string } }
      if (response.ok && body.lighthouseResult) return body.lighthouseResult
      message = body.error?.message ?? `HTTP ${status}`
    } catch (error) {
      message = (error as Error).message
    }
    const unreachable = UNREACHABLE.test(message)
    // Key, permission or request errors do not fix themselves.
    const retry = unreachable || status < 400 || status === 429 || status >= 500
    if (retry && attempt < attempts) {
      await new Promise(resolve => setTimeout(resolve, delay * attempt))
      continue
    }
    if (unreachable) return null
    throw new CliError(`PageSpeed Insights${status ? ` (HTTP ${status})` : ''}: ${message}`)
  }
}

function localLighthouse (project: Project, url: string, desktop: boolean): Report {
  const { stdout } = run('lighthouse', [url, '--quiet', '--output=json', '--chrome-flags=--headless=new --no-sandbox', `--only-categories=${CATEGORIES.join(',')}`, ...(desktop ? ['--preset=desktop'] : [])], { cwd: project.root, capture: true })
  return JSON.parse(stdout) as Report
}

const isLocal = (url: string): boolean => /^(?:localhost|.+\.localhost|127\.[\d.]+|0\.0\.0\.0|\[::1?\])$/.test(new URL(url).hostname)

export interface LighthouseOptions { urls?: string[], minimum?: number, runs?: number, max?: number, desktop?: boolean, key?: string }

export async function lighthouse (project: Project, { urls = [], minimum = 95, runs = 3, max = 5, desktop = false, key = process.env.PAGESPEED_API_KEY?.trim() }: LighthouseOptions = {}): Promise<boolean> {
  if (!Number.isInteger(runs) || runs < 1) throw new CliError('--runs: un número entero desde 1')
  if (!(minimum >= 0 && minimum <= 100)) throw new CliError('--min: un número de 0 a 100')
  let targets = urls.map(url => new URL(url, project.site).href)
  const first = await fetchWhenReady(new URL(targets[0] ?? '/sitemap.xml', project.site))
  if (!targets.length) {
    if (!first.ok) throw new CliError(`sitemap.xml: HTTP ${first.status}`)
    targets = pickUrls(await first.text(), max)
    if (!targets.length) throw new CliError('sitemap.xml: sin URLs')
  }
  const device = desktop ? 'escritorio' : 'móvil'
  const failed: string[] = []
  let local = 0
  for (const url of targets) {
    const path = new URL(url).pathname
    const hidden = await isNoindex(url)
    if (hidden) console.log(`${path}: noindex, SEO sin contar la indexación (is-crawlable)`)
    let reports: Report[] = []
    if (key && !isLocal(url)) {
      for (let i = 0; i < runs; i++) {
        const report = await pageSpeed(url, { key, desktop })
        if (!report) {
          console.warn(`${path}: Google no puede abrir ${url}`)
          reports = []
          break
        }
        if (reports.some(({ fetchTime }) => fetchTime === report.fetchTime)) throw new CliError('PageSpeed Insights ha repetido un resultado guardado: espera un minuto y vuelve a medir')
        reports.push(report)
      }
    }
    const google = reports.length > 0
    if (!google) {
      local++
      for (let i = 0; i < runs; i++) reports.push(localLighthouse(project, url, desktop))
    }
    const measures = reports.map(report => readReport(report, hidden))
    const scores = CATEGORIES.map(id => [id, median(measures.map(measure => measure.scores[id]))] as const)
    const metric = (id: 'lcp' | 'tbt' | 'cls'): number => median(measures.map(measure => measure[id]))
    // A page that is sometimes slow hides behind its median: say between which scores it moves.
    const speeds = measures.map(measure => measure.scores.performance)
    const [low, high] = [Math.min(...speeds), Math.max(...speeds)]
    console.log([
      `${path.padEnd(30)} ${google ? 'PageSpeed' : 'local'} ${device}`,
      ...scores.map(([id, score]) => `${id} ${score}${id === 'performance' && low < high ? ` (${low}-${high})` : ''}`),
      `LCP ${(metric('lcp') / 1000).toFixed(1)} s`, `TBT ${Math.round(metric('tbt'))} ms`, `CLS ${metric('cls').toFixed(3)}`
    ].join(' · '))
    if (scores.some(([, score]) => score < minimum)) failed.push(path)
  }
  if (local) console.warn(`Aviso: las notas marcadas «local» no son las de Google, dependen de la CPU de esta máquina.${key ? '' : ' Define PAGESPEED_API_KEY para medir con PageSpeed Insights (docs/despliegue.md#velocidad).'}`)
  if (desktop) console.warn('Aviso: la nota que se exige es la de móvil; repite sin --desktop.')
  if (failed.length) console.error(`Por debajo de ${minimum}: ${failed.join(', ')}`)
  return !failed.length
}

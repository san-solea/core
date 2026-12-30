// Publishing and taking down by date. `scheduled()` wraps the loader of a collection and leaves out
// of it what is not to be seen at the moment of the build: whatever comes from the collection (pages,
// lists, sitemap, RSS, search) lacks it, without each page having to remember. The rest of the
// instants of the content travel in the Worker, which asks for a new build when each one arrives
// (server/publish/schedule.ts).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntry, readContent } from '../cli/publish/content.ts'
import { TIME_ZONE, stateOf, timesOf, validTarget } from './admin/schedule.ts'
import { readRules } from './seo/redirects.ts'
import type { Schedule, ScheduleRule, State, Times } from './admin/schedule.ts'
import type { ScheduleItem, SchedulePlan } from '../server/types.ts'

export type { ScheduleRule }

export interface ScheduleOptions {
  // Default: Europe/Madrid.
  timeZone?: string
  // By the name of the collection, the same in `src/content.config.ts` and in `config.yml`.
  collections: Record<string, ScheduleRule>
}

interface Found extends Times { collection: string, id: string, file: string, title: string, state: State, target: string }
interface Shared { schedule: Schedule, now: number, wrapped: Set<string>, found: Map<string, Found[]> }

// The integration and `src/content.config.ts` are loaded apart, in the same process.
const KEY = Symbol.for('sansolea.schedule')
const store = globalThis as unknown as Record<symbol, Shared | undefined>
const current = () => store[KEY]

const fail = (text: string): never => { throw new Error(`sansolea: ${text} (docs/cms.md, «Publicar y retirar por fecha»)`) }

export function openSchedule (options: ScheduleOptions | undefined, now = Date.now()): Schedule | null {
  store[KEY] = undefined
  if (!options) return null
  const { timeZone = TIME_ZONE, collections } = options
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { fail(`\`schedule.timeZone\`: «${timeZone}» no es una zona horaria`) }
  for (const [name, rule] of Object.entries(collections)) {
    if (!rule.publish && !rule.retire) fail(`\`schedule\`: «${name}» no dice qué fecha cuenta; pon \`publish\`, \`retire\` o los dos`)
    if ((rule.redirect || rule.redirectField) && (!rule.retire || !rule.page?.startsWith('/') || !validTarget(rule.page) || !rule.page.includes('{id}') || /[?#*]/.test(rule.page))) fail(`\`schedule\`: para redirigir lo retirado de «${name}» hacen falta \`retire\` y \`page\`, por ejemplo '/blog/{id}/'`)
    if (rule.redirect && !validTarget(rule.redirect)) fail(`\`schedule\`: \`redirect\` de «${name}» tiene que empezar por / o https://`)
  }
  const schedule = { timeZone, collections }
  store[KEY] = { schedule, now, wrapped: new Set(), found: new Map() }
  return schedule
}

// The file of an entry with every language in it has its fields below each one (`es:`, `en:`). It is a
// single entry: it comes out and goes at once, so the languages cannot disagree.
function fieldOf (data: Record<string, unknown>, field: string | undefined, file: string): unknown {
  if (!field || (data[field] !== undefined && data[field] !== null && data[field] !== '')) return field && data[field]
  const values = Object.entries(data).flatMap(([key, value]) => /^([a-z]{2,3}([-_][A-Za-z0-9]{2,8})*|_default)$/.test(key) && value && typeof value === 'object' && !Array.isArray(value) ? [(value as Record<string, unknown>)[field]] : [])
    .filter(value => value !== undefined && value !== null && value !== '')
  if (new Set(values.map(String)).size > 1) fail(`${file}: «${field}» no es igual en todos los idiomas; en config.yml, ponle \`i18n: duplicate\``)
  return values[0]
}

interface LoaderEntry { id: string, filePath?: string }
interface Context {
  collection: string
  store: { entries: () => Array<[string, LoaderEntry]>, delete: (id: string) => void }
  logger: { info: (text: string) => void }
  config: { root: { href: string } }
  watcher?: unknown
}

function schedulingData (text: string, extension: string): Record<string, unknown> | null {
  if (['.json', '.yaml', '.yml'].includes(extension)) return parseEntry(text, extension)
  // Match Astro's Markdown delimiters, including comments and whitespace. Keep the YAML as
  // written, since Astro's parser may already have converted an unzoned value to a UTC Date.
  const [, format, head] = /(?:^\uFEFF?|^\s*\n)(---|\+\+\+)([\s\S]*?\n)(?:---|\+\+\+)/.exec(text) ?? []
  if (format === '+++') return null
  return head === undefined ? {} : parseEntry(`---\n${head}---\n`, extension)
}

// `loader: scheduled(glob({ … }))`. In `astro dev` everything is seen.
export function scheduled<T extends { name: string, load: (context: any) => Promise<void> }> (loader: T): T & { load: (context: any) => Promise<void> } {
  return {
    ...loader,
    async load (context: Context) {
      await loader.load(context)
      const { collection } = context
      const shared = current()
      const rule = shared?.schedule.collections[collection] ?? fail(`«${collection}» usa scheduled() y no está en \`schedule\` de astro.config.mjs`)
      const { schedule, now, wrapped, found } = shared!
      wrapped.add(collection)
      const list: Found[] = []
      const files = new Set<string>()
      for (const [id, { filePath }] of context.store.entries()) {
        // As written in the file: the schema of the project may drop the field or read it in another zone.
        if (!filePath || files.has(filePath)) fail(`«${collection}»: scheduled() necesita una entrada por archivo, con el cargador glob()`)
        files.add(filePath!)
        const text = readFileSync(join(fileURLToPath(context.config.root.href), filePath!), 'utf8')
        const raw = schedulingData(text, extname(filePath!))
        if (!raw) fail(`${filePath}: no se pueden leer sus fechas; usa YAML o JSON`)
        const data = { ...raw, ...Object.fromEntries([rule.publish, rule.retire, rule.draft, rule.redirectField].flatMap(field => field ? [[field, fieldOf(raw!, field, filePath!)]] : [])) } as Record<string, unknown>
        const times = timesOf(data, rule, schedule.timeZone)
        for (const [field, at] of [[rule.publish, times.publish], [rule.retire, times.retire]] as const) {
          if (Number.isNaN(at)) fail(`${filePath}: no se entiende la fecha de «${field}» («${String(data[field!])}»). Se escribe 2027-01-05 o 2027-01-05 10:00`)
        }
        if (times.publish === undefined && times.retire === undefined) continue
        const own = rule.redirectField ? data[rule.redirectField] : undefined
        const target = typeof own === 'string' && validTarget(own.trim()) ? own.trim() : rule.redirect ?? ''
        const title = [data.title, data.titulo, data.name, data.nombre].find(value => typeof value === 'string' && value.trim())
        list.push({ collection, id, file: filePath!, title: String(title ?? id), state: stateOf(times, now), target, ...times })
      }
      found.set(collection, list)
      const hidden = list.filter(({ state }) => state !== 'live')
      if (!hidden.length) return
      const count = (state: State) => hidden.filter(item => item.state === state).length
      context.logger.info(`${collection}: ${count('waiting')} sin publicar todavía y ${count('retired')} retiradas por fecha${context.watcher ? '; en desarrollo se ven' : ''}`)
      if (!context.watcher) for (const { id } of hidden) context.store.delete(id)
    }
  }
}

const all = (shared: Shared): Found[] => [...shared.found.values()].flat()

// What the Worker carries: the instants to come and, for the panel, the entry each one is of.
export function planOf (root: string): SchedulePlan | undefined {
  const shared = current()
  if (!shared) return undefined
  const { now, schedule: { timeZone } } = shared
  const entries = new Map(readContent(root)?.entries.map(entry => [entry.file, entry]))
  const found = all(shared)
  const items = found.filter(({ state, retire }) => state !== 'live' || retire !== undefined).map(({ collection, id, file, title, publish, retire, state }): ScheduleItem => {
    // As the CMS knows it. What is already out only has one date left.
    const entry = entries.get(file)
    return { collection, id: entry?.id ?? id, title: entry?.title ?? title, ...(entry ? { kind: entry.kind } : {}), ...(state === 'waiting' ? { publish } : {}), ...(retire === undefined ? {} : { retire }) }
  })
  const changes = found.flatMap(({ publish, retire, state }) => state === 'retired' ? [] : [publish, retire]).filter((at): at is number => at !== undefined && at > now)
  const source = process.env.GITHUB_SHA
  return { built: now, timeZone, changes: [...new Set(changes)].sort((a, b) => a - b), items, ...(/^[a-f0-9]{40}$/.test(source ?? '') ? { source } : {}) }
}

const NOTE = '# Generado por sansolea: páginas retiradas por fecha.'

// Leaves the redirects of what is retired in `_redirects`, before the rules of the project: they are
// exact, and Cloudflare reads those first. 302: the entry comes back if its date is changed.
// Returns the addresses that lead somewhere else.
export function writeRetired (dir: string, origin: string, logger: { warn: (text: string) => void }): string[] {
  const shared = current()
  if (!shared) return []
  const missing = Object.keys(shared.schedule.collections).filter(name => !shared.wrapped.has(name))
  // Without it, everything would come out before its time.
  if (missing.length) fail(`\`schedule\`: falta \`scheduled()\` en el cargador de «${missing.join('», «')}», en src/content.config.ts`)
  const rules = new Map<string, string>()
  for (const { collection, id, state, target } of all(shared)) {
    if (state !== 'retired' || !target) continue
    const from = encodeURI(shared.schedule.collections[collection]!.page!.replace('{id}', id))
    rules.set(from, target)
  }
  if (!rules.size) return []
  const file = join(dir, '_redirects')
  const project = existsSync(file) ? readFileSync(file, 'utf8') : ''
  // One that ends up where it began, by itself or through others that are retired too, never answers.
  const plain = (address: string) => { const { host, pathname } = new URL(address, origin); return `${host.replace(/^www\./, '')}${pathname.replace(/\/$/, '')}` }
  const existing = readRules(project).filter(({ from, to, status }) => URL.canParse(from, origin) && URL.canParse(to, origin) && /^(301|302|303|307|308)!?$/.test(status))
  const next = new Map(existing.filter(({ from }) => !/\*|\/:[A-Za-z]/.test(from)).map(({ from, to }) => [plain(from), plain(to)]))
  for (const [from, to] of rules) next.set(plain(from), plain(to))
  // A wildcard or placeholder already governs its matching destinations. Use a direct URL
  // there so a project rule cannot send an automatically retired URL back into the same chain.
  const dynamic = existing.filter(({ from }) => /\*|\/:[A-Za-z]/.test(from)).map(({ from }) => {
    const pattern = plain(from).split(/(\*|\/:[A-Za-z]\w*)/).map(piece => piece === '*' ? '.*' : piece.startsWith('/:') ? '/[^/]+' : piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')
    return new RegExp(`^${pattern}$`)
  })
  for (const from of [...rules.keys()]) {
    const seen = new Set<string>()
    let at: string | undefined = plain(from)
    let matched = false
    while (at !== undefined && !seen.has(at)) {
      if (seen.size && !next.has(at) && dynamic.some(pattern => pattern.test(at!))) { matched = true; break }
      seen.add(at)
      at = next.get(at)
    }
    if (at === undefined) continue
    logger.warn(`${from}: retirada; ${matched ? 'el destino coincide con una regla dinámica; usa una dirección directa' : 'su redirección forma un bucle'}`)
    rules.delete(from)
  }
  if (!rules.size) return []
  writeFileSync(file, `${NOTE}\n${[...rules].map(([from, to]) => `${from} ${to} 302`).join('\n')}\n\n${project}`.trimEnd() + '\n')
  return [...rules.keys()]
}

// The same commit is another site once a date has passed: the Netlify mirror compares it (cli/netlify.ts).
const EDITION = '.astro/solea-schedule'
export interface ScheduleEdition { built: number, edition: string }
export function writeEdition (root: string): void {
  const shared = current()
  const file = join(root, EDITION)
  rmSync(file, { force: true })
  if (!shared) return
  const passed = all(shared).flatMap(({ publish, retire }) => [publish, retire]).filter((at): at is number => at !== undefined && at <= shared.now)
  const edition = passed.length ? new Date(passed.reduce((a, b) => Math.max(a, b))).toISOString() : ''
  mkdirSync(join(root, '.astro'), { recursive: true })
  writeFileSync(file, JSON.stringify({ built: shared.now, edition }))
}
export function readEdition (root: string): ScheduleEdition | null {
  try { return JSON.parse(readFileSync(join(root, EDITION), 'utf8')) } catch { return null }
}
export const editionOf = (root: string): string => readEdition(root)?.edition ?? ''

export function editionAnnotation (edition: ScheduleEdition): string {
  return `solea-schedule=${edition.built}:${edition.edition || '-'}`
}

export function editionFromMessage (message: string): ScheduleEdition | null {
  const [, built, edition] = /(?:^|\s)solea-schedule=(\d+):(-|\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/.exec(message) ?? []
  return built && edition ? { built: Number(built), edition: edition === '-' ? '' : edition } : null
}

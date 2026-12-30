import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { audit, pageLookup } from './audit.ts'
import { llms, robots, sitemap } from './files.ts'
import type { LlmsOptions, RobotsOptions } from './files.ts'
import { headerRobots } from './headers.ts'
import { decodePath, parsePage } from './html.ts'
import type { PageInfo } from './html.ts'
import { isContent } from './links.ts'
import { countRules, MAX_DYNAMIC, MAX_STATIC, withSlashRules } from './redirects.ts'

// The same warning in many pages is one line: a site without a share image does not bury the rest.
export function together (warnings: string[]): string[] {
  const pages = new Map<string, string[]>()
  for (const warning of warnings) {
    const [, page, text] = /^(\/\S*): (.+)$/s.exec(warning) ?? [, '', warning]
    pages.set(text!, [...(pages.get(text!) ?? []), page!])
  }
  return [...pages].map(([text, [first, ...rest]]) => `${first ? `${first}: ` : ''}${text}${rest.length ? ` (también en ${rest.slice(0, 3).join(', ')}${rest.length > 3 ? ` y ${rest.length - 3} más` : ''})` : ''}`)
}

export interface SeoOptions {
  // `'error'` fails the build on errors; `'warn'` only reports; `false` skips the audit.
  // Default: `'error'`, or `'warn'` when the CI publishes an edit saved in the CMS (`SOLEA_CMS_EDIT`, set by `solea deploy`).
  audit?: 'error' | 'warn' | false
  // Link prefixes that are not prerendered pages (server routes, redirects).
  ignoreLinks?: string[]
  // Recommended structured data the project does not have, with the reason (`{ 'Product.gtin': 'Fabricación propia, sin código de barras' }`).
  // Only silences warnings: what Google requires always fails.
  schemaOmit?: Record<string, string>
  // Generated unless the project ships its own file in `public/`.
  sitemap?: boolean
  // Paths of server-rendered pages to add to the sitemap. The build cannot see them: list only the indexable ones.
  sitemapExtra?: string[]
  robots?: boolean | RobotsOptions
  llms?: boolean | LlmsOptions
  // 301 between an address with and without its final slash, added to `_redirects` for every page and
  // every rule of the project. `false` leaves `public/_redirects` as it is.
  slashRedirects?: boolean
  // Addresses taken down by date that lead to another page (`schedule`).
  redirected?: string[]
  // File where the findings are left as JSON (`SOLEA_REPORT`, set by `solea deploy`).
  report?: string
}

export interface Logger {
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
}

// `index.html` → `/`, `a/index.html` → `/a/`, `a.html` → `/a`.
function pagePath (relative: string): string {
  const path = `/${relative.replaceAll('\\', '/')}`
  return path.endsWith('/index.html') ? path.slice(0, -'index.html'.length) : path.slice(0, -'.html'.length)
}

function crawl (dir: string, relative = ''): string[] {
  return readdirSync(join(dir, relative), { withFileTypes: true }).flatMap(entry => {
    const path = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) return entry.name === '_astro' ? [] : crawl(dir, path)
    return entry.name.endsWith('.html') ? [path] : []
  })
}

// Files a search engine or a network asks for to verify the site: not pages.
const VERIFICATION = /^(?:google[\da-f]+|yandex_[\da-f]+|pinterest-[\da-z]+)\.html$/

// Runs after the build over the prerendered HTML: audits it and writes
// sitemap.xml, robots.txt and llms.txt (a file the project ships itself is kept).
export function runSeoBuild (dir: string, origin: string, options: SeoOptions, logger: Logger): void {
  const files = crawl(dir)
  const verification = files.filter(file => VERIFICATION.test(file))
  if (verification.length) logger.warn(`${verification.join(', ')}: Workers lo sirve con una redirección y la verificación puede fallar; usa el registro DNS o la etiqueta meta`)
  const pages: PageInfo[] = files
    .filter(file => !file.startsWith('admin/') && !VERIFICATION.test(file))
    .map(file => parsePage(pagePath(file), readFileSync(join(dir, file), 'utf8')))
  if (existsSync(join(dir, '_headers'))) {
    const robotsOf = headerRobots(readFileSync(join(dir, '_headers'), 'utf8'), origin)
    for (const page of pages) page.robots = [page.robots ?? [], robotsOf(page.path)].flat().join(', ') || undefined
  }
  const find = pageLookup(pages)
  // A page of the build is already in the sitemap, or must not be.
  const extra = (options.sitemap === false ? [] : options.sitemapExtra ?? []).filter(path => {
    if (!URL.canParse(path, origin)) { logger.warn(`sitemapExtra: «${path}» no es una dirección válida`); return false }
    const { pathname } = new URL(path, origin)
    const page = find(decodePath(pathname))
    const admin = /^\/admin(\/|$)/.test(pathname)
    if (admin || (page && !isContent(page, origin, find))) logger.warn(`sitemapExtra: ${path} no es indexable (noindex o canonical a otra página) y se queda fuera de sitemap.xml`)
    return !page && !admin
  })
  const write = (name: string, content: string): void => {
    if (existsSync(join(dir, name))) { logger.info(`${name}: se conserva el del proyecto`); return }
    writeFileSync(join(dir, name), content)
    logger.info(`${name} generado`)
  }

  if (options.sitemap !== false) write('sitemap.xml', sitemap(pages, origin, extra))
  if (options.robots !== false) write('robots.txt', robots(origin, options.robots === true ? {} : options.robots))
  if (options.llms !== false) write('llms.txt', llms(pages, origin, options.llms === true ? {} : options.llms))

  const file = join(dir, '_redirects')
  const project = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (options.slashRedirects !== false) {
    // The panels are pages too, though not audited.
    const { text, added, total } = withSlashRules(files.filter(file => !VERIFICATION.test(file)).map(pagePath), project, origin)
    if (added) { writeFileSync(file, text); logger.info(`_redirects: ${added} direcciones con y sin barra final`) }
    if (total > MAX_STATIC) logger.warn(`_redirects: ${total} reglas con las de barra final, y Cloudflare admite ${MAX_STATIC}; no se añaden (Workers responderá 307 a la dirección sin barra)`)
  }
  const { fixed, dynamic } = countRules(project)
  if (fixed > MAX_STATIC) logger.error(`_redirects: ${fixed} reglas exactas; Cloudflare ignora las que pasen de ${MAX_STATIC}`)
  if (dynamic > MAX_DYNAMIC) logger.error(`_redirects: ${dynamic} reglas desde la primera con * o :nombre; Cloudflare ignora las que pasen de ${MAX_DYNAMIC}. Pon las exactas antes`)

  if (options.audit === false) return
  const redirected = new Set(options.redirected?.map(path => decodePath(path).replace(/\/$/, '')))
  const result = audit(pages, {
    origin,
    ignoreLinks: ['/api/', '/admin', ...(options.ignoreLinks ?? [])],
    schemaOmit: options.schemaOmit,
    assetExists: path => existsSync(join(dir, path)) || redirected.has(path.replace(/\/$/, ''))
  })
  if (options.report) writeFileSync(options.report, JSON.stringify(result.issues))
  const warnings = together(result.warnings)
  for (const warning of warnings) logger.warn(warning)
  if (result.errors.length === 0) {
    logger.info(`SEO: ${pages.length} páginas, sin errores${warnings.length ? `, ${warnings.length} ${warnings.length === 1 ? 'aviso, que no impide' : 'avisos, que no impiden'} publicar` : ''}`)
    return
  }
  // Called as methods: Astro's logger needs its `this`.
  for (const error of result.errors) {
    if (options.audit === 'warn') logger.warn(error)
    else logger.error(error)
  }
  if (options.audit !== 'warn') throw new Error(`sansolea: ${result.errors.length} errores de SEO (ver arriba; seo.audit: 'warn' los deja como aviso)`)
}

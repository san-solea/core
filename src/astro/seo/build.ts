import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { audit } from './audit.ts'
import { llms, robots, sitemap } from './files.ts'
import type { LlmsOptions, RobotsOptions } from './files.ts'
import { parsePage } from './html.ts'
import type { PageInfo } from './html.ts'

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
  // Paths of server-rendered pages to add to the sitemap (the build cannot see them).
  sitemapExtra?: string[]
  robots?: boolean | RobotsOptions
  llms?: boolean | LlmsOptions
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

// Runs after the build over the prerendered HTML: audits it and writes
// sitemap.xml, robots.txt and llms.txt (a file the project ships itself is kept).
export function runSeoBuild (dir: string, origin: string, options: SeoOptions, logger: Logger): void {
  const pages: PageInfo[] = crawl(dir)
    .filter(file => !file.startsWith('admin/'))
    .map(file => parsePage(pagePath(file), readFileSync(join(dir, file), 'utf8')))
  const write = (name: string, content: string): void => {
    if (existsSync(join(dir, name))) { logger.info(`${name}: se conserva el del proyecto`); return }
    writeFileSync(join(dir, name), content)
    logger.info(`${name} generado`)
  }

  if (options.sitemap !== false) write('sitemap.xml', sitemap(pages, origin, options.sitemapExtra))
  if (options.robots !== false) write('robots.txt', robots(origin, options.robots === true ? {} : options.robots))
  if (options.llms !== false) write('llms.txt', llms(pages, origin, options.llms === true ? {} : options.llms))

  if (options.audit === false) return
  const result = audit(pages, {
    origin,
    ignoreLinks: ['/api/', '/admin', ...(options.ignoreLinks ?? [])],
    schemaOmit: options.schemaOmit,
    assetExists: path => existsSync(join(dir, path))
  })
  if (options.report) writeFileSync(options.report, JSON.stringify(result.issues))
  for (const warning of result.warnings) logger.warn(warning)
  if (result.errors.length === 0) {
    logger.info(`SEO: ${pages.length} páginas, sin errores${result.warnings.length ? `, ${result.warnings.length} avisos` : ''}`)
    return
  }
  // Called as methods: Astro's logger needs its `this`.
  for (const error of result.errors) {
    if (options.audit === 'warn') logger.warn(error)
    else logger.error(error)
  }
  if (options.audit !== 'warn') throw new Error(`sansolea: ${result.errors.length} errores de SEO (ver arriba; seo.audit: 'warn' los deja como aviso)`)
}

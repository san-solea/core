import { resolveLink } from '../link-target.ts'
import { canonicalUrl, isIndexable } from './html.ts'
import type { PageInfo } from './html.ts'
import { auditLinks, canonicalOf } from './links.ts'
import { auditSchema } from './schema-audit.ts'

export interface AuditOptions {
  // Public origin of the site (`https://example.com`).
  origin: string
  // Link prefixes that are not prerendered pages (server routes, redirects).
  ignoreLinks?: string[]
  // True when `path` (`/uploads/a.pdf`) is a file of the build that is not a page.
  assetExists: (path: string) => boolean
  // Recommended structured data the project cannot give, with the reason:
  // `{ 'Product.gtin': 'Fabricación propia, sin código de barras' }`.
  schemaOmit?: Record<string, string>
}

// One finding as data, for the CMS notices (`src/cli/publish/`); `errors` and `warnings` are its log lines.
export interface AuditIssue {
  level: 'error' | 'warning'
  page: string
  code: 'lang' | 'link' | 'anchor' | 'title' | 'title-long' | 'title-repeated' | 'description' | 'description-long' | 'description-short' | 'description-repeated' | 'canonical' | 'h1' | 'h1-many' | 'alt' | 'og' | 'hreflang' | 'schema' | 'orphan' | 'deep' | 'nofollow' | 'obfuscated-only' | 'noindex-link'
  text: string
  // Link or fragment that fails.
  target?: string
  // `Type.field` of the structured data.
  key?: string
}

export interface AuditResult {
  errors: string[]
  warnings: string[]
  issues: AuditIssue[]
}

// Every page a visitor can open: `/blog/` for `blog/index.html`, `/x` for `x.html`.
export function pageLookup (pages: PageInfo[]): (pathname: string) => PageInfo | undefined {
  const byPath = new Map(pages.map(page => [page.path, page]))
  return pathname => {
    const trimmed = pathname.replace(/\/+$/, '')
    return byPath.get(pathname) ?? byPath.get(`${trimmed}/`) ?? byPath.get(trimmed) ?? byPath.get(`${trimmed}.html`)
  }
}

type Report = (page: PageInfo, code: AuditIssue['code'], text: string, target?: string) => void

// `/categor%EDa/` cannot be decoded: a broken link, not a broken build.
const decode = (text: string, how = decodeURI): string => { try { return how(text) } catch { return text } }

function checkLinks (page: PageInfo, find: ReturnType<typeof pageLookup>, options: AuditOptions, error: Report): void {
  const base = new URL(page.path, options.origin)
  const urls = new Map<string, URL>()
  for (const href of new Set(page.links)) {
    if (/^(mailto|tel|sms|whatsapp|javascript|data):/i.test(href)) continue
    try { urls.set(href, new URL(href, base)) } catch { error(page, 'link', `enlace no válido «${href}»`, href) }
  }
  for (const href of new Set(page.obfuscatedLinks)) {
    const url = href === undefined ? undefined : resolveLink(href, base)
    if (url && href !== undefined) urls.set(href, url)
    else error(page, 'link', 'enlace ofuscado no válido', href)
  }
  for (const [href, url] of urls) {
    if (url.origin !== options.origin) continue
    if (options.ignoreLinks?.some(prefix => url.pathname.startsWith(prefix))) continue
    const target = url.pathname === base.pathname ? page : find(decode(url.pathname))
    if (!target) {
      if (!options.assetExists(decode(url.pathname))) error(page, 'link', `enlace roto «${href}»`, href)
      continue
    }
    const fragment = decode(url.hash.slice(1), decodeURIComponent)
    if (fragment && fragment !== 'top' && !target.ids.has(fragment)) error(page, 'anchor', `el ancla «#${fragment}» no existe en ${target.path}`, href)
  }
}

// Pure checks over parsed pages (admin and `noindex` pages are not content). Errors
// break the build; warnings are advice that a page may legitimately ignore.
export function audit (pages: PageInfo[], options: AuditOptions): AuditResult {
  const issues: AuditIssue[] = []
  const report = (level: AuditIssue['level']): Report => (page, code, text, target) => { issues.push({ level, page: page.path, code, text, ...(target === undefined ? {} : { target }) }) }
  const error = report('error')
  const warn = report('warning')
  const find = pageLookup(pages)
  const titles = new Map<string, string>()
  const descriptions = new Map<string, string>()

  for (const page of pages) {
    if (!page.lang) error(page, 'lang', `falta lang en <html>`)
    checkLinks(page, find, options, error)
    if (!isIndexable(page)) continue

    if (!page.title) error(page, 'title', `falta <title>`)
    else {
      if (page.title.length > 70) warn(page, 'title-long', `<title> de ${page.title.length} caracteres (recomendado ≤ 70)`)
      const other = titles.get(page.title)
      if (other) warn(page, 'title-repeated', `mismo <title> que ${other}`)
      else titles.set(page.title, page.path)
    }
    if (!page.description) error(page, 'description', `falta meta description`)
    else {
      if (page.description.length > 175) warn(page, 'description-long', `description de ${page.description.length} caracteres (recomendado ≤ 160)`)
      if (page.description.length < 50) warn(page, 'description-short', `description de ${page.description.length} caracteres (demasiado corta)`)
      const other = descriptions.get(page.description)
      if (other) warn(page, 'description-repeated', `misma description que ${other}`)
      else descriptions.set(page.description, page.path)
    }
    if (!page.canonical) error(page, 'canonical', `falta rel=canonical`)
    else if (canonicalUrl(page, options.origin)?.origin !== options.origin) error(page, 'canonical', `canonical fuera del sitio «${page.canonical}»`)
    else if (!canonicalOf(page, options.origin, find)) error(page, 'canonical', `canonical apunta a una página que no existe «${page.canonical}»`)
    if (page.h1 === 0) error(page, 'h1', `falta <h1>`)
    else if (page.h1 > 1) warn(page, 'h1-many', `${page.h1} <h1>`)
    if (page.imagesWithoutAlt > 0) error(page, 'alt', `${page.imagesWithoutAlt} imagen(es) sin alt (usa alt="" si es decorativa)`)
    if (!page.ogTitle || !page.ogDescription) warn(page, 'og', `faltan Open Graph (og:title / og:description)`)
    else if (!page.ogImage) warn(page, 'og', `falta og:image`)

    if (page.alternates.length > 0) {
      const self = (canonicalUrl(page, options.origin) ?? new URL(page.path, options.origin)).pathname
      if (!page.alternates.some(alternate => new URL(alternate.href, options.origin).pathname === self)) {
        error(page, 'hreflang', `hreflang sin referencia a sí misma`)
      }
      for (const alternate of page.alternates) {
        const url = new URL(alternate.href, options.origin)
        if (url.origin !== options.origin) continue
        const target = find(url.pathname)
        if (!target) error(page, 'hreflang', `hreflang ${alternate.lang} apunta a una página que no existe «${alternate.href}»`)
        else if (target !== page && !target.alternates.some(back => new URL(back.href, options.origin).pathname.replace(/\/$/, '') === self.replace(/\/$/, ''))) {
          error(page, 'hreflang', `hreflang ${alternate.lang} no es recíproco (${target.path} no enlaza de vuelta)`)
        }
      }
    }
  }
  const linking = auditLinks(pages, options, find)
  const structured = auditSchema(pages, options, find)
  const lines = (level: AuditIssue['level']): string[] => issues.filter(issue => issue.level === level).map(issue => `${issue.page}: ${issue.text}`)
  return { errors: [...lines('error'), ...structured.errors], warnings: [...lines('warning'), ...linking.warnings, ...structured.warnings], issues: [...issues, ...linking.issues, ...structured.issues] }
}

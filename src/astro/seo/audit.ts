import type { PageInfo } from './html.ts'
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

export interface AuditResult {
  errors: string[]
  warnings: string[]
}

const isIndexable = (page: PageInfo): boolean => !/\bnoindex\b/i.test(page.robots ?? '')

// Every page a visitor can open: `/blog/` for `blog/index.html`, `/x` for `x.html`.
export function pageLookup (pages: PageInfo[]): (pathname: string) => PageInfo | undefined {
  const byPath = new Map(pages.map(page => [page.path, page]))
  return pathname => {
    const trimmed = pathname.replace(/\/+$/, '')
    return byPath.get(pathname) ?? byPath.get(`${trimmed}/`) ?? byPath.get(trimmed) ?? byPath.get(`${trimmed}.html`)
  }
}

function checkLinks (page: PageInfo, find: ReturnType<typeof pageLookup>, options: AuditOptions, errors: string[]): void {
  const base = new URL(page.path, options.origin)
  for (const href of new Set(page.links)) {
    if (/^(mailto|tel|sms|whatsapp|javascript|data):/i.test(href)) continue
    let url: URL
    try { url = new URL(href, base) } catch { errors.push(`${page.path}: enlace no válido «${href}»`); continue }
    if (url.origin !== options.origin) continue
    if (options.ignoreLinks?.some(prefix => url.pathname.startsWith(prefix))) continue
    const target = url.pathname === base.pathname ? page : find(decodeURI(url.pathname))
    if (!target) {
      if (!options.assetExists(decodeURI(url.pathname))) errors.push(`${page.path}: enlace roto «${href}»`)
      continue
    }
    const fragment = decodeURIComponent(url.hash.slice(1))
    if (fragment && fragment !== 'top' && !target.ids.has(fragment)) errors.push(`${page.path}: el ancla «#${fragment}» no existe en ${target.path}`)
  }
}

// Pure checks over parsed pages (admin and `noindex` pages are not content). Errors
// break the build; warnings are advice that a page may legitimately ignore.
export function audit (pages: PageInfo[], options: AuditOptions): AuditResult {
  const errors: string[] = []
  const warnings: string[] = []
  const find = pageLookup(pages)
  const titles = new Map<string, string>()
  const descriptions = new Map<string, string>()

  for (const page of pages) {
    if (!page.lang) errors.push(`${page.path}: falta lang en <html>`)
    checkLinks(page, find, options, errors)
    if (!isIndexable(page)) continue

    if (!page.title) errors.push(`${page.path}: falta <title>`)
    else {
      if (page.title.length > 70) warnings.push(`${page.path}: <title> de ${page.title.length} caracteres (recomendado ≤ 70)`)
      const other = titles.get(page.title)
      if (other) warnings.push(`${page.path}: mismo <title> que ${other}`)
      else titles.set(page.title, page.path)
    }
    if (!page.description) errors.push(`${page.path}: falta meta description`)
    else {
      if (page.description.length > 175) warnings.push(`${page.path}: description de ${page.description.length} caracteres (recomendado ≤ 160)`)
      if (page.description.length < 50) warnings.push(`${page.path}: description de ${page.description.length} caracteres (demasiado corta)`)
      const other = descriptions.get(page.description)
      if (other) warnings.push(`${page.path}: misma description que ${other}`)
      else descriptions.set(page.description, page.path)
    }
    if (!page.canonical) errors.push(`${page.path}: falta rel=canonical`)
    else if (new URL(page.canonical, options.origin).origin !== options.origin) errors.push(`${page.path}: canonical fuera del sitio «${page.canonical}»`)
    else if (!find(new URL(page.canonical, options.origin).pathname)) errors.push(`${page.path}: canonical apunta a una página que no existe «${page.canonical}»`)
    if (page.h1 === 0) errors.push(`${page.path}: falta <h1>`)
    else if (page.h1 > 1) warnings.push(`${page.path}: ${page.h1} <h1>`)
    if (page.imagesWithoutAlt > 0) errors.push(`${page.path}: ${page.imagesWithoutAlt} imagen(es) sin alt (usa alt="" si es decorativa)`)
    if (!page.ogTitle || !page.ogDescription) warnings.push(`${page.path}: faltan Open Graph (og:title / og:description)`)
    else if (!page.ogImage) warnings.push(`${page.path}: falta og:image`)

    if (page.alternates.length > 0) {
      const own = new URL(page.canonical ?? page.path, options.origin).pathname
      if (!page.alternates.some(alternate => new URL(alternate.href, options.origin).pathname === own)) {
        errors.push(`${page.path}: hreflang sin referencia a sí misma`)
      }
      for (const alternate of page.alternates) {
        const url = new URL(alternate.href, options.origin)
        if (url.origin !== options.origin) continue
        const target = find(url.pathname)
        if (!target) errors.push(`${page.path}: hreflang ${alternate.lang} apunta a una página que no existe «${alternate.href}»`)
        else if (target !== page && !target.alternates.some(back => new URL(back.href, options.origin).pathname.replace(/\/$/, '') === new URL(page.canonical ?? page.path, options.origin).pathname.replace(/\/$/, ''))) {
          errors.push(`${page.path}: hreflang ${alternate.lang} no es recíproco (${target.path} no enlaza de vuelta)`)
        }
      }
    }
  }
  const structured = auditSchema(pages, options, find)
  return { errors: [...errors, ...structured.errors], warnings: [...warnings, ...structured.warnings] }
}

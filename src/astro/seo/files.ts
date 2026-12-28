import { pageLookup } from './audit.ts'
import { canonicalUrl, decodePath } from './html.ts'
import type { PageInfo } from './html.ts'
import { isContent } from './links.ts'
import { siteProfiles } from './schema-audit.ts'

const escapeXml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

// Indexable pages by canonical URL, once each, in path order.
function indexable (pages: PageInfo[], origin: string): Array<{ url: string, page: PageInfo }> {
  const find = pageLookup(pages)
  const seen = new Map<string, PageInfo>()
  for (const page of pages) {
    if (isContent(page, origin, find)) seen.set((canonicalUrl(page, origin) ?? new URL(page.path, origin)).href, page)
  }
  return [...seen].map(([url, page]) => ({ url, page })).sort((a, b) => a.url.localeCompare(b.url))
}

// `lastmod` only from a real date in the page (article:modified_time): a made-up
// build date would teach crawlers to ignore it.
export function sitemap (pages: PageInfo[], origin: string, extra: string[] = []): string {
  const entries = indexable(pages, origin).map(({ url, page }) => {
    const alternates = page.alternates
      .map(alternate => `    <xhtml:link rel="alternate" hreflang="${escapeXml(alternate.lang)}" href="${escapeXml(new URL(alternate.href, origin).href)}"/>`)
      .join('\n')
    const lastmod = page.modified ? `    <lastmod>${escapeXml(page.modified)}</lastmod>\n` : ''
    return `  <url>\n    <loc>${escapeXml(url)}</loc>\n${lastmod}${alternates ? `${alternates}\n` : ''}  </url>`
  })
  for (const path of extra) entries.push(`  <url>\n    <loc>${escapeXml(new URL(path, origin).href)}</loc>\n  </url>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n`
}

export interface RobotsOptions {
  // Paths crawlers must skip, besides the admin and the API.
  disallow?: string[]
  // Extra lines appended as they are.
  extra?: string
}

// Everything is open, AI crawlers included (the site wants to be cited), except
// the admin, the API and what the project lists.
export function robots (origin: string, options: RobotsOptions = {}): string {
  const rules = ['/admin/', '/api/', ...(options.disallow ?? [])].map(path => `Disallow: ${path}`)
  return `User-agent: *\nAllow: /\n${rules.join('\n')}\n\nSitemap: ${origin}/sitemap.xml\n${options.extra ? `\n${options.extra.trim()}\n` : ''}`
}

export interface LlmsOptions {
  name?: string
  summary?: string
  // Heading for the pages of each first path segment (`blog: 'Artículos'`);
  // the rest go under `home`.
  sections?: Record<string, string>
  home?: string
  // Additional paths for legal documents, including their language variants.
  legalPaths?: string[]
}

// llms.txt: a Markdown map of the site for language models (llmstxt.org).
export function llms (pages: PageInfo[], origin: string, options: LlmsOptions = {}): string {
  const entries = indexable(pages, origin)
  const home = entries.find(entry => new URL(entry.url).pathname === '/')?.page
  const name = options.name ?? home?.siteName ?? new URL(origin).host
  const summary = options.summary ?? home?.description
  const paths = new Set(['/aviso-legal', '/privacidad', '/cookies', ...(options.legalPaths ?? [])]
    .map(path => decodePath(path).replace(/(?:\.html)?\/*$/, '')))
  const isLegal = (page: PageInfo): boolean => paths.has(page.path.replace(/\/+$/, ''))
  const isUtility = (page: PageInfo): boolean =>
    /^\/(?:404|buscar|buscador|search|mapa|mapa-del-sitio|sitemap)(?:\.html)?\/?$/.test(page.path) ||
    /^\/admin(?:\/|$)/.test(page.path)
  const line = (url: string, page: PageInfo): string =>
    `- [${(page.ogTitle ?? page.title ?? url).replaceAll(/[[\]]/g, '')}](${url})${page.description ? `: ${page.description.replaceAll('\n', ' ')}` : ''}`
  const groups = new Map<string, string[]>()
  for (const { url, page } of entries) {
    if (isLegal(page) || isUtility(page)) continue
    const segment = new URL(url).pathname.split('/')[1] ?? ''
    const known = segment && options.sections && Object.hasOwn(options.sections, segment)
    const heading = known ? options.sections![segment]! : options.home ?? 'Páginas'
    const lines = groups.get(heading) ?? []
    lines.push(line(url, page))
    groups.set(heading, lines)
  }
  const legal = new Map<string, PageInfo>()
  const find = pageLookup(pages)
  for (const page of pages) {
    if (!isLegal(page) || isUtility(page)) continue
    const url = canonicalUrl(page, origin) ?? new URL(page.path, origin)
    if (url.origin === origin && find(decodePath(url.pathname)) === page) legal.set(url.href, page)
  }
  const sections = [...groups].map(([heading, lines]) => `## ${heading}\n\n${lines.join('\n')}`)
  if (legal.size) {
    const lines = [...legal].sort(([a], [b]) => a.localeCompare(b)).map(([url, page]) => line(url, page))
    sections.push(`## Legales\n\n${lines.join('\n')}`)
  }
  const profiles = home ? siteProfiles(home, origin) : []
  if (profiles.length) sections.push(`## Perfiles sociales\n\n${profiles.map(url => `- [${new URL(url).hostname}](${url})`).join('\n')}`)
  return `# ${name}\n\n${summary ? `> ${summary}\n\n` : ''}${sections.join('\n\n')}\n`
}

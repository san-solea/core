import type { PageInfo } from './html.ts'

const escapeXml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const isIndexable = (page: PageInfo): boolean => !/\bnoindex\b/i.test(page.robots ?? '')

// Indexable pages by canonical URL, once each, in path order.
function indexable (pages: PageInfo[], origin: string): Array<{ url: string, page: PageInfo }> {
  const seen = new Map<string, PageInfo>()
  for (const page of pages) {
    if (!isIndexable(page) || page.path.startsWith('/admin') || /(^|\/)404(\.html|\/)?$/.test(page.path)) continue
    seen.set(new URL(page.canonical ?? page.path, origin).href, page)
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
}

// llms.txt: a Markdown map of the site for language models (llmstxt.org).
export function llms (pages: PageInfo[], origin: string, options: LlmsOptions = {}): string {
  const entries = indexable(pages, origin)
  const home = entries.find(entry => new URL(entry.url).pathname === '/')?.page
  const name = options.name ?? home?.siteName ?? new URL(origin).host
  const summary = options.summary ?? home?.description
  const groups = new Map<string, string[]>()
  for (const { url, page } of entries) {
    const segment = new URL(url).pathname.split('/')[1] ?? ''
    const known = segment && options.sections && Object.hasOwn(options.sections, segment)
    const heading = known ? options.sections![segment]! : options.home ?? 'Páginas'
    const line = `- [${(page.ogTitle ?? page.title ?? url).replaceAll(/[[\]]/g, '')}](${url})${page.description ? `: ${page.description.replaceAll('\n', ' ')}` : ''}`
    groups.set(heading, [...(groups.get(heading) ?? []), line])
  }
  const sections = [...groups].map(([heading, lines]) => `## ${heading}\n\n${lines.join('\n')}`)
  return `# ${name}\n\n${summary ? `> ${summary}\n\n` : ''}${sections.join('\n\n')}\n`
}

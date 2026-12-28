import { decodeLink } from '../link-target.ts'

// Reads the SEO-relevant parts of a built HTML page. Astro's output is regular, so
// patterns are enough and the package stays free of an HTML parser.

export interface PageInfo {
  // Path of the page in the site (`/blog/hola/`).
  path: string
  lang: string | undefined
  title: string | undefined
  description: string | undefined
  canonical: string | undefined
  robots: string | undefined
  ogTitle: string | undefined
  ogDescription: string | undefined
  ogImage: string | undefined
  siteName: string | undefined
  modified: string | undefined
  alternates: Array<{ lang: string, href: string }>
  h1: number
  imagesWithoutAlt: number
  links: string[]
  // The same links with their `rel`.
  anchors: Array<{ href: string, rel: string | undefined }>
  obfuscatedLinks: Array<string | undefined>
  ids: Set<string>
  jsonLd: string[]
  // What a visitor can read, with a space where each tag was.
  text: string
}

const unescape = (text: string): string => text
  .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ')
  .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (all, hex?: string, dec?: string) => {
    const code = hex ? parseInt(hex, 16) : Number(dec)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

// Attributes may have no value: Astro writes `alt=""` as a bare `alt`, which is valid HTML.
export function attrs (tag: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const match of tag.replace(/^<[\w:-]+/, '').matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    result[match[1]!.toLowerCase()] = unescape(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return result
}

// The rest of a tag: a `>` inside an attribute is valid HTML, and Astro does not escape it.
export const REST = `(?:[^>"']|"[^"]*"|'[^']*')*>`

export const tags = (html: string, name: string): Array<Record<string, string>> =>
  [...html.matchAll(new RegExp(`<${name}\\b${REST}`, 'gi'))].map(match => attrs(match[0]))

export const decodePath = (path: string): string => { try { return decodeURI(path) } catch { return path } }

// The canonical as a full address: a relative one starts from its page.
export function canonicalUrl (page: Pick<PageInfo, 'path' | 'canonical'>, origin: string): URL | undefined {
  const base = new URL(page.path, origin)
  return page.canonical && URL.canParse(page.canonical, base) ? new URL(page.canonical, base) : undefined
}

// `none` is `noindex, nofollow`.
export function robotsHas (page: Pick<PageInfo, 'robots'>, directive: 'noindex' | 'nofollow'): boolean {
  return (page.robots ?? '').split(',').some(item => [directive, 'none'].includes(item.trim().toLowerCase()))
}
export const isIndexable = (page: Pick<PageInfo, 'robots'>): boolean => !robotsHas(page, 'noindex')

export function parsePage (path: string, html: string): PageInfo {
  const head = /<head\b[\s\S]*?<\/head>/i.exec(html)?.[0] ?? ''
  const body = html.slice(html.indexOf(head) + head.length)
  const metas = tags(head, 'meta')
  const meta = (key: string, value: string): string | undefined =>
    metas.find(item => item[key]?.toLowerCase() === value)?.content
  const links = tags(head, 'link')
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]
  const withoutScripts = body.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
  const linkHtml = withoutScripts.replace(/<!--[\s\S]*?-->/g, '')
  const anchors = tags(linkHtml, 'a').flatMap(({ href, rel }) => href === undefined ? [] : [{ href, rel }])
  return {
    path,
    lang: attrs(/<html\b[^>]*>/i.exec(html)?.[0] ?? '').lang,
    title: title === undefined ? undefined : unescape(title.trim()),
    description: meta('name', 'description'),
    canonical: links.find(item => item.rel?.toLowerCase() === 'canonical')?.href,
    robots: meta('name', 'robots'),
    ogTitle: meta('property', 'og:title'),
    ogDescription: meta('property', 'og:description'),
    ogImage: meta('property', 'og:image'),
    siteName: meta('property', 'og:site_name'),
    modified: meta('property', 'article:modified_time') ?? meta('property', 'article:published_time'),
    alternates: links
      .filter(item => item.rel?.toLowerCase() === 'alternate' && item.hreflang && item.href)
      .map(item => ({ lang: item.hreflang!, href: item.href! })),
    h1: tags(withoutScripts, 'h1').length,
    imagesWithoutAlt: tags(withoutScripts, 'img').filter(item => item.alt === undefined).length,
    links: anchors.map(({ href }) => href),
    anchors,
    obfuscatedLinks: tags(linkHtml, '(?:button|span)').flatMap(item =>
      item.role === 'link' && item['data-solea-link'] !== undefined ? [decodeLink(item['data-solea-link'])] : []),
    ids: new Set([...withoutScripts.matchAll(/\s(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)].map(match => match[1] ?? match[2]!)),
    jsonLd: [...head.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi), ...body.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]!),
    text: unescape(withoutScripts.replace(/<!--[\s\S]*?-->|<(template|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(new RegExp(`</?[a-z]${REST}`, 'gi'), ' ').replace(/<[^>]+>/g, ' '))
  }
}

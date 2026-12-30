import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { messageDestination } from './messaging.ts'
import type { Logger } from './seo/build.ts'
import { attrs, REST, tags } from './seo/html.ts'

// Content Security Policy of each prerendered page, in a `<meta>` with the hashes of its own inline
// scripts. Not Astro's `security.csp`: that one covers every route (it would break /admin/, whose
// CMS comes from a CDN) and leaves out `is:inline` scripts such as the one of <Analytics>.

// Sources to add to each directive: `{ 'frame-src': ['https://www.youtube-nocookie.com'] }`.
export type CspOptions = Record<string, string[]>

const BASE: CspOptions = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  // `style` attributes admit no hash.
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'connect-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"]
}
// Advertising domains are enabled explicitly for a GA4 property linked to Ads.
// https://developers.google.com/tag-platform/security/guides/csp#google_analytics
const GA4: CspOptions = {
  'script-src': ['https://*.googletagmanager.com'],
  'img-src': ['https://*.google-analytics.com', 'https://*.googletagmanager.com'],
  'connect-src': ['https://*.google-analytics.com', 'https://*.googletagmanager.com', 'https://*.google.com']
}
export function googleAdsSources (domains: string[], options: CspOptions = {}): CspOptions {
  const regional = domains.map(domain => {
    if (!/^google\.[a-z]{2}(?:\.[a-z]{2})?$/.test(domain)) {
      throw new Error(`sansolea: googleAdsDomains necesita dominios como google.es o google.co.uk (recibido: «${domain}»)`)
    }
    return `https://*.${domain}`
  })
  const ads = ['https://*.google.com', ...regional, 'https://*.g.doubleclick.net']
  return {
    'img-src': ads,
    'connect-src': [...ads, 'https://pagead2.googlesyndication.com'],
    // A new `frame-src` would stop falling back to the site's own `default-src`.
    'frame-src': ['https://www.googletagmanager.com', ...(options['frame-src'] ? [] : options['default-src'] ?? [])]
  }
}
// A browser ignores these in a `<meta>`.
const HEADER_ONLY = ['frame-ancestors', 'report-uri', 'sandbox']
// They replace `script-src` and `style-src`, so the hashes would no longer count.
const SPLIT = /^(script|style)-src-(?:elem|attr)$/

const merge = (base: CspOptions, extra: CspOptions): CspOptions => {
  const policy = { ...base }
  for (const [name, sources] of Object.entries(extra)) {
    policy[name] = [...new Set([...(policy[name] ?? ["'self'"]).filter(source => source !== "'none'"), ...sources])]
  }
  return policy
}

export function checkCsp (options: CspOptions): void {
  for (const [name, sources] of Object.entries(options)) {
    if (HEADER_ONLY.includes(name)) throw new Error(`sansolea: csp «${name}» solo vale como cabecera; ponla en public/_headers`)
    const whole = SPLIT.exec(name)?.[1]
    if (whole) throw new Error(`sansolea: csp «${name}» anularía las huellas; usa «${whole}-src»`)
    if (!/^[a-z]+(-[a-z]+)*$/.test(name) || !Array.isArray(sources) || sources.some(source => !/^[^\s;,"<>]+$/.test(source))) {
      throw new Error(`sansolea: csp «${name}»: usa una lista de orígenes, por ejemplo { 'frame-src': ['https://www.youtube-nocookie.com'] }`)
    }
  }
}

const SCRIPT = new RegExp(`<script\\b(${REST})([\\s\\S]*?)</script>`, 'gi')
// The rest (JSON-LD, data) is not code: the browser does not ask for its hash.
const CODE = /^(?:|module|importmap|speculationrules|(?:text|application)\/(?:javascript|ecmascript))$/i

// Same length, so that positions still hold.
const withoutComments = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, comment => ' '.repeat(comment.length))

const hashes = (html: string): string[] => [...html.matchAll(SCRIPT)].flatMap(([, tag, code]) => {
  const { src, type = '' } = attrs(`<script${tag}`)
  // The browser reads every line break as `\n` before computing the hash.
  return src !== undefined || !CODE.test(type.trim()) ? [] : [`'sha256-${createHash('sha256').update(code!.replace(/\r\n?/g, '\n')).digest('base64')}'`]
})

function allowed (url: URL, sources: string[]): boolean {
  return sources.some(source => {
    if (/^[a-z][a-z\d+.-]*:$/i.test(source)) return url.protocol === source.toLowerCase()
    const host = /^(?:[a-z][a-z\d+.-]*:\/\/)?([^/:]+)/i.exec(source)?.[1]?.toLowerCase()
    if (!host || source.startsWith("'")) return source === '*'
    return host === '*' || (host.startsWith('*.') ? url.hostname.endsWith(host.slice(1)) : url.hostname === host)
  })
}

// What the policy will block, as far as the HTML tells (not what a script loads later).
function blocked (html: string, policy: CspOptions, origin: string): string[] {
  const found = new Set<string>()
  const check = (value: string | undefined, directive: string): void => {
    if (!value || !URL.canParse(value, origin)) return
    const url = new URL(value, origin)
    if (url.origin !== origin && !allowed(url, policy[directive] ?? policy['default-src']!)) found.add(`${url.protocol === 'data:' ? 'data:' : url.origin} (${directive})`)
  }
  const markup = withoutComments(html.replace(SCRIPT, '<script$1</script>')).replace(/<style\b[\s\S]*?<\/style>/gi, '')
  for (const [name, attribute, directive] of [
    ['script', 'src', 'script-src'], ['iframe', 'src', 'frame-src'], ['img', 'src', 'img-src'], ['link', 'href', 'style-src'],
    ['video', 'src', 'media-src'], ['audio', 'src', 'media-src'], ['source', 'src', 'media-src'], ['form', 'action', 'form-action']
  ] as const) {
    for (const tag of tags(markup, name)) {
      if (name === 'link' && !/\bstylesheet\b/i.test(tag.rel ?? '')) continue
      check(tag[attribute], directive)
      // `srcset`: only images have it, also in the <source> of a <picture>.
      for (const [, value] of (tag.srcset ?? '').matchAll(/(?:^|,)\s*([^\s,]\S*)/g)) check(value, 'img-src')
    }
  }
  if (!policy['script-src']!.includes("'unsafe-inline'")) for (const [tag] of markup.matchAll(new RegExp(`<[a-z][\\w:-]*\\b${REST}`, 'gi'))) {
    const handler = Object.keys(attrs(tag)).find(name => /^on[a-z]+$/.test(name))
    if (handler) found.add(`atributo ${handler}="…" (pásalo a un <script>)`)
  }
  // The policy of the first page stays while <ClientRouter> changes the content.
  if (tags(markup, 'meta').some(tag => tag.name === 'astro-view-transitions-enabled')) found.add('los scripts en línea de las páginas a las que se llegue con <ClientRouter> (usa las transiciones del navegador)')
  return [...found]
}

// After the charset, which has to be among the first bytes, unless something loads before it.
function insert (html: string, meta: string): string | undefined {
  const markup = withoutComments(html)
  const head = new RegExp(`<head\\b${REST}`, 'i').exec(markup)
  if (!head) return undefined
  const start = head.index + head[0].length
  const charset = new RegExp(`<meta\\s+charset\\b${REST}`, 'i').exec(markup.slice(start))
  const at = charset && !/<(?:script|link|style)\b/i.test(markup.slice(start, start + charset.index)) ? start + charset.index + charset[0].length : start
  return html.slice(0, at) + meta + html.slice(at)
}

export function runCspBuild (dir: string, publicDir: string | undefined, origin: string, options: CspOptions, logger: Logger, ads?: CspOptions): void {
  let pages = 0
  const warnings = new Map<string, string>()
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(name => name.replaceAll('\\', '/'))) {
    // The panels carry their own, and a loose file of `public/` is not a page of the site.
    if (!file.endsWith('.html') || file.startsWith('admin/') || (publicDir && existsSync(join(publicDir, file)))) continue
    const html = readFileSync(join(dir, file), 'utf8')
    if (tags(withoutComments(html), 'meta').some(tag => tag['http-equiv']?.toLowerCase() === 'content-security-policy')) continue
    const contacts = tags(withoutComments(html), 'form')
      .filter(tag => tag.method?.toLowerCase() === 'get' && tag['data-solea-message'] !== undefined)
      .flatMap(tag => messageDestination(tag.action ?? '')?.sources ?? [])
    const base = contacts.length ? merge(BASE, { 'form-action': contacts }) : BASE
    const ga4 = html.includes('googletagmanager.com')
    const advertising = ads && tags(withoutComments(html), 'script').some(tag => tag['data-solea-ga4'] !== undefined)
    const policy = merge(ga4 ? merge(base, advertising ? merge(GA4, ads) : GA4) : base, options)
    for (const problem of blocked(html, policy, origin)) if (!warnings.has(problem)) warnings.set(problem, file)
    // With 'unsafe-inline' a hash would cancel it.
    const scripts = policy['script-src']!
    if (!scripts.includes("'unsafe-inline'")) policy['script-src'] = [...scripts, ...new Set(hashes(html))]
    const content = Object.entries(policy).map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ')
    const result = insert(html, `<meta http-equiv="content-security-policy" content="${content}">`)
    if (!result) { logger.warn(`CSP: ${file} no tiene <head> y se queda sin política`); continue }
    writeFileSync(join(dir, file), result)
    pages++
  }
  for (const [problem, file] of warnings) logger.warn(`CSP: el navegador bloqueará ${problem} en ${file}`)
  logger.info(`CSP: ${pages} páginas con política de seguridad`)
}

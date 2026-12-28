import { resolveLink } from '../link-target.ts'
import type { AuditIssue, AuditOptions } from './audit.ts'
import { canonicalUrl, decodePath, isIndexable, robotsHas } from './html.ts'
import type { PageInfo } from './html.ts'

// How the pages of the site are reached from each other: what no link leads to, or only a long
// chain, is hard to find for a visitor and for Google. Only advice, one line for each kind.

const MAX_CLICKS = 3
type Find = (pathname: string) => PageInfo | undefined

const some = (items: string[], limit = 5): string => `${items.slice(0, limit).join(', ')}${items.length > limit ? ` y ${items.length - limit} más` : ''}`

export function auditLinks (pages: PageInfo[], options: AuditOptions, find: Find): { warnings: string[], issues: AuditIssue[] } {
  const content = pages.filter(page => isContent(page, options.origin, find))
  const indexable = new Set(content)
  const home = find('/')
  // The home of each language is a way in too.
  const homes = new Set(home ? [home, ...home.alternates.flatMap(({ href }) => {
    const url = URL.canParse(href, options.origin) ? new URL(href, options.origin) : undefined
    const page = url?.origin === options.origin ? find(decodePath(url.pathname)) : undefined
    return page && indexable.has(page) ? [page] : []
  })] : [])
  const linked = new Set<PageInfo>()
  const obfuscated = new Set<PageInfo>()
  const next = new Map<PageInfo, Set<PageInfo>>()
  const nofollow = new Map<string, Set<PageInfo>>()
  const toNoindex = new Map<string, Set<PageInfo>>()
  const remember = (map: Map<string, Set<PageInfo>>, path: string, page: PageInfo): void => {
    map.set(path, (map.get(path) ?? new Set()).add(page))
  }

  // A link to a copy counts for its canonical, unless the copy is `noindex`.
  const canonicalTarget = (page: PageInfo): PageInfo =>
    (isIndexable(page) ? canonicalOf(page, options.origin, find) : undefined) ?? page

  for (const page of pages) {
    const base = new URL(page.path, options.origin)
    const targets = new Set<PageInfo>()
    next.set(page, targets)
    for (const href of new Set(page.obfuscatedLinks)) {
      const url = href === undefined ? undefined : resolveLink(href, base)
      const found = url?.origin === options.origin ? find(decodePath(url.pathname)) : undefined
      if (!found || found === page) continue
      const target = canonicalTarget(found)
      if (target !== page) obfuscated.add(target)
    }
    for (const { href, rel } of page.anchors) {
      if (!URL.canParse(href, base)) continue
      const url = new URL(href, base)
      const local = url.origin === options.origin
      const found = local ? find(decodePath(url.pathname)) : undefined
      if (local && !found && options.ignoreLinks?.some(prefix => url.pathname.startsWith(prefix))) continue
      const lost = /(?:^|\s)nofollow(?:\s|$)/i.test(rel ?? '')
      if (lost) remember(nofollow, local ? found?.path ?? decodePath(url.pathname) : url.href, page)
      // Fragment-only controls jump within the same document. They do not lead to another page.
      if (found && !href.trimStart().startsWith('#') && !isIndexable(found)) remember(toNoindex, found.path, page)
      if (!found || found === page) continue
      const target = canonicalTarget(found)
      if (target === page) continue
      linked.add(target)
      if (!lost && !robotsHas(page, 'nofollow')) targets.add(target)
    }
  }

  const warnings: string[] = []
  const issues: AuditIssue[] = []
  const add = (page: string, code: AuditIssue['code'], text: string, target?: string): void => { issues.push({ level: 'warning', page, code, text, ...(target === undefined ? {} : { target }) }) }

  const hidden = new Set(content.filter(page => !homes.has(page) && !linked.has(page) && obfuscated.has(page)))
  for (const page of hidden) add(page.path, 'obfuscated-only', 'solo la enlazan enlaces ofuscados')
  if (hidden.size) warnings.push(`páginas indexables enlazadas solo por enlaces ofuscados (${hidden.size}): ${some([...hidden].map(page => page.path))}. Enlázalas con un enlace normal o ponles noindex`)

  // Without a home in the build (the server renders it) there is nothing to count from.
  if (home) {
    const clicks = new Map<PageInfo, number>([...homes].map(page => [page, 0]))
    // A Map grows while it is read: breadth first.
    for (const [page, count] of clicks) for (const target of next.get(page)!) if (indexable.has(target) && !clicks.has(target)) clicks.set(target, count + 1)

    const orphans = content.filter(page => page !== home && !linked.has(page) && !hidden.has(page))
    const rest = content.filter(page => page !== home && linked.has(page))
    const unreached = rest.filter(page => !clicks.has(page))
    const far = rest.filter(page => (clicks.get(page) ?? 0) > MAX_CLICKS).sort((a, b) => clicks.get(b)! - clicks.get(a)!)
    for (const page of orphans) add(page.path, 'orphan', 'ninguna página la enlaza')
    for (const page of unreached) add(page.path, 'deep', 'no se llega desde la portada pasando solo por páginas indexables')
    for (const page of far) add(page.path, 'deep', `a ${clicks.get(page)} clics de la portada`)
    const paths = (list: PageInfo[]): string => some(list.map(page => page.path))
    if (orphans.length) warnings.push(`páginas indexables que ninguna otra enlaza (${orphans.length}): ${paths(orphans)}. Enlázalas o ponles noindex`)
    if (unreached.length) warnings.push(`páginas indexables a las que no se llega desde la portada pasando solo por páginas indexables y enlaces sin nofollow (${unreached.length}): ${paths(unreached)}. Enlázalas desde una indexable o ponles noindex`)
    if (far.length) warnings.push(`páginas indexables a más de ${MAX_CLICKS} clics de la portada (${far.length}): ${some(far.map(page => `${page.path} a ${clicks.get(page)}`))}`)
  }

  const reportTargets = (targets: Map<string, Set<PageInfo>>, code: AuditIssue['code'], message: string, summary: string): void => {
    if (!targets.size) return
    const list = [...targets].map(([path, from]) => {
      for (const page of from) add(page.path, code, `${message} ${path}`, path)
      return `${path} (desde ${from.size === 1 ? [...from][0]!.path : `${from.size} páginas`})`
    })
    warnings.push(`${summary} (${list.length}): ${some(list)}`)
  }
  reportTargets(toNoindex, 'noindex-link', 'enlace normal a página noindex', 'páginas noindex con enlaces normales')
  reportTargets(nofollow, 'nofollow', 'enlace con rel=nofollow a', 'enlaces internos o externos con rel=nofollow')
  return { warnings, issues }
}

// The page of the build its canonical names; undefined if none or not there.
export function canonicalOf (page: PageInfo, origin: string, find: Find): PageInfo | undefined {
  const url = canonicalUrl(page, origin)
  return url?.origin === origin ? find(decodePath(url.pathname)) : undefined
}

// What may be in Google and in the sitemap: indexable, not the error page nor a copy of another.
export function isContent (page: PageInfo, origin: string, find: Find): boolean {
  if (!isIndexable(page) || /^\/admin(\/|$)/.test(page.path) || /(^|\/)404(\.html|\/)?$/.test(page.path)) return false
  return !page.canonical || canonicalOf(page, origin, find) === page
}

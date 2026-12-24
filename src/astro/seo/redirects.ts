// Addresses that differ only in their final slash (Cloudflare `_redirects`).

// Cloudflare silently skips the rules of `_redirects` over these limits. Every rule after the first
// one with `*` or `:name` counts as dynamic, even if it has none.
export const MAX_STATIC = 2000
export const MAX_DYNAMIC = 100

export interface RedirectRule { from: string, to: string, status: string }

export function readRules (text: string): RedirectRule[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
    .map(line => line.split(/\s+/)).filter(parts => parts.length === 2 || parts.length === 3)
    .map(([from, to, status = '302']) => ({ from: from!, to: to!, status }))
}

const isDynamic = (path: string): boolean => /\*|\/:[A-Za-z]/.test(path)
const isFile = (path: string): boolean => /\.[A-Za-z0-9]{1,5}\/?$/.test(path)
// As Cloudflare compares it: `/diseño` and `/dise%C3%B1o` are the same address.
const encoded = (path: string): string => { try { return encodeURI(decodeURI(path)) } catch { return path } }
const bareHost = (url: string): string => (/^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? '').toLowerCase().replace(/^www\./, '')
// The path of this site a rule leads to, whether written with its domain or without. Empty: another site.
const target = (to: string, origin: string): string => {
  const host = bareHost(to)
  if (host && host !== bareHost(origin)) return ''
  return encoded(to.replace(/^https?:\/\/[^/?#]+/i, '').split(/[?#]/)[0] || '/')
}
// The other spelling of a path: with or without its final slash.
const other = (path: string): string => path.endsWith('/') ? path.slice(0, -1) : `${path}/`

// Workers compares a path to the letter, and moves `/page` to `/page/` with a 307, which search
// engines take as temporary. So the project writes each old address once and nothing else:
// - every page gets a 301 from its other spelling;
// - every static rule also answers with the other spelling, unless that is a page, has a rule of
//   its own or is where the rule leads (it would loop). Addresses of files are left alone.
export function slashRules (paths: string[], project: string, origin: string): RedirectRule[] {
  const rules = readRules(project)
  const pages = new Set(paths.filter(path => path !== '/' && !/(^|\/)404\/?$/.test(path)).map(encoded))
  const taken = new Set([...rules.map(rule => encoded(rule.from)), ...pages])
  const added: RedirectRule[] = []
  const add = (rule: RedirectRule): void => {
    if (taken.has(rule.from)) return
    taken.add(rule.from)
    added.push(rule)
  }
  for (const page of pages) add({ from: other(page), to: page, status: '301' })
  for (const { from, to, status } of rules) {
    if (!from.startsWith('/') || from === '/' || isDynamic(from) || isFile(from)) continue
    const twin = encoded(other(from))
    if (target(to, origin) !== twin) add({ from: twin, to, status })
  }
  return added
}

export function countRules (text: string): { fixed: number, dynamic: number } {
  const rules = readRules(text)
  const first = rules.findIndex(rule => isDynamic(rule.from))
  const fixed = first < 0 ? rules.length : first
  return { fixed, dynamic: rules.length - fixed }
}

// The project's file with those rules first: exact addresses, before any `*`.
export function withSlashRules (paths: string[], project: string, origin: string): { text: string, added: number, total: number } {
  const added = slashRules(paths, project, origin)
  const total = added.length + countRules(project).fixed
  if (!added.length || total > MAX_STATIC) return { text: project, added: 0, total }
  const lines = added.map(({ from, to, status }) => `${from} ${to} ${status}`)
  return { text: `# Generado por sansolea: la misma dirección con y sin barra final.\n${lines.join('\n')}\n\n${project}`.trimEnd() + '\n', added: added.length, total }
}

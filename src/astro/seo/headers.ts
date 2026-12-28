// `noindex` given as a header in Cloudflare's `_headers`, which the HTML does not tell.

interface Rule { pattern: string, detach: boolean, values: string[] }

// As Cloudflare runs them: blocks with the same pattern are one rule, `! X-Robots-Tag` goes before the
// values of its rule, and rules go in byte order of their pattern, not in that of the file.
// https://developers.cloudflare.com/workers/static-assets/headers/#attach-a-header
function readRules (text: string): Rule[] {
  const rules = new Map<string, Rule>()
  let rule: Rule | undefined
  for (const line of text.split(/\r?\n/)) {
    const content = line.trim()
    if (!content || content.startsWith('#')) continue
    if (/^(?:\/|https?:\/\/)/i.test(content)) {
      rule = rules.get(content) ?? { pattern: content, detach: false, values: [] }
      rules.set(content, rule)
      continue
    }
    const value = /^x-robots-tag\s*:(.*)$/i.exec(content)?.[1]
    if (value !== undefined) rule?.values.push(value)
    else if (rule && /^!\s*x-robots-tag$/i.test(content)) rule.detach = true
  }
  return [...rules.values()].filter(({ detach, values }) => detach || values.length)
    .sort((a, b) => Buffer.compare(Buffer.from(a.pattern), Buffer.from(b.pattern)))
}

const encoded = (path: string): string => { try { return encodeURI(decodeURI(path)) } catch { return path } }

// `*` is anything; `:name`, anything up to the next slash (or dot, in the host).
const matcher = (pattern: string, name: string): RegExp =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replace(/:[A-Za-z]\w*/g, name)}$`)

function matches (pattern: string, path: string, origin: URL): boolean {
  const absolute = /^https?:\/\/([^/]+)(.*)$/i.exec(pattern)
  if (!absolute) return matcher(encoded(pattern), '[^/]+').test(encoded(path))
  // A site still on its workers.dev address is checked as what it will be on its own domain.
  if (origin.hostname.endsWith('.workers.dev') || !matcher(absolute[1]!.toLowerCase(), '[^.]+').test(origin.hostname)) return false
  return matcher(encoded(absolute[2] || '/'), '[^/]+').test(encoded(path))
}

// What Google obeys of `noindex, nofollow` or `googlebot: noindex`; what is said to another robot is not for it.
function forGoogle (value: string): string[] {
  let agent = ''
  return value.split(',').flatMap(item => {
    const named = /^\s*([\w-]+)\s*:\s*(.*)$/.exec(item)
    const rule = named && !/^(max-|unavailable_after$)/i.test(named[1]!)
    if (rule) agent = named[1]!.toLowerCase()
    return agent === '' || agent === 'googlebot' ? [(rule ? named[2]! : item).trim()] : []
  })
}

// The directives a page gets from `_headers`, to add to those of its `<meta name="robots">`.
export function headerRobots (text: string, origin: string): (path: string) => string[] {
  const rules = readRules(text)
  const site = new URL(origin)
  return path => {
    let found: string[] = []
    for (const { pattern, detach, values } of rules) {
      if (matches(pattern, path, site)) found = [...(detach ? [] : found), ...values.flatMap(forGoogle)]
    }
    return found
  }
}

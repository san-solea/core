// `noindex` given as a header in Cloudflare's `_headers`, which the HTML does not tell.

interface Block { pattern: string, values: Array<string | null> }

// `null` is `! X-Robots-Tag`, which removes what the blocks before it gave.
function readRobots (text: string): Block[] {
  const blocks: Block[] = []
  for (const line of text.split(/\r?\n/)) {
    const content = line.trim()
    if (!content || content.startsWith('#')) continue
    if (!/^\s/.test(line)) { blocks.push({ pattern: content, values: [] }); continue }
    const value = /^x-robots-tag\s*:(.*)$/i.exec(content)?.[1]
    if (value !== undefined) blocks.at(-1)?.values.push(value)
    else if (/^!\s*x-robots-tag$/i.test(content)) blocks.at(-1)?.values.push(null)
  }
  return blocks.filter(block => block.values.length)
}

const encoded = (path: string): string => { try { return encodeURI(decodeURI(path)) } catch { return path } }

// `*` is anything; `:name`, anything up to the next slash (or dot, in the host).
const matcher = (pattern: string, name: string): RegExp =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replace(/:[A-Za-z]\w*/g, name)}$`)

function matches (pattern: string, path: string, origin: URL): boolean {
  const absolute = /^https?:\/\/([^/]+)(.*)$/i.exec(pattern)
  if (!absolute) return matcher(encoded(pattern), '[^/]+').test(encoded(path))
  // A site still on its workers.dev address is checked as what it will be on its own domain.
  if (origin.hostname.endsWith('.workers.dev') || !matcher(absolute[1]!.toLowerCase(), '[^.]+').test(origin.host)) return false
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
  const blocks = readRobots(text)
  const site = new URL(origin)
  return path => {
    let found: string[] = []
    for (const { pattern, values } of blocks) {
      if (!matches(pattern, path, site)) continue
      for (const value of values) found = value === null ? [] : [...found, ...forGoogle(value)]
    }
    return found
  }
}

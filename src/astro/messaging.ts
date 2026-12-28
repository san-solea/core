// Redirects from wa.me land on api.whatsapp.com and may continue to the web client.
const SOURCES: Record<string, string[]> = {
  'wa.me': ['https://wa.me', 'https://api.whatsapp.com', 'https://web.whatsapp.com', 'https://www.whatsapp.com'],
  't.me': ['https://t.me']
}

export function messageDestination (href: string): { url: URL, sources: string[] } | undefined {
  const url = URL.parse(href)
  if (url?.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  if (url.hostname === 'wa.me' && !/^\/\d+\/?$/.test(url.pathname)) return undefined
  if (url.hostname === 't.me' && !/^\/(?!share\/?$)[A-Za-z0-9_]+\/?$/i.test(url.pathname)) return undefined
  if (Object.hasOwn(SOURCES, url.hostname)) return { url, sources: SOURCES[url.hostname]! }
  return undefined
}

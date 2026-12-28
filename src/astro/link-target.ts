// The same format is used at render time, on activation and by the built-HTML audit.
export function encodeLink (href: string): string {
  return btoa(encodeURIComponent(href))
}

export function decodeLink (value: string): string | undefined {
  try { return decodeURIComponent(atob(value)) } catch { return undefined }
}

export function resolveLink (href: string, base: string | URL): URL | undefined {
  if (!href.trim()) return undefined
  try {
    const url = new URL(href, base)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url
  } catch { /* Invalid URL. */ }
  return undefined
}

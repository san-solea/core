// Contact links and event names for analytics (no DOM: tested in Node).
const KINDS: Array<[RegExp, string]> = [
  [/^tel:\+?/i, 'phone'],
  [/^https:\/\/(?:wa\.me\/(?=\d|message\/)|api\.whatsapp\.com\/send\/?\?phone=)/i, 'whatsapp'],
  [/^https:\/\/t\.me\/(?!share(?:[/?#]|$))(?=[a-z0-9_])/i, 'telegram'],
  [/^mailto:/i, 'email_send'],
  [/^https:\/\/(?:(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|g\.page|maps\.apple\.com|(?:www\.)?bing\.com\/maps|(?:www\.)?openstreetmap\.org)/i, 'address']
]

// Kind of contact link and its label (the number, address or URL).
export function contactLink (href: string): { type: string, label: string } | null {
  for (const [pattern, type] of KINDS) {
    if (pattern.test(href)) return { type, label: type === 'address' ? href : href.replace(pattern, '').replace(/\?.*$/, '') }
  }
  return null
}

// Google's event naming rules; `none` or an invalid name means no event.
export function eventName (value: string | undefined): string {
  const name = (value ?? '').trim() || 'contact'
  if (name === 'none' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) || /^(?:google_|ga_|firebase_)/i.test(name)) return ''
  return name
}

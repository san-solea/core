// Content rules ported from the audited GAS processor (b706fec2…9913). A match
// never rejects: the submission is stored as `review` and sends nothing.
import { looksLikeFiller } from './filler.ts'

export const SPAM_PHRASES = Object.freeze([
  'viagra', 'cialis', 'casino', 'poker', 'lottery', 'winner', 'click here', 'buy now',
  'free money', 'seo service', 'web traffic', 'backlink'
])
const BLOCKED_EMAIL_DOMAINS = Object.freeze(['sigismail.com'])

function matchesPhrase (text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(text)
}

// Same acceptance as GAS /^[^\s@]+@[^\s@]+\.[^\s@]+$/ without backtracking.
export function looksLikeEmail (value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 254 || /\s/.test(value)) return false
  const at = value.indexOf('@')
  if (at < 1 || at !== value.lastIndexOf('@')) return false
  const domain = value.slice(at + 1)
  const dot = domain.indexOf('.', 1)
  return dot > 0 && dot < domain.length - 1
}

const countUrls = (text: string) => (text.match(/https?:\/\//gi) || []).length

// `singles`: values of the optional one-line fields. A sign-up form asks for the
// web, Instagram, Facebook, video… each in its own field: a value that is just
// one link is an answer, not spam. Links in messages and among text still count.
const ONE_URL = /^\s*https?:\/\/\S+\s*$/i
// `texts`: the values of the fields the visitor writes freely (`text` and `area`).
export function spamReasons ({ honeypot, values, texts = [], singles = [], email, validEmail = looksLikeEmail }: { honeypot?: string, values: string[], texts?: string[], singles?: string[], email?: string, validEmail?: (value: string) => boolean }): string[] {
  const reasons: string[] = []
  if (honeypot) reasons.push('honeypot')
  const text = values.join(' ')
  if (text.trim()) {
    if (countUrls(text) - singles.filter(value => ONE_URL.test(value) && countUrls(value) === 1).length > 2) reasons.push('too_many_urls')
    if (/[\u0400-\u04FF\u4E00-\u9FFF]/.test(text)) reasons.push('unexpected_script')
    const lower = text.toLowerCase()
    const matched = SPAM_PHRASES.filter(phrase => matchesPhrase(lower, phrase))
    if (matched.length) reasons.push(`spam_words:${matched.join('|')}`)
  }
  if (looksLikeFiller(texts)) reasons.push('filler_text')
  if (email) {
    if (!validEmail(email)) reasons.push('invalid_email')
    else if (BLOCKED_EMAIL_DOMAINS.includes((email.split('@')[1] ?? '').toLowerCase())) reasons.push('blocked_email_domain')
  }
  return reasons
}

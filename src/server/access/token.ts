// The GitHub token the CMS writes with. Either a fixed one (CMS_GITHUB_TOKEN) or, better, one that
// lasts an hour and only reaches this repository, asked of the agency's broker (broker.ts) with this
// site's key: the private key of the GitHub App never reaches a client's Cloudflare account.
import { FormsError } from '../forms/http.ts'
import type { Env, Fetch, Now } from '../types.ts'

const TIMEOUT_MS = 15_000
// Renewed before it expires, so that a long save does not run out of it halfway.
const MARGIN_MS = 10 * 60_000
const REPO = /^[\w.-]+\/[\w.-]+$/

// By isolate: asking again is cheap, and the token is not written anywhere.
const cache = new Map<string, { token: string, expires: number }>()

async function ask (url: string, key: string, repo: string, fetch: Fetch): Promise<{ token: string, expires: number } | null> {
  let status = 0
  try {
    const address = new URL(url)
    if (address.protocol !== 'https:') return null
    address.searchParams.set('repo', repo)
    const response = await fetch(address.href, { method: 'POST', headers: { authorization: `Bearer ${key}` }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
    status = response.status
    if (response.ok) {
      const { token, expires_at } = await response.json<{ token?: unknown, expires_at?: unknown }>()
      const expires = Date.parse(String(expires_at))
      if (typeof token === 'string' && token && Number.isFinite(expires)) return { token, expires }
    }
  } catch {}
  console.error('cms_token_refused', status)
  return null
}

export async function cmsToken (env: Env, repo: string, fetch: Fetch, now: Now): Promise<string> {
  const { CMS_TOKEN_URL: url, CMS_TOKEN_KEY: key, CMS_GITHUB_TOKEN: fixed } = env
  if (!url && !key) {
    if (!fixed) throw new FormsError('cms_token_missing', 503)
    return fixed
  }
  // Half configured: it is said, instead of going on with a fixed token nobody remembers.
  if (!url || !key) throw new FormsError('cms_token_missing', 503)
  const id = `${url} ${repo.toLowerCase()} ${key}`
  const known = cache.get(id)
  if (known && known.expires - MARGIN_MS > now()) return known.token
  const fresh = await ask(url, key, repo, fetch)
  if (fresh) {
    cache.set(id, fresh)
    return fresh.token
  }
  // The broker does not answer, but what is left of the last token still works.
  if (known && known.expires > now()) return known.token
  throw new FormsError('cms_token_unavailable', 503)
}

// GitHub said no to it: the next request asks for another one.
export function forgetToken (token: string): void {
  for (const [id, known] of cache) if (known.token === token) cache.delete(id)
}

export const validRepo = (repo: unknown): repo is string => typeof repo === 'string' && REPO.test(repo) && !/(^|\/)\.{1,2}(\/|$)/.test(repo)

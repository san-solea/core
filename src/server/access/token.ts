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
const cache = new Map<string, { token: string, until: number }>()

function brokerUrl (env: Env): string | null {
  if (!env.CMS_TOKEN_URL || !env.CMS_TOKEN_KEY) return null
  try {
    return new URL(env.CMS_TOKEN_URL).protocol === 'https:' ? env.CMS_TOKEN_URL : null
  } catch {
    return null
  }
}

export async function cmsToken (env: Env, repo: string, fetch: Fetch, now: Now): Promise<string> {
  const url = brokerUrl(env)
  if (!url) {
    if (!env.CMS_GITHUB_TOKEN) throw new FormsError('cms_token_missing', 503)
    return env.CMS_GITHUB_TOKEN
  }
  const id = `${url} ${repo.toLowerCase()} ${env.CMS_TOKEN_KEY}`
  const known = cache.get(id)
  if (known && known.until > now()) return known.token
  let answer: { token?: unknown, expires_at?: unknown } = {}
  let status = 0
  try {
    const response = await fetch(url, {
      method: 'POST',
      body: JSON.stringify({ repo }),
      headers: { authorization: `Bearer ${env.CMS_TOKEN_KEY}`, 'content-type': 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    status = response.status
    if (response.ok) answer = await response.json()
  } catch {}
  const expires = Date.parse(String(answer.expires_at))
  if (typeof answer.token !== 'string' || !answer.token || !Number.isFinite(expires)) {
    console.error('cms_token_refused', status)
    throw new FormsError('cms_token_unavailable', 503)
  }
  cache.set(id, { token: answer.token, until: expires - MARGIN_MS })
  return answer.token
}

// GitHub said no to it: the next request asks for another one.
export function forgetToken (token: string): void {
  for (const [id, known] of cache) if (known.token === token) cache.delete(id)
}

export const validRepo = (repo: unknown): repo is string => typeof repo === 'string' && REPO.test(repo) && !/(^|\/)\.{1,2}(\/|$)/.test(repo)

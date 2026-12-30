// GitHub session of the CMS as the credential of project panels (forms, orders):
// a person is admitted when the token has push access to the site repository, the
// same permission the CMS needs to publish. Shared by the forms and commerce admins.

// A positive check is reused for a few minutes per isolate (one subrequest instead
// of one per panel call): a revoked permission keeps working until it expires.
// Denials are kept for a minute, so a junk token costs one GitHub call per isolate
// and minute at most.
const GITHUB_TTL_MS = 5 * 60 * 1000
const GITHUB_DENY_MS = 60 * 1000
import type { Fetch, Now } from '../types.ts'

const cache = new Map<string, { ok: boolean, until: number }>()
// Token formats GitHub issues (OAuth, PAT, app); anything else is refused without asking GitHub.
export const GITHUB_TOKEN = /^(gh[opsu]_[A-Za-z0-9]{30,250}|github_pat_\w{40,250}|[0-9a-f]{40})$/

async function digest (value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

type Installations = { installations?: { id: number, account?: { login?: string }, permissions?: Record<string, string>, repository_selection?: string, suspended_at?: string | null }[] }

// Is the App of this token installed in this repository, and may it write there?
async function appWrites (ask: (path: string) => Promise<Response>, repo: string): Promise<boolean> {
  const read = async <T>(path: string) => {
    const response = await ask(path)
    return response.ok ? await response.json<T>().catch(() => null) : null
  }
  const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase()
  const { installations = [] } = await read<Installations>('/user/installations?per_page=100') ?? {}
  const found = installations.find(item => same(item.account?.login, repo.split('/')[0]!) && item.permissions?.contents === 'write' && !item.suspended_at)
  if (!found) return false
  if (found.repository_selection === 'all') return true
  for (let page = 1; page <= 5; page++) {
    const { repositories = [] } = await read<{ repositories?: { full_name: string }[] }>(`/user/installations/${Number(found.id)}/repositories?per_page=100&page=${page}`) ?? {}
    if (repositories.some(item => same(item.full_name, repo))) return true
    if (repositories.length < 100) break
  }
  return false
}

// Resolves true (push access) or false (anything else). Throws Error('github_unavailable')
// when GitHub itself cannot answer: down or rate limited is not a verdict on the person.
export async function hasPushAccess (repo: string, credential: string, { fetch = globalThis.fetch, now = () => Date.now(), userAgent = 'solea' }: { fetch?: Fetch, now?: Now, userAgent?: string } = {}): Promise<boolean> {
  if (!GITHUB_TOKEN.test(credential)) return false
  const key = await digest(`${repo}\n${credential}`)
  const cached = cache.get(key)
  if (cached && cached.until > now()) return cached.ok
  const ask = async (path: string) => {
    let response: Response
    try {
      response = await fetch(`https://api.github.com${path}`, {
        headers: { authorization: `Bearer ${credential}`, accept: 'application/vnd.github+json', 'user-agent': userAgent, 'x-github-api-version': '2022-11-28' },
        signal: AbortSignal.timeout(8000)
      })
    } catch {
      throw new Error('github_unavailable')
    }
    if (response.status >= 500 || response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) throw new Error('github_unavailable')
    return response
  }
  const response = await ask(`/repos/${repo}`)
  const data = response.ok ? await response.json<{ permissions?: Record<string, boolean> }>().catch(() => null) : null
  const permissions = data?.permissions || {}
  // permissions are the person's; OAuth and classic tokens also list their own
  // scopes: a token without repo access (another app's) is not enough.
  const scopes = response.headers.get('x-oauth-scopes')
  const person = Boolean(permissions.push || permissions.maintain || permissions.admin)
  // A person's token of a GitHub App (`ghu_`) has no scopes: what counts is that the App may write
  // in this repository, or any App they once authorised would open the panel.
  const scoped = credential.startsWith('ghu_')
    ? person && await appWrites(ask, repo)
    : scopes === null || /(^|[\s,])(public_)?repo([\s,]|$)/.test(scopes)
  const ok = scoped && person
  if (cache.size >= 200) for (const old of [...cache.keys()].slice(0, 50)) cache.delete(old)
  cache.set(key, { ok, until: now() + (ok ? GITHUB_TTL_MS : GITHUB_DENY_MS) })
  return ok
}

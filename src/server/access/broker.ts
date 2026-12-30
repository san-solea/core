// The agency's Worker (one for every site; `workers/access/`), which is the only one that holds the
// private key of the GitHub App. It does three things:
//   POST /token?repo=owner/repo      + the site's key → a GitHub token of that repository
//   GET  /api/access/google/relay    the return address of Google for signing in to every site (pass.ts)
//   GET  /api/forms/google/relay     the one of «Conectar Gmail» (grants.ts)
//   GET  /auth, /callback            signing in to the CMS with GitHub (github.ts)
// It stores nothing. A site's key is derived from its repository, so there is no list to keep: a
// site stops working by taking its repository out of the App and raising its number in KEY_VERSIONS
// (another repository could have the same name some day).
import { githubLogin } from './github.ts'
import { exchange } from './google.ts'
import { PASS_MS, PASS_PATH, sealPass, unpack } from './pass.ts'
import { relayCallback, relayTarget } from '../forms/grants.ts'
import { timingSafeEqual } from '../forms/http.ts'
import { validRepo } from './token.ts'
import type { GitHubLoginEnv } from './github.ts'
import type { Ticket } from './pass.ts'
import type { Env, Fetch, Now } from '../types.ts'

const API = 'https://api.github.com'
const TIMEOUT_MS = 10_000
// Writing files; the rest is how the CMS and the notice of /admin/ know whether a change is published.
// Always spelled out: what the App may be given later does not reach the sites.
export const PERMISSIONS = { contents: 'write', actions: 'read', checks: 'read', deployments: 'read', statuses: 'read', metadata: 'read' }
const encoder = new TextEncoder()

export interface BrokerEnv extends GitHubLoginEnv {
  GITHUB_APP_ID?: string
  // PKCS#8 («BEGIN PRIVATE KEY»): GitHub gives PKCS#1, and workers/access/README.md converts it.
  GITHUB_APP_KEY?: string
  SITE_KEYS_SECRET?: string
  // {"owner/repo": 2} once the first key of that site is no longer good.
  KEY_VERSIONS?: string
  // The client of Google for signing in. Its secret lives only here, not in the sites.
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
}

const b64 = (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })

export async function siteKey (secret: string, repo: string, version = 1): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `site_${b64(await crypto.subtle.sign('HMAC', key, encoder.encode(`cms-token:${version}:${repo.toLowerCase()}`)))}`
}

function versionOf (env: BrokerEnv, repo: string): number {
  const versions = JSON.parse(env.KEY_VERSIONS || '{}') as Record<string, number>
  return Number(Object.entries(versions).find(([name]) => name.toLowerCase() === repo.toLowerCase())?.[1] ?? 1)
}

async function appToken (env: BrokerEnv, now: number): Promise<string> {
  const der = Uint8Array.from(atob(env.GITHUB_APP_KEY!.replace(/-----[^-]+-----|\s/g, '')), char => char.charCodeAt(0))
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const seconds = Math.floor(now / 1000)
  const body = [{ alg: 'RS256', typ: 'JWT' }, { iat: seconds - 60, exp: seconds + 540, iss: env.GITHUB_APP_ID }].map(part => b64(encoder.encode(JSON.stringify(part)))).join('.')
  return `${body}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(body)))}`
}

async function issue (request: Request, env: BrokerEnv, fetch: Fetch, now: Now): Promise<Response> {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_KEY || !env.SITE_KEYS_SECRET || env.SITE_KEYS_SECRET.length < 32) return json({ error: 'not_configured' }, 503)
  // In the address, so that nobody without a key makes it read a body.
  const repo = new URL(request.url).searchParams.get('repo')
  const given = /^Bearer (\S{1,200})$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
  // The same answer for a wrong key and for a repository that does not exist.
  if (!validRepo(repo) || !timingSafeEqual(given, await siteKey(env.SITE_KEYS_SECRET, repo, versionOf(env, repo)))) return json({ error: 'forbidden' }, 403)
  const jwt = await appToken(env, now())
  const github = (path: string, body?: unknown) => fetch(`${API}${path}`, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers: { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json', 'user-agent': 'solea-access', 'x-github-api-version': '2022-11-28' },
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  const installation = await github(`/repos/${repo}/installation`)
  if (!installation.ok) {
    console.error('installation_error', repo, installation.status)
    return json({ error: installation.status === 404 ? 'app_not_installed' : 'github_error' }, 502)
  }
  const { id } = await installation.json<{ id: number }>()
  const answer = await github(`/app/installations/${Number(id)}/access_tokens`, { repositories: [repo.split('/')[1]], permissions: PERMISSIONS })
  if (!answer.ok) {
    console.error('token_error', repo, answer.status)
    return json({ error: 'github_error' }, 502)
  }
  const { token, expires_at } = await answer.json<{ token: string, expires_at: string }>()
  console.log('token_issued', repo)
  return json({ token, expires_at })
}

// Google's answer to a sign-in. Where it goes comes from the nonce of its token, which nobody can change;
// the state only serves to return a refusal, which carries nothing.
async function signIn (request: Request, env: BrokerEnv, fetch: Fetch, now: Now): Promise<Response> {
  const url = new URL(request.url)
  const state = url.searchParams.get('state') ?? ''
  const go = (target: URL, name: string, value: string) => {
    target.searchParams.set('state', state)
    target.searchParams.set(name, value)
    return new Response(null, { status: 302, headers: { location: target.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' } })
  }
  const starter = relayTarget(env as Env, unpack<Ticket>(state.split('.')[0]).s)
  const code = url.searchParams.get('code')
  if (!starter) return json({ error: 'forbidden' }, 400)
  if (!code) return go(starter, 'error', 'cancelled')
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SITE_KEYS_SECRET || env.SITE_KEYS_SECRET.length < 32) return json({ error: 'not_configured' }, 503)
  const claims = await exchange(fetch, { code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${url.origin}${url.pathname}` }, now())
  const { n, s, p } = unpack<Ticket>(claims.nonce)
  const target = relayTarget(env as Env, s)
  if (!target || !n || !s || !validRepo(p)) return go(starter, 'error', 'exchange')
  const pass = { n, s, p, e: now() + PASS_MS, email: claims.email ?? '', verified: claims.email_verified === true, hd: claims.hd ?? '' }
  return go(target, 'pass', await sealPass(await siteKey(env.SITE_KEYS_SECRET, p, versionOf(env, p)), pass))
}

export function createBroker ({ fetch = (...args) => globalThis.fetch(...args), now = Date.now }: { fetch?: Fetch, now?: Now } = {}) {
  return {
    async fetch (request: Request, env: BrokerEnv): Promise<Response> {
      const { pathname } = new URL(request.url)
      try {
        if (pathname === '/token') return request.method === 'POST' ? await issue(request, env, fetch, now) : json({ error: 'method_not_allowed' }, 405)
        if (pathname === PASS_PATH && request.method === 'GET') return await signIn(request, env, fetch, now)
        if (pathname === '/api/forms/google/relay' && request.method === 'GET') return relayCallback({ request, env: env as Env })
        const login = await githubLogin(request, env, fetch)
        if (login) return login
      } catch (error) {
        console.error('broker_error', (error as Error)?.name, String((error as Error)?.message).slice(0, 200))
        return json({ error: 'unavailable' }, 502)
      }
      return json({ error: 'not_found' }, 404)
    }
  }
}

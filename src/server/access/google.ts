// Signing in with Google, with its own OAuth client (ACCESS_GOOGLE_*) or, without one, with that of
// «Conectar Gmail». Google only says whose address it is; who may enter is decided by the site's list.
import { AUTH_URL, STATE_TTL_MS, TOKEN_URL, codeChallenge, googleConfigured, returnUris, signState, verifier, verifyState } from '../forms/grants.ts'
import { FormsError, timingSafeEqual } from '../forms/http.ts'
import { requireDatabase } from '../forms/store.ts'
import { findPerson, normalEmail, openSession, randomToken } from './people.ts'
import type { Env, Fetch, Manifest, Now } from '../types.ts'

const NONCE = 'solea_oauth'
const HANDOVER = 'solea_session'
export const cookie = (request: Request, name: string): string => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{1,100})(?:;|$)`).exec(request.headers.get('cookie') || '')?.[1] ?? ''
const setCookie = (name: string, value: string, seconds: number, sameSite: 'Lax' | 'Strict') => `${name}=${value}; Path=/api/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=${sameSite}`

// A Gmail already connected only works with the client that asked for it, so the one for entering
// cannot take its place in FORMS_GOOGLE_*. Whole or not at all: never the id of one with the return of the other.
export const accessGoogle = (env: Env): Env => env.ACCESS_GOOGLE_CLIENT_ID || env.ACCESS_GOOGLE_CLIENT_SECRET
  ? { ...env, FORMS_GOOGLE_CLIENT_ID: env.ACCESS_GOOGLE_CLIENT_ID, FORMS_GOOGLE_CLIENT_SECRET: env.ACCESS_GOOGLE_CLIENT_SECRET, FORMS_GOOGLE_REDIRECT: env.ACCESS_GOOGLE_REDIRECT }
  : env

export async function startGoogle ({ request, env: site, manifest, now }: { request: Request, env: Env, manifest: Manifest, now: Now }): Promise<{ url: string, cookie: string }> {
  const env = accessGoogle(site)
  if (!googleConfigured(env)) throw new FormsError('google_not_configured', 503)
  const nonce = randomToken(16)
  const { own, redirect } = returnUris(request, env, manifest.origins)
  const state = await signState(env, { r: 'access', n: nonce, e: now() + STATE_TTL_MS, u: redirect, k: 'access', ...(redirect === own ? {} : { s: own }) })
  const params = new URLSearchParams({
    client_id: env.FORMS_GOOGLE_CLIENT_ID,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    nonce,
    code_challenge: await codeChallenge(env, nonce),
    code_challenge_method: 'S256'
  })
  return { url: `${AUTH_URL}?${params}`, cookie: setCookie(NONCE, nonce, STATE_TTL_MS / 1000, 'Lax') }
}

interface Claims { aud?: string, iss?: string, exp?: number, nonce?: string, email?: string, email_verified?: boolean, hd?: string }

// The token comes straight from Google over TLS, so its signature adds nothing (OpenID Connect
// Core 3.1.3.7); what it says does have to be checked.
function claimsOf (token: unknown): Claims {
  try {
    const body = String(token).split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body), char => char.charCodeAt(0)))) as Claims
  } catch {
    return {}
  }
}

// Google's answer, on its way back to /admin/login/ with the session in a cookie that lives a
// minute: that page exchanges it, so no token is ever in an address or in the history.
export async function finishGoogle ({ request, env: site, manifest, fetch, now }: { request: Request, env: Env, manifest: Manifest, fetch: Fetch, now: Now }): Promise<Response> {
  const env = accessGoogle(site)
  if (!manifest.access || !googleConfigured(env)) throw new FormsError('not_found', 404)
  const db = requireDatabase(env)
  const back = (result: string, session = '') => {
    const headers = new Headers({ location: `/admin/login/#${result}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
    headers.append('set-cookie', setCookie(NONCE, '', 0, 'Lax'))
    if (session) headers.append('set-cookie', setCookie(HANDOVER, session, 60, 'Strict'))
    return new Response(null, { status: 302, headers })
  }
  const { searchParams } = new URL(request.url)
  let state
  try {
    state = await verifyState(env, searchParams.get('state'), now(), 'access')
  } catch {
    return back('expired')
  }
  // Only the browser that started can finish.
  if (!timingSafeEqual(cookie(request, NONCE), state.n)) return back('expired')
  const code = searchParams.get('code')
  if (searchParams.get('error') || !code) return back('cancelled')
  let claims: Claims = {}
  try {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: env.FORMS_GOOGLE_CLIENT_ID, client_secret: env.FORMS_GOOGLE_CLIENT_SECRET, redirect_uri: state.u, code_verifier: await verifier(env, state.n) }),
      signal: AbortSignal.timeout(10_000)
    })
    if (response.ok) claims = claimsOf((await response.json<{ id_token?: string }>()).id_token)
  } catch {}
  const valid = claims.aud === env.FORMS_GOOGLE_CLIENT_ID && ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss ?? '') &&
    Number(claims.exp) * 1000 > now() && claims.nonce === state.n
  if (!valid) return back('failed')
  const email = normalEmail(claims.email)
  // Google only answers for the addresses it hosts (Gmail and Workspace, `hd`). Of any other it knows
  // that it was verified some day: whoever lost that mailbox still has the account. Those, by code.
  if (!claims.hd && !/@(gmail|googlemail)\.com$/.test(email)) return back('external')
  const person = claims.email_verified === true ? await findPerson(db, email) : null
  return person ? back('google', await openSession(db, person, now())) : back('denied')
}

export const takeHandover = (request: Request): { token: string, cookie: string } => ({ token: cookie(request, HANDOVER), cookie: setCookie(HANDOVER, '', 0, 'Strict') })

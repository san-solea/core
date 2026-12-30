// Signing in with Google, with its own OAuth client (ACCESS_GOOGLE_*) or, without one, with that of
// «Conectar Gmail». Google only says whose address it is; who may enter is decided by the site's list.
import { AUTH_URL, STATE_TTL_MS, TOKEN_URL, codeChallenge, grantKeyConfigured, returnUris, signState, verifier, verifyState } from '../forms/grants.ts'
import { FormsError, timingSafeEqual } from '../forms/http.ts'
import { requireDatabase } from '../forms/store.ts'
import { openPass, pack, passRelay } from './pass.ts'
import { findPerson, normalEmail, openSession, randomToken } from './people.ts'
import type { Env, Fetch, Manifest, Now } from '../types.ts'

const NONCE = 'solea_oauth'
const HANDOVER = 'solea_session'
export const cookie = (request: Request, name: string): string => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{1,100})(?:;|$)`).exec(request.headers.get('cookie') || '')?.[1] ?? ''
const setCookie = (name: string, value: string, seconds: number, sameSite: 'Lax' | 'Strict') => `${name}=${value}; Path=/api/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=${sameSite}`

// A Gmail already connected only works with the client that asked for it, so the one for entering
// cannot take its place in FORMS_GOOGLE_*. Whole or not at all: never the id of one with the return of the other.
// `relay`: Google returns to the agency's Worker, which answers with a pass (pass.ts). Then this site needs its
// key and not the client's secret. With any other shared return address Google is not offered: it is not safe.
export function accessGoogle (env: Env): { env: Env & { FORMS_GOOGLE_CLIENT_ID: string }, relay: string | null } | null {
  const own = Boolean(env.ACCESS_GOOGLE_CLIENT_ID || env.ACCESS_GOOGLE_CLIENT_SECRET)
  const id = own ? env.ACCESS_GOOGLE_CLIENT_ID : env.FORMS_GOOGLE_CLIENT_ID
  const secret = own ? env.ACCESS_GOOGLE_CLIENT_SECRET : env.FORMS_GOOGLE_CLIENT_SECRET
  const shared = own ? env.ACCESS_GOOGLE_REDIRECT : env.FORMS_GOOGLE_REDIRECT
  const relay = own ? passRelay(shared) : null
  if (!id || !grantKeyConfigured(env) || (shared ? !relay || !env.CMS_TOKEN_KEY : !secret)) return null
  return { env: { ...env, FORMS_GOOGLE_CLIENT_ID: id, FORMS_GOOGLE_CLIENT_SECRET: secret, FORMS_GOOGLE_REDIRECT: undefined }, relay }
}

export async function startGoogle ({ request, env: site, manifest, now }: { request: Request, env: Env, manifest: Manifest, now: Now }): Promise<{ url: string, cookie: string }> {
  const google = accessGoogle(site)
  if (!google || (google.relay && !manifest.repo)) throw new FormsError('google_not_configured', 503)
  const { env, relay } = google
  const nonce = randomToken(16)
  const { own } = returnUris(request, env, manifest.origins)
  const redirect = relay ?? own
  const state = await signState(env, { r: 'access', n: nonce, e: now() + STATE_TTL_MS, u: redirect, k: 'access', ...(relay ? { s: own } : {}) })
  const params = new URLSearchParams({
    client_id: env.FORMS_GOOGLE_CLIENT_ID,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    // Google returns it signed: it is what tells the agency's Worker where the pass goes.
    nonce: relay ? pack({ n: nonce, s: own, p: manifest.repo }) : nonce,
    // The agency's Worker exchanges the code with the client's secret and cannot know this site's verifier.
    ...(relay ? {} : { code_challenge: await codeChallenge(env, nonce), code_challenge_method: 'S256' })
  })
  return { url: `${AUTH_URL}?${params}`, cookie: setCookie(NONCE, nonce, STATE_TTL_MS / 1000, 'Lax') }
}

export interface Claims { aud?: string, iss?: string, exp?: number, nonce?: string, email?: string, email_verified?: boolean, hd?: string }

// The token comes straight from Google over TLS, so its signature adds nothing (OpenID Connect
// Core 3.1.3.7); what it says does have to be checked.
export function claimsOf (token: unknown): Claims {
  try {
    const body = String(token).split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body), char => char.charCodeAt(0)))) as Claims
  } catch {
    return {}
  }
}

// What Google says of who has just signed in, or nothing if the code or the answer are not good.
export async function exchange (fetch: Fetch, request: { code: string, client_id: string, client_secret: string, redirect_uri: string, code_verifier?: string }, now: number): Promise<Claims> {
  try {
    const response = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', ...request }), signal: AbortSignal.timeout(10_000) })
    // Never the code nor what Google answers: only what tells a wrong secret from a used code.
    if (!response.ok) console.error('google_exchange_refused', response.status, String((await response.json<{ error?: unknown }>().catch(() => null))?.error ?? '').slice(0, 40))
    const claims = response.ok ? claimsOf((await response.json<{ id_token?: string }>()).id_token) : {}
    return claims.aud === request.client_id && ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss ?? '') && Number(claims.exp) * 1000 > now ? claims : {}
  } catch {
    return {}
  }
}

// Google's answer, on its way back to /admin/login/ with the session in a cookie that lives a
// minute: that page exchanges it, so no token is ever in an address or in the history.
export async function finishGoogle ({ request, env: site, manifest, fetch, now }: { request: Request, env: Env, manifest: Manifest, fetch: Fetch, now: Now }): Promise<Response> {
  const google = accessGoogle(site)
  if (!manifest.access || !google) throw new FormsError('not_found', 404)
  const { env, relay } = google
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
  let claims: Claims = {}
  if (relay) {
    // A code is never taken here: only the pass, made for this site and this browser.
    const pass = await openPass(env.CMS_TOKEN_KEY ?? '', searchParams.get('pass'), { n: state.n, s: state.s ?? '', p: manifest.repo ?? '' }, now())
    if (!pass) return back(searchParams.get('error') && searchParams.get('error') !== 'exchange' ? 'cancelled' : 'failed')
    claims = { email: pass.email, email_verified: pass.verified, hd: pass.hd }
  } else {
    const code = searchParams.get('code')
    if (searchParams.get('error') || !code) return back('cancelled')
    claims = await exchange(fetch, { code, client_id: env.FORMS_GOOGLE_CLIENT_ID, client_secret: env.FORMS_GOOGLE_CLIENT_SECRET ?? '', redirect_uri: state.u, code_verifier: await verifier(env, state.n) }, now())
    if (claims.nonce !== state.n) return back('failed')
  }
  const email = normalEmail(claims.email)
  // Google only answers for the addresses it hosts (Gmail and Workspace, `hd`). Of any other it knows
  // that it was verified some day: whoever lost that mailbox still has the account. Those, by code.
  if (!claims.hd && !/@(gmail|googlemail)\.com$/.test(email)) return back('external')
  const person = claims.email_verified === true ? await findPerson(db, email) : null
  return person ? back('google', await openSession(db, person, now())) : back('denied')
}

export const takeHandover = (request: Request): { token: string, cookie: string } => ({ token: cookie(request, HANDOVER), cookie: setCookie(HANDOVER, '', 0, 'Strict') })

// Google grants connected from the panel (OAuth web flow). The refresh token is
// stored encrypted; the OAuth `state` is signed and carries a PKCE verifier
// derived from it, so the flow needs no server-side session.
import { wakeCopies } from './copies.ts'
import type { Env, Fetch, GoogleCredential, GoogleTokenInfo, Now } from '../types.ts'
import { FormsError, sha256Hex, timingSafeEqual } from './http.ts'

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo'
const SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/drive.file', 'openid', 'https://www.googleapis.com/auth/userinfo.email']
const REQUIRED = [SCOPES[0], SCOPES[1]]
export const STATE_TTL_MS = 10 * 60 * 1000
const REF = /^[A-Za-z0-9_.-]{1,64}$/
const encoder = new TextEncoder()

interface OAuthState {
  r: string
  n: string
  e: number
  u: string
  s?: string
  // What the state is for. An 'access' one is given to anyone who asks to sign in: it must never
  // finish the connection of a Gmail account, which is for whoever is already inside.
  k?: 'access'
}

const b64 = (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

// The reference the panel connects: FORMS_GMAIL_CONNECT while a project is moving to
// the owner's own Gmail (the active FORMS_GMAIL_DEFAULT switches after the connection).
export function connectRef (env: Env) {
  return env.FORMS_GMAIL_CONNECT || env.FORMS_GMAIL_DEFAULT || 'default'
}

export function googleConfigured (env: Env): env is Env & Required<Pick<Env, 'FORMS_GOOGLE_CLIENT_ID' | 'FORMS_GOOGLE_CLIENT_SECRET'>> {
  return Boolean(env.FORMS_GOOGLE_CLIENT_ID && env.FORMS_GOOGLE_CLIENT_SECRET && grantKeyBytes(env))
}

function grantKeyBytes (env: Env) {
  try {
    const bytes = unb64(String(env.FORMS_GRANT_KEY || ''))
    return bytes.length === 32 ? bytes : null
  } catch {
    return null
  }
}

async function keys (env: Env) {
  const raw = grantKeyBytes(env)
  if (!raw) throw new FormsError('forms_unavailable', 503)
  const derive = async (label: string) => crypto.subtle.digest('SHA-256', new Uint8Array([...encoder.encode(label), ...raw]))
  return {
    aes: await crypto.subtle.importKey('raw', await derive('grant:'), 'AES-GCM', false, ['encrypt', 'decrypt']),
    hmac: await crypto.subtle.importKey('raw', await derive('state:'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  }
}

export async function encryptToken (env: Env, token: string, ref: string, account: string) {
  const { aes } = await keys(env)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${ref}|${account.toLowerCase()}`) }, aes, encoder.encode(token))
  return `${b64(iv)}.${b64(data)}`
}

export async function decryptToken (env: Env, stored: string, ref: string, account: string) {
  const { aes } = await keys(env)
  const [iv, data] = String(stored).split('.')
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: encoder.encode(`${ref}|${account.toLowerCase()}`) }, aes, unb64(data))
    return new TextDecoder().decode(plain)
  } catch {
    throw new FormsError('forms_unavailable', 503)
  }
}

// Any other credential stored in D1 (mail accounts: API keys, SMTP passwords).
// `context` binds the ciphertext to its row (id, provider, sender).
export async function encryptSecret (env: Env, secret: string, context: string) {
  const { aes } = await keys(env)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`mail|${context}`) }, aes, encoder.encode(secret))
  return `${b64(iv)}.${b64(data)}`
}

export async function decryptSecret (env: Env, stored: string, context: string) {
  const { aes } = await keys(env)
  const [iv, data] = String(stored).split('.')
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: encoder.encode(`mail|${context}`) }, aes, unb64(data))
    return new TextDecoder().decode(plain)
  } catch {
    return null
  }
}

export function grantKeyConfigured (env: Env) {
  return Boolean(grantKeyBytes(env))
}

// Credential for a reference connected from the panel, or null.
export async function loadGrant (env: Env, ref: string): Promise<GoogleCredential | null> {
  if (!env.FORMS_DB || !REF.test(ref) || !googleConfigured(env)) return null
  const row = await env.FORMS_DB.prepare('SELECT account, token_enc FROM forms_grants WHERE ref = ?').bind(ref).first<{ account: string, token_enc: string }>()
  if (!row) return null
  return { account: row.account, client_id: env.FORMS_GOOGLE_CLIENT_ID, client_secret: env.FORMS_GOOGLE_CLIENT_SECRET, refresh_token: await decryptToken(env, row.token_enc, ref, row.account) }
}

export async function listGrants (env: Env) {
  if (!env.FORMS_DB) return []
  const rows = (await env.FORMS_DB.prepare('SELECT ref, account, scopes, created_at, display_name FROM forms_grants ORDER BY ref').all<{ ref: string, account: string, scopes: string, created_at: number, display_name: string | null }>()).results
  return rows.map(row => ({ ref: row.ref, account: row.account, scopes: row.scopes.split(' '), created_at: row.created_at, displayName: row.display_name || '' }))
}

export async function signState (env: Env, payload: OAuthState) {
  const { hmac } = await keys(env)
  const body = b64(encoder.encode(JSON.stringify(payload)))
  return `${body}.${b64(await crypto.subtle.sign('HMAC', hmac, encoder.encode(body)))}`
}

export async function verifyState (env: Env, state: string | null, now: number, kind?: 'access'): Promise<OAuthState> {
  const [body, signature] = String(state || '').split('.')
  if (!body || !signature) throw new FormsError('invalid_state', 400)
  const { hmac } = await keys(env)
  let valid = false
  try {
    valid = await crypto.subtle.verify('HMAC', hmac, unb64(signature), encoder.encode(body))
  } catch {}
  if (!valid) throw new FormsError('invalid_state', 400)
  const payload: OAuthState = JSON.parse(new TextDecoder().decode(unb64(body)))
  if (!REF.test(payload.r) || typeof payload.n !== 'string' || typeof payload.u !== 'string' || !(payload.e > now) || payload.k !== kind) throw new FormsError('invalid_state', 400)
  return payload
}

export async function verifier (env: Env, nonce: string) {
  const { hmac } = await keys(env)
  return b64(await crypto.subtle.sign('HMAC', hmac, encoder.encode(`pkce:${nonce}`)))
}

export async function codeChallenge (env: Env, nonce: string) {
  return b64(await crypto.subtle.digest('SHA-256', encoder.encode(await verifier(env, nonce))))
}

// The public origin the browser used: behind a mirror (Netlify proxy) the Worker sees
// its workers.dev URL, so the browser's own Origin counts when the manifest lists it.
function redirectUri (request: Request, origins: string[] = []) {
  const origin = request.headers.get('origin')
  const base = origin && origins.includes(origin) ? origin : new URL(request.url).origin
  return `${base}/api/forms/admin/google/callback`
}

// FORMS_GOOGLE_REDIRECT: one fixed return URI registered once in the OAuth client
// (the agency's Worker serving /api/forms/google/relay), so a new domain needs no
// change in Google Cloud. Google returns there; the relay forwards code and
// state to this site's callback, which verifies everything as usual.
function relayUri (env: Env) {
  try {
    const url = new URL(String(env.FORMS_GOOGLE_REDIRECT || ''))
    return url.protocol === 'https:' && url.pathname === '/api/forms/google/relay' && !url.search ? url.href : null
  } catch {
    return null
  }
}

// Own return address and the one given to Google (the shared relay, if there is one).
export function returnUris (request: Request, env: Env, origins?: string[]) {
  const own = redirectUri(request, origins)
  return { own, redirect: relayUri(env) || own }
}

// What a returning state says it is for, before checking it: it only chooses who checks it.
export function stateKind (request: Request): string | undefined {
  try {
    return (JSON.parse(new TextDecoder().decode(unb64(String(new URL(request.url).searchParams.get('state') || '').split('.')[0]))) as OAuthState).k
  } catch {
    return undefined
  }
}

const RELAY_TARGET = '/api/forms/admin/google/callback'

// Exact names or «*.account.workers.dev», separated by commas.
export function hostAllowed (list: string | undefined, host: string): boolean {
  return String(list || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
    .some(rule => rule.startsWith('*.') ? host.endsWith(rule.slice(1)) && host.length > rule.length - 1 : host === rule)
}

// The return address of a site of the list, or null.
export function relayTarget (env: Env, address: unknown): URL | null {
  try {
    const target = new URL(String(address))
    return target.protocol === 'https:' && target.pathname === RELAY_TARGET && !target.search && !target.username && !target.port && hostAllowed(env.FORMS_OAUTH_RELAY_HOSTS, target.hostname) ? target : null
  } catch {
    return null
  }
}

// GET /api/forms/google/relay: active only where FORMS_OAUTH_RELAY_HOSTS lists
// the sites it may forward to. Holds no secret and stores nothing: the state's
// target is read (not trusted); the site still checks the signature, the
// browser cookie and PKCE. Only for «Conectar Gmail», which starts inside the
// panel: anyone who opens a changed address sends the code to another site of
// the list. Signing in has its own return address (access/pass.ts).
export function relayCallback ({ request, env }: { request: Request, env: Env }) {
  const url = new URL(request.url)
  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }
  if (!env.FORMS_OAUTH_RELAY_HOSTS) return new Response('Not found', { status: 404, headers })
  let address
  try {
    address = (JSON.parse(new TextDecoder().decode(unb64(String(url.searchParams.get('state') || '').split('.')[0]))) as { s?: string }).s
  } catch {}
  if (!address) return page('Enlace no válido', 'Vuelve al panel de tu web y pulsa «Conectar Gmail» otra vez.', 400)
  const target = relayTarget(env, address)
  if (!target) return page('Enlace no válido', 'Esta web no está autorizada para conectar Gmail por este enlace.', 400)
  for (const key of ['code', 'state', 'error', 'scope']) {
    const value = url.searchParams.get(key)
    if (value !== null) target.searchParams.set(key, value)
  }
  return new Response(null, { status: 302, headers: { ...headers, location: target.href } })
}

// POST google/connect: returns the Google consent URL for one reference.
export async function startConnect ({ request, env, now, origins }: { request: Request, env: Env, now: Now, origins?: string[] }) {
  if (!googleConfigured(env)) throw new FormsError('google_not_configured', 503)
  const body = await request.json<{ ref?: string }>().catch((): { ref?: string } => ({}))
  const ref = body?.ref || connectRef(env)
  if (!REF.test(ref)) throw new FormsError('invalid_ref', 400)
  // A reference served by the secret would never use the panel's grant.
  try {
    if (Object.hasOwn(JSON.parse(env.FORMS_GMAIL_CREDENTIALS || '{}'), ref)) throw new FormsError('ref_in_secret', 409)
  } catch (error) {
    if (error instanceof FormsError) throw error
  }
  const nonce = b64(crypto.getRandomValues(new Uint8Array(16)))
  const { own, redirect } = returnUris(request, env, origins)
  const state = await signState(env, { r: ref, n: nonce, e: now() + STATE_TTL_MS, u: redirect, ...(redirect !== own ? { s: own } : {}) })
  const challenge = await codeChallenge(env, nonce)
  const params = new URLSearchParams({
    client_id: env.FORMS_GOOGLE_CLIENT_ID,
    redirect_uri: redirect,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  })
  // The panel stores `nonce` as a short-lived cookie: only the browser that started the flow can finish it.
  return { url: `${AUTH_URL}?${params}`, ref, nonce }
}

const page = (title: string, message: string, status = 200) => new Response(
  `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${message}</p><p><a href="/admin/">Volver al panel</a></p></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' } }
)

const escapeHtml = (text: unknown) => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[char])

// GET google/callback: the signed state is the only credential (issued to a
// person with panel access). Never echoes Google's error text or any token.
export async function finishConnect ({ request, env, fetch, now }: { request: Request, env: Env, fetch: Fetch, now: Now }) {
  if (!googleConfigured(env) || !env.FORMS_DB) throw new FormsError('google_not_configured', 503)
  const url = new URL(request.url)
  let payload
  try {
    payload = await verifyState(env, url.searchParams.get('state'), now())
  } catch {
    return page('Enlace caducado', 'Vuelve al panel y pulsa «Conectar Gmail» otra vez.', 400)
  }
  // Bound to the browser that started the flow, and usable once.
  const cookie = /(?:^|;\s*)forms_oauth=([A-Za-z0-9_-]{1,64})/.exec(request.headers.get('cookie') || '')?.[1] || ''
  if (!timingSafeEqual(cookie, payload.n)) return page('Enlace no válido', 'Abre el enlace desde el mismo navegador y panel donde pulsaste «Conectar Gmail», o vuelve a pulsarlo.', 400)
  const first = await env.FORMS_DB.prepare('INSERT INTO forms_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').bind(`oauth:${payload.n}`, String(now())).run()
  if (first.meta?.changes !== 1) return page('Enlace caducado', 'Este enlace ya se ha usado. Vuelve al panel y pulsa «Conectar Gmail» otra vez.', 400)
  const code = url.searchParams.get('code')
  if (url.searchParams.get('error') || !code) return page('No se ha conectado', 'Google no ha dado el permiso. Puedes volver a intentarlo desde el panel.', 400)
  let tokens
  try {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: env.FORMS_GOOGLE_CLIENT_ID, client_secret: env.FORMS_GOOGLE_CLIENT_SECRET, redirect_uri: payload.u, code_verifier: await verifier(env, payload.n) }),
      signal: AbortSignal.timeout(10000)
    })
    tokens = response.ok ? await response.json<{ access_token?: string, refresh_token?: string }>() : null
  } catch {}
  if (!tokens?.access_token || !tokens.refresh_token) return page('No se ha conectado', 'Google no ha devuelto el permiso permanente. Vuelve a intentarlo desde el panel.', 502)
  let info
  try {
    const check = await fetch(`${TOKENINFO_URL}?access_token=${encodeURIComponent(tokens.access_token)}`, { signal: AbortSignal.timeout(10000) })
    info = check.ok ? await check.json<GoogleTokenInfo>() : null
  } catch {}
  const granted = String(info?.scope || '').split(' ')
  if (!info?.email) return page('No se ha conectado', 'No se ha podido comprobar la cuenta de Google.', 502)
  const missing = REQUIRED.filter(scope => !granted.includes(scope))
  if (missing.length) return page('Faltan permisos', 'Hay que marcar todas las casillas de permisos en la pantalla de Google (enviar correo y crear archivos). Vuelve a intentarlo desde el panel.', 400)
  const account = String(info.email).toLowerCase()
  const encrypted = await encryptToken(env, tokens.refresh_token, payload.r, account)
  await env.FORMS_DB.batch([
    env.FORMS_DB.prepare('INSERT INTO forms_grants (ref, account, scopes, token_enc, client_fp, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(ref) DO UPDATE SET account = excluded.account, scopes = excluded.scopes, token_enc = excluded.token_enc, client_fp = excluded.client_fp, created_at = excluded.created_at')
      .bind(payload.r, account, granted.join(' '), encrypted, (await sha256Hex(env.FORMS_GOOGLE_CLIENT_ID)).slice(0, 16), now()),
    env.FORMS_DB.prepare("DELETE FROM forms_meta WHERE key = 'gmail_fallback'")
  ])
  // Files left behind while Google refused go to Drive on the next pass.
  await wakeCopies(env.FORMS_DB, payload.r, now()).catch(() => {})
  // The first account a project connects becomes its default (mail/accounts.js
  // adoptDefault), unless FORMS_GMAIL_DEFAULT or a default route already decide.
  if (!env.FORMS_GMAIL_DEFAULT) {
    await env.FORMS_DB.prepare("INSERT INTO mail_routes (kind, account, updated_at) VALUES ('default', ?, ?) ON CONFLICT (kind) DO NOTHING").bind(payload.r, now()).run().catch(() => {})
  }
  return page('Conectado', `Cuenta conectada: <strong>${escapeHtml(account)}</strong>.`)
}

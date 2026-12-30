// Signing in to the CMS with GitHub, for every site of the agency (it runs in `workers/access/`).
// The person authorises the agency's GitHub App, so the token they get only reaches the
// repositories where the App is installed, with the App's permissions and never more than the
// person's own. The messages are those of Sveltia's authenticator (Netlify's protocol):
//   GET  /auth?provider=github&site_id=host   → GitHub
//   GET  /callback                            the token, for the window of that site and no other
//   POST /auth                                renews a token of 8 hours (the CMS asks for it)
import { hostAllowed } from '../forms/grants.ts'
import type { Fetch } from '../types.ts'

const GITHUB = 'https://github.com/login/oauth'
const TIMEOUT_MS = 10_000
const COOKIE = '__Host-github-login'
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/
const REFRESH = /^ghr_[A-Za-z0-9_]{20,300}$/

export interface GitHubLoginEnv {
  GITHUB_APP_CLIENT_ID?: string
  GITHUB_APP_CLIENT_SECRET?: string
  // The same list as the return of Google: the sites this Worker serves.
  FORMS_OAUTH_RELAY_HOSTS?: string
}

// Codes that Sveltia translates; the text is for whatever does not know them.
const ERRORS = {
  UNSUPPORTED_BACKEND: 'Este acceso solo funciona con GitHub.',
  UNSUPPORTED_DOMAIN: 'Esta web no está dada de alta para entrar con GitHub.',
  MISCONFIGURED_CLIENT: 'Falta configurar la entrada con GitHub.',
  AUTH_CODE_REQUEST_FAILED: 'GitHub no ha dado permiso. Vuelve a intentarlo.',
  CSRF_DETECTED: 'La entrada ha caducado o no empezó en esta ventana. Vuelve a intentarlo.',
  TOKEN_REQUEST_FAILED: 'GitHub no responde. Vuelve a intentarlo en un momento.',
  MALFORMED_RESPONSE: 'GitHub ha respondido algo inesperado. Vuelve a intentarlo.'
}

const configured = (env: GitHubLoginEnv) => Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET)
const listed = (env: GitHubLoginEnv, host: string) => HOST.test(host) && hostAllowed(env.FORMS_OAUTH_RELAY_HOSTS, host)

// The window that opened this one greets back and gets the answer. A token only goes to `site`: the
// browser compares the origin, which the page that opened the window cannot make up.
function answer (result: { token: string, refreshToken?: string } | { error: string, errorCode: string }, { site = '', provider = 'github' } = {}): Response {
  const failed = 'error' in result
  const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c')
  const nonce = crypto.randomUUID()
  const message = `authorization:${provider}:${failed ? 'error' : 'success'}:${JSON.stringify({ provider, ...result })}`
  return new Response(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="robots" content="noindex"><title>Entrar con GitHub</title>
<p>${failed ? result.error : 'Listo. Esta ventana se cierra sola.'}</p>
<script nonce="${nonce}">(() => {
  const only = ${literal(failed ? '' : `https://${site}`)}
  const greeting = ${literal(`authorizing:${provider}`)}
  addEventListener('message', event => {
    if (event.source !== opener || event.data !== greeting || (only && event.origin !== only)) return
    opener.postMessage(${literal(message)}, event.origin)
  })
  opener?.postMessage(greeting, '*')
})()</script></html>`, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
    }
  })
}

const failure = (code: keyof typeof ERRORS, provider?: string) => answer({ error: ERRORS[code], errorCode: code }, { provider })

function begin (url: URL, env: GitHubLoginEnv): Response {
  const provider = url.searchParams.get('provider') ?? ''
  // Named back so that the CMS shows the error instead of waiting.
  if (provider !== 'github') return failure('UNSUPPORTED_BACKEND', /^[a-z-]{1,20}$/.test(provider) ? provider : 'unknown')
  const site = (url.searchParams.get('site_id') ?? '').toLowerCase()
  if (!listed(env, site)) return failure('UNSUPPORTED_DOMAIN')
  if (!configured(env)) return failure('MISCONFIGURED_CLIENT')
  const state = crypto.randomUUID()
  // No `scope`: an App ignores it, what it may do is in its own settings.
  const params = new URLSearchParams({ client_id: env.GITHUB_APP_CLIENT_ID!, redirect_uri: `${url.origin}/callback`, state })
  return new Response(null, {
    status: 302,
    headers: {
      location: `${GITHUB}/authorize?${params}`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'set-cookie': `${COOKIE}=${state}.${site}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`
    }
  })
}

const exchange = (env: GitHubLoginEnv, fetch: Fetch, params: Record<string, string>) => fetch(`${GITHUB}/access_token`, {
  method: 'POST',
  headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'solea-access' },
  body: JSON.stringify({ ...params, client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET }),
  redirect: 'manual',
  signal: AbortSignal.timeout(TIMEOUT_MS)
})

async function finish (request: Request, url: URL, env: GitHubLoginEnv, fetch: Fetch): Promise<Response> {
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  if (!code || !state) return failure('AUTH_CODE_REQUEST_FAILED')
  const [, given, site = ''] = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f-]{36})\\.([a-z0-9.-]+)`).exec(request.headers.get('cookie') ?? '') ?? []
  if (!given || given !== state) return failure('CSRF_DETECTED')
  // Again: it may have left the list since the window was opened.
  if (!listed(env, site)) return failure('UNSUPPORTED_DOMAIN')
  if (!configured(env)) return failure('MISCONFIGURED_CLIENT')
  let data: { access_token?: unknown, refresh_token?: unknown, error?: unknown }
  try {
    const response = await exchange(env, fetch, { code, redirect_uri: `${url.origin}/callback` })
    if (!response.ok) throw new Error(String(response.status))
    data = await response.json()
  } catch (error) {
    console.error('github_login_error', String((error as Error)?.message).slice(0, 100))
    return failure('TOKEN_REQUEST_FAILED')
  }
  if (typeof data?.access_token !== 'string' || !data.access_token) {
    console.error('github_login_error', String(data?.error).slice(0, 100))
    return failure(data?.error ? 'AUTH_CODE_REQUEST_FAILED' : 'MALFORMED_RESPONSE')
  }
  console.log('github_login', site)
  return answer({ token: data.access_token, ...(typeof data.refresh_token === 'string' && data.refresh_token ? { refreshToken: data.refresh_token } : {}) }, { site })
}

// The refresh token is what authorises; the origin only keeps other sites' pages out.
async function renew (request: Request, env: GitHubLoginEnv, fetch: Fetch): Promise<Response> {
  const origin = request.headers.get('origin') ?? ''
  const [, site = ''] = /^https:\/\/([a-z0-9.-]+)$/.exec(origin) ?? []
  const headers: Record<string, string> = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Origin' }
  if (!listed(env, site)) return Response.json({ error: 'unsupported_domain' }, { status: 403, headers })
  Object.assign(headers, { 'access-control-allow-origin': origin })
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'accept, content-type', 'access-control-max-age': '86400' } })
  }
  const body = Number(request.headers.get('content-length') ?? 0) > 2000 ? null : await request.json<{ grant_type?: unknown, refresh_token?: unknown }>().catch(() => null)
  if (body?.grant_type !== 'refresh_token' || typeof body.refresh_token !== 'string' || !REFRESH.test(body.refresh_token)) return Response.json({ error: 'invalid_request' }, { status: 400, headers })
  if (!configured(env)) return Response.json({ error: 'misconfigured_client' }, { status: 503, headers })
  try {
    const response = await exchange(env, fetch, { grant_type: 'refresh_token', refresh_token: body.refresh_token })
    // GitHub says that it is no longer good with a 200 and `error`; the CMS understands it.
    if (!response.ok) throw new Error(String(response.status))
    return Response.json(await response.json(), { headers })
  } catch (error) {
    console.error('github_renew_error', String((error as Error)?.message).slice(0, 100))
    return Response.json({ error: 'token_request_failed' }, { status: 502, headers })
  }
}

// null: the request is not for this.
export async function githubLogin (request: Request, env: GitHubLoginEnv, fetch: Fetch): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.pathname === '/auth') {
    if (request.method === 'GET') return begin(url, env)
    if (request.method === 'POST' || request.method === 'OPTIONS') return renew(request, env, fetch)
  }
  if (url.pathname === '/callback' && request.method === 'GET') return finish(request, url, env, fetch)
  return null
}

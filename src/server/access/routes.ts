// /api/access/*: how someone without a GitHub account gets a session of /admin/. What it answers
// never tells whether an address is on the list.
import { googleConfigured } from '../forms/grants.ts'
import { FormsError, isSameOrigin, jsonResponse, sha256Hex, timingSafeEqual } from '../forms/http.ts'
import { validAddress } from '../forms/mime.ts'
import { escapeHtml } from '../forms/render.ts'
import { hitRate, requireDatabase } from '../forms/store.ts'
import { clientIp } from '../edge/proxy.ts'
import { accessGoogle, startGoogle, takeHandover } from './google.ts'
import { closeSession, findPerson, normalEmail, openSession, randomToken, sessionPerson } from './people.ts'
import type { Person } from './people.ts'
import type { Mailer } from '../mail/index.ts'
import type { Env, Manifest, Now, WaitContext } from '../types.ts'

interface AccessRequest { request: Request, env: Env, ctx?: WaitContext | null, path: string, manifest: Manifest, mailer: Mailer, now: Now }

const CODE_MS = 10 * 60 * 1000
const ATTEMPTS = 5
const HOUR_MS = 3600 * 1000
// Every hour: codes per address from one connection, per address from anywhere and per connection;
// and attempts per connection. The first is lower so that someone else asking for codes does not
// leave the person without theirs. With 8 digits and 5 attempts per code, guessing is out of reach.
export const ACCESS_RATE = Object.freeze({ perEmail: 5, perEmailAnywhere: 20, perIp: 20, tries: 40 })

const ID = /^[A-Za-z0-9_-]{22}$/
const codeHash = (id: string, code: string) => sha256Hex(`access\n${id}\n${code}`)

function newCode (): string {
  // Without the small bias of a remainder.
  const top = 4_200_000_000
  for (;;) {
    const [value] = crypto.getRandomValues(new Uint32Array(1))
    if (value! < top) return String(value! % 100_000_000).padStart(8, '0')
  }
}

function codeMessage (site: string, code: string, lang: unknown) {
  const shown = `${code.slice(0, 4)} ${code.slice(4)}`
  const [subject, intro, end] = lang === 'en'
    ? [`${shown} is your code for ${site}`, `Your code to sign in to the panel of ${site}:`, 'It works for 10 minutes, only in the window where you asked for it. If it was not you, ignore this message: nobody can sign in without the code.']
    : [`${shown} es tu código para ${site}`, `Tu código para entrar en el panel de ${site}:`, 'Sirve durante 10 minutos y solo en la ventana donde lo has pedido. Si no has sido tú, ignora este correo: sin el código nadie puede entrar.']
  return { subject, text: `${intro}\n\n${shown}\n\n${end}\n`, html: `<p>${escapeHtml(intro)}</p><p style="font-size:28px;font-weight:bold;letter-spacing:2px">${shown}</p><p>${escapeHtml(end)}</p>` }
}

const session = (person: Person, token: string, headers: Record<string, string> = {}) => jsonResponse({ token, email: person.email, name: person.name, role: person.role }, 200, headers)

async function sendCode ({ env, manifest, mailer, now }: AccessRequest, email: string, id: string, lang: unknown): Promise<void> {
  const db = requireDatabase(env)
  const person = await findPerson(db, email)
  if (!person) return
  const authority = await mailer.resolve(env, 'access.code')
  if (!authority) return
  const code = newCode()
  await db.batch([
    db.prepare('DELETE FROM admin_codes WHERE expires_at <= ?').bind(now()),
    db.prepare('INSERT INTO admin_codes (id, email, hash, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256Hex(id), person.email, await codeHash(id, code), now() + CODE_MS)
  ])
  const site = env.FORMS_SITE || manifest.site
  await mailer.send({ env, authority, signal: AbortSignal.timeout(20_000), message: { ...codeMessage(site, code, lang), fromName: env.FORMS_SENDER_NAME || site, to: [person.email], messageId: `access.${crypto.randomUUID()}` } })
}

export async function accessRoute (input: AccessRequest): Promise<Response> {
  const { request, env, ctx, path, manifest, mailer, now } = input
  if (!manifest.access) throw new FormsError('not_found', 404)
  const db = requireDatabase(env)
  if (request.method === 'GET' && path === 'options') {
    return jsonResponse({ google: googleConfigured(accessGoogle(env)), code: Boolean(await mailer.resolve(env, 'access.code').catch(() => null)) })
  }
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' })
  if (!isSameOrigin(request, manifest.origins)) throw new FormsError('origin_forbidden', 403)

  if (path === 'google') {
    const { url, cookie } = await startGoogle({ request, env, manifest, now })
    return jsonResponse({ url }, 200, { 'set-cookie': cookie })
  }
  if (path === 'session') {
    const { token, cookie } = takeHandover(request)
    return session(await sessionPerson(db, token, now()), token, { 'set-cookie': cookie })
  }

  if (Number(request.headers.get('content-length') ?? 0) > 4096) throw new FormsError('payload_too_large', 413)
  const body = await request.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({})) ?? {}
  if (path === 'logout') {
    await closeSession(db, String(body.token ?? ''))
    return jsonResponse({ ok: true })
  }
  const ip = await clientIp(request, env, now())
  const connection = ip ? (await sha256Hex(`${manifest.site}\n${ip}`)).slice(0, 32) : 'unknown'

  if (path === 'code') {
    const email = normalEmail(body.email)
    if (!validAddress(email)) throw new FormsError('invalid_email', 400)
    if (!await mailer.resolve(env, 'access.code').catch(() => null)) throw new FormsError('mail_unconfigured', 503)
    // Counted for any address, on the list or not: the limit does not give it away either.
    const address = (await sha256Hex(`${manifest.site}\n${email}`)).slice(0, 32)
    if (await hitRate(db, `a:ip:${connection}`, now(), HOUR_MS) > ACCESS_RATE.perIp ||
      await hitRate(db, `a:to:${address}:${connection}`, now(), HOUR_MS) > ACCESS_RATE.perEmail ||
      await hitRate(db, `a:to:${address}`, now(), HOUR_MS) > ACCESS_RATE.perEmailAnywhere) throw new FormsError('rate_limited', 429)
    const id = randomToken(16)
    // After answering, so that the time it takes says nothing.
    const work = sendCode(input, email, id, body.lang).catch(error => { console.error('access_code_error', error?.name, String(error?.message).slice(0, 200)) })
    if (ctx?.waitUntil) ctx.waitUntil(work)
    else await work
    return jsonResponse({ id })
  }
  if (path === 'verify') {
    const id = String(body.id ?? '')
    const code = String(body.code ?? '').replace(/\D/g, '')
    if (!ID.test(id) || code.length !== 8) throw new FormsError('code_invalid', 400)
    if (await hitRate(db, `a:try:${connection}`, now(), HOUR_MS) > ACCESS_RATE.tries) throw new FormsError('rate_limited', 429)
    const key = await sha256Hex(id)
    // The attempt is counted before looking at the code: several at once do not get extra ones.
    const row = await db.prepare('UPDATE admin_codes SET attempts = attempts + 1 WHERE id = ? AND expires_at > ? AND attempts < ? RETURNING email, hash').bind(key, now(), ATTEMPTS).first<{ email: string, hash: string }>()
    if (!row || !timingSafeEqual(row.hash, await codeHash(id, code))) throw new FormsError('code_invalid', 400)
    const used = await db.prepare('DELETE FROM admin_codes WHERE id = ?').bind(key).run()
    const person = await findPerson(db, row.email)
    if (!used.meta.changes || !person) throw new FormsError('code_invalid', 400)
    return session(person, await openSession(db, person, now()))
  }
  throw new FormsError('not_found', 404)
}

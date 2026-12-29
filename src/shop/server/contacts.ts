import { validAddress } from '../../server/forms/mime.ts'
import { timingSafeEqual } from '../../server/forms/http.ts'
import type { Catalog, OrderSnapshot, ShopEnv } from '../types.ts'
import { ShopError, jsonResponse, methodNotAllowed, readJsonBody, requireDatabase } from './http.ts'
import { Hold, Skip } from './outcomes.ts'

// Buyers who accepted to receive promotions. The consent lives here; Brevo, if the shop uses it, is a copy. Whoever
// unsubscribes, there or here, is out in both.

export const SYNC = 'audience.sync'
export const UNSUBSCRIBE = 'audience.unsubscribe'
export const isAudience = (type: string) => type === SYNC || type === UNSUBSCRIBE

const BUYER_EMAIL = '(SELECT lower(trim(buyer_email)) FROM order_delivery_details WHERE order_id = orders.id)'
const queued = `INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
  SELECT ?1, id, ?2, '{}', 'pending', 0, ?3, ?3, ?3 FROM orders`

// With the payment, once its address is known. A consent never undoes a later unsubscription.
export function contactStatements (db: D1Database, orderId: string, { audience, createdAt }: OrderSnapshot, now: number, guard: string, guardArgs: unknown[]): D1PreparedStatement[] {
  return [
    db.prepare(`
      INSERT INTO contacts (email, name, locale, source, consent_promotions, consent_at, consent_version, consent_ref, created_at, updated_at)
      SELECT ${BUYER_EMAIL}, (SELECT buyer_name FROM order_delivery_details WHERE order_id = orders.id), snapshot_json ->> '$.locale', 'order', 1, ?1, ?2, id, ?3, ?3
      FROM orders WHERE id = ?4 AND payment_status = 'paid' AND ${BUYER_EMAIL} LIKE '%@%'${guard.replace('?', '?5')}
      ON CONFLICT(email) DO UPDATE SET
        name = COALESCE(excluded.name, contacts.name), locale = COALESCE(excluded.locale, contacts.locale), consent_promotions = 1, consent_at = excluded.consent_at,
        consent_version = excluded.consent_version, consent_ref = excluded.consent_ref, unsubscribed_at = NULL, updated_at = excluded.updated_at
      WHERE excluded.consent_at > COALESCE(contacts.unsubscribed_at, 0) AND excluded.consent_at >= COALESCE(contacts.consent_at, 0)
    `).bind(createdAt, audience!.version, now, orderId, ...guardArgs),
    db.prepare(`${queued} WHERE id = ?4 AND EXISTS (SELECT 1 FROM contacts WHERE contacts.email = ${BUYER_EMAIL} AND contacts.consent_ref = orders.id)${guard.replace('?', '?5')}`)
      .bind(`${orderId}:${SYNC}`, SYNC, now, orderId, ...guardArgs)
  ]
}

interface ContactRow { email: string, name: string | null, locale: string | null, consent_promotions: number, consent_at: number | null, consent_version: string | null, consent_ref: string | null, unsubscribed_at: number | null, created_at: number }

async function brevo (env: ShopEnv, path: string, body: unknown): Promise<void> {
  let response: Response
  try {
    response = await fetch(`https://api.brevo.com/v3${path}`, {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY!, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    })
  } catch {
    throw new Error('brevo_unavailable')
  }
  if (response.ok) return void await response.body?.cancel()
  const { message } = await response.json<{ message?: string }>().catch(() => ({ message: '' }))
  // It was already so.
  if (response.status === 400 && /already|not exist|not in/i.test(message ?? '')) return
  if (response.status === 401 || response.status === 403) throw new Hold('brevo_key_rejected')
  if (response.status === 400 || response.status === 404) throw new Hold('brevo_rejected')
  throw new Error(response.status === 429 ? 'brevo_busy' : 'brevo_unavailable')
}

// What the queue does with these events. The contact is looked for by its order: the queue keeps no address.
export async function syncContact (env: ShopEnv, db: D1Database, catalog: Catalog, type: string, orderId: string): Promise<void> {
  const listId = catalog.contacts?.brevoListId
  if (!listId) throw new Skip('disabled')
  const [contacts, orders] = await db.batch<any>([
    db.prepare('SELECT * FROM contacts WHERE consent_ref = ?').bind(orderId),
    db.prepare("SELECT snapshot_json ->> '$.test' AS test FROM orders WHERE id = ?").bind(orderId)
  ])
  const contact: ContactRow | undefined = contacts.results[0]
  // Nobody of a test shop reaches the real list. Leaving it is always obeyed.
  if (env.COMMERCE_ENV !== 'live' || (orders.results[0]?.test && type !== UNSUBSCRIBE)) throw new Skip('test')
  // Accepted again in another order, or left meanwhile: that event says it.
  if (!contact || Boolean(contact.unsubscribed_at) !== (type === UNSUBSCRIBE)) throw new Skip('outdated')
  if (!env.BREVO_API_KEY) throw new Hold('brevo_key_missing')
  // Brevo may answer two calls in another order than they were made. So after each one the contact is looked at again,
  // and the last word is always what is stored here.
  let wanted = contact
  for (let round = 0; round < SYNC_ROUNDS; round++) {
    const out = Boolean(wanted.unsubscribed_at)
    await (out ? brevo(env, `/contacts/lists/${listId}/contacts/remove`, { emails: [wanted.email] }) : brevo(env, '/contacts', contactBody(wanted, listId)))
    const stored: ContactRow | null = await db.prepare('SELECT * FROM contacts WHERE email = ?').bind(contact.email).first<ContactRow>()
    if (!stored || Boolean(stored.unsubscribed_at) === out) return
    wanted = stored
  }
  throw new Error('contact_changing')
}

const SYNC_ROUNDS = 3
const contactBody = (contact: ContactRow, listId: number) => ({
  email: contact.email,
  updateEnabled: true,
  listIds: [listId],
  attributes: { NOMBRE: contact.name ?? '', IDIOMA: contact.locale ?? '', ORIGEN: 'order', FECHA_CONSENTIMIENTO: new Date(contact.consent_at! * 1000).toISOString(), VERSION_CONSENTIMIENTO: contact.consent_version ?? '' }
})

// `at`: when they left. Whoever accepted again after that stays.
const leave = (db: D1Database, email: string, now: number, at = now) => db.prepare('UPDATE contacts SET unsubscribed_at = ?1, updated_at = ?2 WHERE email = ?3 AND COALESCE(unsubscribed_at, 0) < ?1 AND COALESCE(consent_at, 0) <= ?1').bind(at, now, email)

// POST /api/commerce/audience/brevo: Brevo tells who unsubscribed in one of its mails. It cannot sign, so the secret
// goes in the address (`?s=`) or as a Bearer. It repeats its events and may be late: `ts_event` is when it happened. From
// whichever list they left, they do not want these mails either.
export async function handleBrevo (request: Request, env: ShopEnv, catalog: Catalog): Promise<Response> {
  if (!catalog.contacts?.brevoListId || !env.BREVO_WEBHOOK_SECRET || env.BREVO_WEBHOOK_SECRET.length < 20) throw new ShopError('not_found', 404)
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  const secret = new URL(request.url).searchParams.get('s') ?? request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  if (!timingSafeEqual(secret, env.BREVO_WEBHOOK_SECRET)) throw new ShopError('forbidden', 403)
  const { value } = await readJsonBody(request, 64 * 1024)
  const email = typeof value?.email === 'string' ? value.email.trim().toLowerCase() : ''
  if (!['unsubscribe', 'unsubscribed', 'spam', 'complaint'].includes(String(value?.event).toLowerCase()) || !validAddress(email)) return jsonResponse({ ignored: true })
  const now = Math.floor(Date.now() / 1000)
  const at = Number.isSafeInteger(value.ts_event) && value.ts_event > 0 ? Math.min(value.ts_event, now) : now
  const db = requireDatabase(env)
  await db.batch([
    leave(db, email, now, at),
    // Not here yet: perhaps they ticked the box, left, and are about to pay. It is not listed as a contact.
    db.prepare("INSERT OR IGNORE INTO contacts (email, source, consent_promotions, unsubscribed_at, created_at, updated_at) VALUES (?1, 'order', 0, ?2, ?3, ?3)").bind(email, at, now)
  ])
  return jsonResponse({ ok: true })
}

const PAGE = 200

export async function listContacts (db: D1Database, catalog: Catalog, url: URL) {
  if (!catalog.contacts) throw new ShopError('contacts_disabled', 404)
  const { results } = await db.prepare(`SELECT * FROM contacts WHERE consent_promotions = 1 AND email > ? ORDER BY email LIMIT ${PAGE + 1}`).bind(url.searchParams.get('cursor') ?? '').all<ContactRow>()
  return {
    contacts: results.slice(0, PAGE).map(({ email, name, locale, consent_at, consent_version, consent_ref, unsubscribed_at }) => ({ email, name, locale, consent_at, consent_version, order_id: consent_ref, unsubscribed_at })),
    cursor: results.length > PAGE ? results[PAGE - 1].email : null,
    brevo: catalog.contacts.brevoListId !== undefined
  }
}

export async function unsubscribeContact (db: D1Database, catalog: Catalog, body: any, now: number): Promise<void> {
  if (!catalog.contacts) throw new ShopError('contacts_disabled', 404)
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  // The order it hangs from is read in the same batch: another purchase may be changing it.
  const [, , known] = await db.batch([
    leave(db, email, now),
    db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT consent_ref || ':${UNSUBSCRIBE}:' || ?1, consent_ref, '${UNSUBSCRIBE}', '{}', 'pending', 0, ?1, ?1, ?1 FROM contacts WHERE email = ?2 AND consent_ref IS NOT NULL AND changes() > 0
    `).bind(now, email),
    db.prepare('SELECT 1 FROM contacts WHERE email = ?').bind(email)
  ])
  if (!known.results.length) throw new ShopError('contact_not_found', 404)
}

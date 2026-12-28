import type { CartItem, Catalog, Destination, ShopEnv, SnapshotItem } from '../types.ts'
import { askRate, parcelOf } from './carriers.ts'
import type { Rate } from './carriers.ts'
import { ShopError } from './http.ts'
import { rateLimitStatement, shopSalt } from './rate-limit.ts'
import { hmacSha256Hex } from './signature.ts'
import { orderWeightGrams, placeOf } from './totals.ts'
import type { External } from './totals.ts'
import { checkVat, foreignVatCountry } from './vies.ts'
import type { VatCheck } from './vies.ts'

// What has to be asked outside to price an order, and the answers already kept. An answer is found again only with
// the same question, which the server builds from the real order each time: the browser never names one.

// How long each answer is good for, in seconds. A failure is kept a little too, so that paying a moment later
// charges what was shown and a service that is down is not asked by every visit.
const LIFE = { ok: 30 * 60, none: 30 * 60, failed: 5 * 60, valid: 30 * 60, invalid: 10 * 60, unavailable: 60 }
// Questions per connection every ten minutes. The answers already kept do not count.
export const ASK_LIMIT = 40
export const KEEP_SECONDS = 2 * 24 * 60 * 60

type Kind = 'rate' | 'vat'
interface Question { kind: Kind, hash: string, ask: () => Promise<Rate | VatCheck> }
interface StoredAnswer { id: string, request_hash: string, result_json: string }
interface Answer<T> { id: string, value: T }

export interface Outside {
  rate?: Answer<Rate>
  vat?: Answer<VatCheck>
}

export interface Purchase { items: CartItem[], destination: Destination, taxId?: string | null }

// Lines with what the carrier needs. A product that is not sold is refused later, with its own message.
const linesOf = (catalog: Catalog, items: CartItem[]) => items.map(({ id, quantity }) => ({ productId: id, quantity, weightGrams: catalog.products.find(product => product.id === id)?.weightGrams ?? null })) as SnapshotItem[]

export async function questionsFor (env: ShopEnv, catalog: Catalog, { items, destination, taxId }: Purchase, now: number): Promise<Question[]> {
  const { rule } = placeOf(catalog, destination)
  const questions: Array<Omit<Question, 'hash'> & { about: unknown }> = []
  const { carrier: config } = catalog
  const lines = linesOf(catalog, items)
  const grams = orderWeightGrams(lines)
  // Without a weight, or over the limit, it goes to a quote whatever the carrier says.
  if (rule.shipping.carrier && config && grams !== null && grams <= (rule.shipping.maxWeightGrams ?? Infinity)) {
    const request = { to: destination, parcel: parcelOf(lines, grams, catalog) }
    questions.push({ kind: 'rate', about: [config, request, catalog.currency, catalog.checkout.totalsPolicy.version, env.COMMERCE_ENV, Boolean(env.PACKLINK_API_KEY)], ask: () => askRate(env, config, request) })
  }
  if (rule.businessNote && taxId && foreignVatCountry(taxId, catalog)) questions.push({ kind: 'vat', about: [taxId, env.COMMERCE_ENV, catalog.country, catalog.seller!.taxId], ask: () => checkVat(env, catalog, taxId, now) })
  if (!questions.length) return []
  const salt = shopSalt(env)
  return Promise.all(questions.map(async ({ kind, about, ask }) => ({ kind, ask, hash: await hmacSha256Hex(`${kind}:${JSON.stringify(about)}`, salt) })))
}

// The last answer of each one that is still good.
export const answersStatement = (db: D1Database, questions: Question[], now: number) => db.prepare(`
  SELECT id, request_hash, result_json FROM external_quotes WHERE request_hash IN (?, ?) AND expires_at > ? ORDER BY created_at, id
`).bind(questions[0]?.hash ?? '', questions[1]?.hash ?? '', now)

// Asks what is not known yet, and keeps it.
export async function answer (db: D1Database, request: Request, env: ShopEnv, questions: Question[], stored: StoredAnswer[], now: number): Promise<Outside> {
  const known = new Map(stored.map(row => [row.request_hash, { id: row.id, value: JSON.parse(row.result_json) }]))
  const missing = questions.filter(question => !known.has(question.hash))
  if (missing.length) {
    const turn = await rateLimitStatement(db, request, env, now, ASK_LIMIT, 'ask:')
    if ((await db.batch(missing.map(() => turn))).some(({ results }) => !results.length)) throw new ShopError('rate_limited', 429)
    const answers = await Promise.all(missing.map(async ({ hash, ask }) => ({ hash, id: crypto.randomUUID(), value: await ask() })))
    await db.batch(missing.map(({ kind, hash }, index) => db.prepare('INSERT INTO external_quotes (id, kind, request_hash, result_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(answers[index].id, kind, hash, JSON.stringify(answers[index].value), now, now + LIFE[answers[index].value.status])))
    for (const { hash, id, value } of answers) known.set(hash, { id, value })
  }
  return Object.fromEntries(questions.map(({ kind, hash }) => [kind, known.get(hash)]))
}

export const externalOf = ({ rate, vat }: Outside): External => ({
  ...(rate ? { price: rate.value.status === 'ok' ? { netMinor: rate.value.netMinor } : rate.value.status } : {}),
  business: vat?.value.status === 'valid'
})

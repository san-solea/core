import type { ShopEnv } from '../types.ts'
import { sha256Hex } from './http.ts'
import { shopSalt } from './rate-limit.ts'
import type { QuoteRow } from './quotes.ts'

// The link of a quote is worked out from a secret of the Worker, its id and its version. So it can be stored (only its
// hash) before the mail that carries it exists, the mail works it out again when it leaves, and a copy of the
// database opens nothing.
export const QUOTE_TOKEN = /^[\w-]{43}$/

export async function quoteToken (env: ShopEnv, id: string, version: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(shopSalt(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`quote:${id}:${version}`)))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

// The link in force, or null if another secret made it.
export async function currentToken (env: ShopEnv, row: Pick<QuoteRow, 'id' | 'version' | 'token_hash'>): Promise<string | null> {
  const token = await quoteToken(env, row.id, row.version)
  return await sha256Hex(token) === row.token_hash ? token : null
}

export const quoteUrl = (origin: string, token: string) => `${origin}/api/commerce/quote/${token}`

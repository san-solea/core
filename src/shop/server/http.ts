import { verifiedProxy } from '../../server/edge/proxy.ts'
import type { ShopEnv } from '../types.ts'

// `code` is safe to return to the browser; `status` is the HTTP status.
export class ShopError extends Error {
  code: string
  status: number
  // Stripe's own answer, for callers that explain a rejection. Never sent to the browser.
  providerStatus?: number
  providerCode?: string | null
  // Boxes of the panel's form at fault.
  fields?: string[]

  constructor (code: string, status = 400, fields?: string[]) {
    super(code)
    this.code = code
    this.status = status
    if (fields) this.fields = fields
  }
}

export function jsonResponse (data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers
    }
  })
}

export function errorResponse (error: unknown): Response {
  if (error instanceof ShopError) {
    // What Stripe refused is the shop's problem to fix: its code (never the request) goes to the log.
    if (error.providerStatus) console.error('shop_provider_error', error.code, error.providerStatus, error.providerCode)
    return jsonResponse({ error: error.code, ...(error.fields ? { fields: error.fields } : {}) }, error.status)
  }
  const failure = error as Error | undefined
  // Unexpected failures stay opaque to the buyer but visible in the log; never log request data.
  console.error('shop_internal_error', failure?.name, String(failure?.message || error).slice(0, 300))
  return jsonResponse({ error: 'internal_error' }, 500)
}

export async function readJsonBody (request: Request, maxBytes = 8192): Promise<{ raw: string, value: any }> {
  const declared = request.headers.get('content-length')
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw new ShopError('payload_too_large', 413)
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) throw new ShopError('content_type_required', 415)
  const reader = request.body?.getReader()
  if (!reader) throw new ShopError('invalid_body')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new ShopError('payload_too_large', 413)
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof ShopError) throw error
    throw new ShopError('invalid_body')
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ShopError('invalid_body_encoding')
  }
  try {
    return { raw, value: JSON.parse(raw) }
  } catch {
    throw new ShopError('invalid_json')
  }
}

const LOCAL = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/

// The address the shop works on: the site's own, or the local server's while testing (never with live keys).
export function shopOrigin (request: Request, env: ShopEnv, origin: string): string {
  const own = new URL(request.url).origin
  return env.COMMERCE_ENV === 'test' && LOCAL.test(own) ? own : origin
}

// Buying is only possible from the shop's own pages: a request that names another origin, or none, is refused.
// Behind the Netlify mirror the Worker sees its workers.dev URL; the signature proves where it comes from.
export async function requireSameOrigin (request: Request, env: ShopEnv, origin: string): Promise<string> {
  const allowed = shopOrigin(request, env, origin)
  const here = new URL(request.url).origin === allowed || await verifiedProxy(request, env)
  if (!here || request.headers.get('origin') !== allowed) throw new ShopError('origin_not_allowed', 403)
  return allowed
}

export function methodNotAllowed (allowed: string[]): Response {
  return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: allowed.join(', ') })
}

export function requireDatabase (env: ShopEnv): D1Database {
  if (!env?.COMMERCE_DB || typeof env.COMMERCE_DB.prepare !== 'function') throw new ShopError('database_unavailable', 503)
  return env.COMMERCE_DB
}

export async function sha256Hex (value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

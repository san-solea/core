import { clientIp } from '../../server/edge/proxy.ts'
import type { ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'
import { hmacSha256Hex } from './signature.ts'

export const RATE_WINDOW_SECONDS = 600

// The secret of the shop's keyed hashes.
export function shopSalt (env: ShopEnv): string {
  const salt = env.COMMERCE_RATE_LIMIT_SALT
  if (typeof salt !== 'string' || salt.length < 32) throw new ShopError('rate_limit_unavailable', 503)
  return salt
}

// Requests per connection in each window, apart for each `scope`. Only a keyed hash of the address is stored. Over
// the limit it writes nothing and returns no row: insisting does not spend the day's writes of the database.
export async function rateLimitStatement (db: D1Database, request: Request, env: ShopEnv, now: number, limit: number, scope = ''): Promise<D1PreparedStatement> {
  const salt = shopSalt(env)
  const ip = await clientIp(request, env)
  if (!ip && env.COMMERCE_ENV !== 'test') throw new ShopError('rate_limit_unavailable', 503)
  const window = Math.floor(now / RATE_WINDOW_SECONDS) * RATE_WINDOW_SECONDS
  return db.prepare(`
    INSERT INTO rate_limits (client_key, window_start, request_count, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(client_key) DO UPDATE SET
      request_count = CASE WHEN window_start < excluded.window_start THEN 1 ELSE request_count + 1 END,
      window_start = MAX(window_start, excluded.window_start),
      updated_at = excluded.updated_at
    WHERE window_start < excluded.window_start OR request_count < ${limit}
    RETURNING request_count
  `).bind(await hmacSha256Hex(`${scope}${ip || 'local'}`, salt), window, now)
}

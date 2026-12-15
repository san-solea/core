export class FormsError extends Error {
  code: string
  status: number

  constructor (code: string, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function jsonResponse (data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return jsonTextResponse(JSON.stringify(data), status, headers)
}

// Already serialized JSON (large values spliced in without parsing them).
export function jsonTextResponse (text: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      ...headers
    }
  })
}

// Error bodies keep the receipt shape the browser already parses, without data.
export function errorResponse (error: unknown): Response {
  if (error instanceof FormsError) return jsonResponse({ result: 'error', error: error.code }, error.status)
  const failure = error as Error | undefined
  console.error('forms_internal_error', failure?.name, String(failure?.message || error).slice(0, 300))
  return jsonResponse({ result: 'error', error: 'internal_error' }, 500)
}

// Origin must be the request's own origin or a site origin from the manifest
// (baseURL): behind the Netlify mirror the Worker sees its workers.dev URL
// while the browser sends the public site's Origin.
export function isSameOrigin (request: Request, origins: string[] = []): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return false
  try {
    return new URL(request.url).origin === origin || origins.includes(origin)
  } catch {
    return false
  }
}

export async function sha256Hex (data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function timingSafeEqual (a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const left = new TextEncoder().encode(a)
  const right = new TextEncoder().encode(b)
  let diff = left.length ^ right.length
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    diff |= (left[index] || 0) ^ (right[index] || 0)
  }
  return diff === 0
}

export async function hmacSha256Hex (payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual (left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false
  let difference = 0
  for (let index = 0; index < 64; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

// Signature as Stripe makes it; only the tests sign.
export async function makeStripeSignature (rawBody: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${timestamp},v1=${await hmacSha256Hex(`${timestamp}.${rawBody}`, secret)}`
}

// The event is Stripe's (it signed these exact bytes) and recent: an old one cannot be sent again.
export async function verifyStripeSignature (rawBody: string, header: string | null, secret: string, now = Date.now(), toleranceSeconds = 300): Promise<boolean> {
  if (typeof header !== 'string' || !secret) return false
  const values = header.split(',').map(part => part.split('='))
  const timestamp = values.find(([key]) => key === 't')?.[1] || ''
  const signatures = values.filter(([key]) => key === 'v1').map(([, value]) => value || '')
  if (!/^\d{1,12}$/.test(timestamp) || !signatures.length) return false
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > toleranceSeconds) return false
  const expected = await hmacSha256Hex(`${timestamp}.${rawBody}`, secret)
  return signatures.some(signature => constantTimeEqual(signature, expected))
}

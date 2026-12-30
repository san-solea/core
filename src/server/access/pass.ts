// What the agency's Worker (broker.ts) tells a site after Google has said who someone is: a pass signed
// with that site's key (CMS_TOKEN_KEY). The code of Google never reaches a site, and where the pass goes
// comes from the nonce Google itself returns, never from the state, which whoever opens the address can
// change: otherwise, one site of the list could collect the code of a sign-in started at another.
import { timingSafeEqual } from '../forms/http.ts'

export const PASS_MS = 60_000
// The agency's return address for signing in. Not the one of «Conectar Gmail», which forwards the code: Google
// ties each code to its return address, so one taken there is worth nothing here. This one never forwards one.
export const PASS_PATH = '/api/access/google/relay'
export function passRelay (address: string | undefined): string | null {
  try {
    const url = new URL(String(address))
    return url.protocol === 'https:' && url.pathname === PASS_PATH && !url.search && !url.hash && !url.username ? url.href : null
  } catch {
    return null
  }
}
const encoder = new TextEncoder()
const b64 = (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const pack = (value: unknown): string => b64(encoder.encode(JSON.stringify(value)))
export function unpack<T> (text: unknown): Partial<T> {
  try {
    return (JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)))) ?? {}) as Partial<T>
  } catch {
    return {}
  }
}

// `n`, what ties it to the browser that started; `s`, the return address of the site; `p`, its repository.
export interface Ticket { n: string, s: string, p: string }
export interface Pass extends Ticket { e: number, email: string, verified: boolean, hd: string }

async function sign (key: string, body: string): Promise<string> {
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64(await crypto.subtle.sign('HMAC', hmac, encoder.encode(`google-pass:${body}`)))
}

export async function sealPass (key: string, pass: Pass): Promise<string> {
  const body = pack(pass)
  return `${body}.${await sign(key, body)}`
}

// Null unless it was made for this site, this sign-in and this minute.
export async function openPass (key: string, sealed: string | null, ticket: Ticket, now: number): Promise<Pass | null> {
  const [body, signature] = String(sealed ?? '').split('.')
  if (!key || !body || !signature || !timingSafeEqual(signature, await sign(key, body))) return null
  const pass = unpack<Pass>(body)
  return pass.n === ticket.n && pass.s === ticket.s && pass.p?.toLowerCase() === ticket.p.toLowerCase() && Number(pass.e) > now ? pass as Pass : null
}

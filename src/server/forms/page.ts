// Answers for a form the browser sends by itself: the script that shows the
// result in place did not load, failed or had not run yet. The visitor gets a
// plain page in the language of the form, never raw JSON.
import { messagesFor } from '../../astro/client/messages.ts'
import type { Manifest } from '../types.ts'
import { sha256Hex } from './http.ts'
import { findSpec } from './manifest.ts'
import { escapeHtml } from './render.ts'

// `fetch` never sends this mode, and a script cannot forge it.
export const isNavigation = (request: Request): boolean => request.headers.get('sec-fetch-mode') === 'navigate'

// The same content on the same day is the same submission: a double click or a
// reload of the answer does not store it twice.
export async function pageSubmissionId (body: FormData, now: number): Promise<string> {
  const entries = [...body].filter(([name]) => name !== '_submission_id').map(([name, value]) => [name, String(value)])
  return `page-${(await sha256Hex(JSON.stringify([Math.floor(now / 86400000), entries]))).slice(0, 40)}`
}

const text = (body: FormData | null, name: string): string => {
  const value = body?.get(name)
  return typeof value === 'string' ? value : ''
}

function page (manifest: Manifest, body: FormData | null, status: number, code?: string): Response {
  const spec = findSpec(manifest, text(body, '_page'), text(body, '_form')) ?? Object.values(manifest.specs)[0]
  const lang = spec?.lang ?? 'es'
  const labels = messagesFor(lang)
  const back = text(body, '_page')
  // Only a path of this site: `//host` and `/\host` are other sites to a browser, which also
  // drops tabs and line breaks before reading them.
  const href = /^\/(?![/\\])[^\s\u0000-\u001f]*$/.test(back) ? back : '/'
  const title = status === 200 ? labels.ok : labels.wrong
  const unsent = Boolean(spec?.fields.some(field => field.type === 'file' && body?.getAll(field.name).some(Boolean)))
  const note = code === 'one_of_missing' ? `${spec!.requireOneOf!.text.replace(/[.\s]+$/, '')}. ${labels.goBack}`
    : status !== 200 ? (status === 429 ? labels.busy : labels.retry) : unsent ? labels.fileUnsent : ''
  const advice = note && `<p>${escapeHtml(note)}</p>`
  return new Response(`<!doctype html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font:1.125rem/1.5 system-ui,sans-serif;max-width:36rem;margin:20vh auto 0;padding:0 1.5rem;text-align:center}</style></head><body><main><h1>${escapeHtml(title)}</h1>${advice}<p><a href="${escapeHtml(href)}">${escapeHtml(labels.back)}</a></p></main></body></html>`, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'" }
  })
}

export const sentPage = (manifest: Manifest, body: FormData): Response => page(manifest, body, 200)
export const errorPage = (manifest: Manifest, body: FormData | null, status: number, code?: string): Response => page(manifest, body, status, code)

/* global FixedLengthStream */
import type { Connect, Env, Fetch, FormJobContent, FormSpec, Manifest, MessageLead, Now, ParsedSubmission, SubmissionRow, WaitContext } from '../types.ts'
import type { Mailer } from '../mail/index.ts'
import { cmsRoute } from '../access/cms.ts'
import { accessRoute } from '../access/routes.ts'
import { admin, pruneSubmissions } from './admin.ts'
import { FILE_TTL_MS, warnExpiring } from './copies.ts'
import { WAIT_UNTIL_MS, dispatch } from './dispatch.ts'
import { relayCallback } from './grants.ts'
import { FormsError, errorResponse, isSameOrigin, jsonResponse, sha256Hex } from './http.ts'
import { LIMITS, fileLimits, missesOneOf, parseSubmission, parseUpload, readSubmission } from './intake.ts'
import { validateManifest } from './manifest.ts'
import { errorPage, isNavigation, pageSubmissionId, sentPage } from './page.ts'
import { clientIp } from '../edge/proxy.ts'
import { planJobs } from './delivery.ts'
import { mailAdmin } from '../mail/admin.ts'
import { createMailer } from '../mail/index.ts'
import { publishRoute } from '../publish/admin.ts'
import { sendNotices } from '../publish/notice.ts'
import { runSchedule } from '../publish/schedule.ts'
import {
  findSubmission, hitRate, insertSubmission, loadSubmission, requireDatabase, stageUpload, stagedUploads, sweepOrphanUploads, uploadKey
} from './store.ts'

interface WorkerRequest {
  request: Request
  env: Env
  ctx?: WaitContext | null
  manifest: Manifest
  now: Now
}

interface EnrichResult {
  fields?: ParsedSubmission['fields']
  owner?: MessageLead
  visitor?: MessageLead
  hide?: string[]
  error?: string
}

type Enrichers = Record<string, (input: { spec: FormSpec, fields: ParsedSubmission['fields'], site: string, submissionId: string }) => EnrichResult>

interface WorkerOptions {
  fetch?: Fetch
  connect?: Connect
  now?: Now
  enrichers?: Enrichers
}

// Uploads: per IP and window, plus a site-wide daily cap that keeps KV Free
// (1,000 writes a day per account) from being exhausted by one site.
export const RATE = Object.freeze({ windowMs: 10 * 60 * 1000, limit: 6, uploads: 30, uploadsPerDay: 300 })
// Confirmations go to a visitor-typed address: one per recipient and day, and
// a site-wide daily cap, so the form cannot be used to mail third parties.
export const CONFIRM_RATE = Object.freeze({ windowMs: 24 * 3600 * 1000, perRecipient: 1, perSite: 100 })
// Safety net only: held/review attachments must be resolved within this time.
export const FILE_TTL_SECONDS = FILE_TTL_MS / 1000
const ipBucket = async (request: Request, env: Env, manifest: Manifest, now: Now, prefix = '') => {
  const ip = await clientIp(request, env, now())
  return ip ? prefix + (await sha256Hex(`${manifest.site}\n${ip}`)).slice(0, 32) : null
}
const receipt = (row: Pick<SubmissionRow, 'id' | 'status'>) => jsonResponse({ result: 'success', persisted: true, submissionId: row.id, status: row.status })

// POST /api/forms/upload: one raw file, streamed to KV and staged in D1 until
// the submission that references it commits.
async function upload ({ request, env, ctx, manifest, now }: WorkerRequest) {
  if (request.method !== 'POST') return jsonResponse({ result: 'error', error: 'method_not_allowed' }, 405, { allow: 'POST' })
  if (!isSameOrigin(request, manifest.origins)) throw new FormsError('origin_forbidden', 403)
  const db = requireDatabase(env)
  const kv = env.FORMS_FILES
  if (!kv || typeof kv.put !== 'function') throw new FormsError('files_unavailable', 503)
  const file = parseUpload(request, manifest, env)
  // A committed submission never changes its files.
  if (await findSubmission(db, file.submissionId)) throw new FormsError('submission_committed', 409)
  const staged = await stagedUploads(db, file.submissionId, now())
  const total = staged.reduce((sum, row) => sum + (row.idx === file.index ? 0 : row.size), file.size)
  if (staged.filter(row => row.idx !== file.index).length >= LIMITS.files || total > fileLimits(env).total) throw new FormsError('files_too_large', 413)
  const bucket = await ipBucket(request, env, manifest, now, 'u:')
  if (bucket && await hitRate(db, bucket, now(), RATE.windowMs) > RATE.uploads) throw new FormsError('rate_limited', 429)
  if (await hitRate(db, `u:site:${manifest.site}`, now(), 24 * 3600 * 1000) > RATE.uploadsPerDay) throw new FormsError('rate_limited', 429)
  const key = uploadKey(file.submissionId, file.index)
  try {
    // FixedLengthStream rejects a body that differs from Content-Length.
    const body = typeof FixedLengthStream === 'function' ? request.body!.pipeThrough(new FixedLengthStream(file.size)) : request.body!
    await kv.put(key, body, { expirationTtl: FILE_TTL_SECONDS })
  } catch {
    await kv.delete(key).catch(() => {})
    throw new FormsError('files_unavailable', 503)
  }
  const { staged: written, replaced } = await stageUpload(db, file, key, now())
  if (!written) {
    await kv.delete(key).catch(() => {})
    throw new FormsError('submission_committed', 409)
  }
  if (replaced) await kv.delete(replaced).catch(() => {})
  // Abandoned uploads are swept here too: cron is optional.
  const sweep = sweepOrphanUploads(db, kv, now(), 5).catch(() => {})
  if (ctx?.waitUntil) ctx.waitUntil(sweep)
  else await sweep
  return jsonResponse({ result: 'success', index: file.index })
}

type SubmitRequest = WorkerRequest & { providers: Mailer, enrichers: Enrichers }

// A form sent by the browser itself (the script did not run, or not yet): same
// rules, and a page instead of JSON.
async function submitPage (input: SubmitRequest) {
  const { manifest } = input
  let body: FormData | null = null
  try {
    if (input.request.method !== 'POST') throw new FormsError('method_not_allowed', 405)
    if (!isSameOrigin(input.request, manifest.origins)) throw new FormsError('origin_forbidden', 403)
    body = await readSubmission(input.request)
    if (!body.get('_submission_id')) body.set('_submission_id', await pageSubmissionId(body, input.now()))
    await submit(input, body)
    return sentPage(manifest, body)
  } catch (error) {
    return errorPage(manifest, body, errorResponse(error).status, error instanceof FormsError ? error.code : undefined)
  }
}

async function submit ({ request, env, ctx, manifest, providers, enrichers, now }: SubmitRequest, body?: FormData) {
  if (request.method !== 'POST') return jsonResponse({ result: 'error', error: 'method_not_allowed' }, 405, { allow: 'POST' })
  // A same-origin POST always carries Origin; it limits drive-by cross-site use
  // but is not visitor authentication (antispam, limits and review still apply).
  if (!isSameOrigin(request, manifest.origins)) throw new FormsError('origin_forbidden', 403)
  const db = requireDatabase(env)
  // A retry after commit resolves its file references from the stored
  // submission, so it gets the same digest (and receipt) as the original.
  const uploads = async (id: string) => {
    const committed = await loadSubmission(db, id)
    if (!committed) return stagedUploads(db, id, now())
    return committed.files.map(file => ({ ...file, idx: file.index, form_key: committed.form_key, kv_key: file.key }))
  }
  const parsed = await parseSubmission(body ?? await readSubmission(request), manifest, { env, uploads, page: Boolean(body) })

  // Idempotency first: a retry of a stored submission is never rate limited.
  const existing = await findSubmission(db, parsed.submissionId)
  if (existing) {
    if (existing.digest !== parsed.digest) throw new FormsError('submission_conflict', 409)
    return receipt(existing)
  }
  // Nobody could answer it, and the visitor is still there to complete it: not stored for review.
  if (missesOneOf(parsed.spec, parsed.fields, parsed.files)) throw new FormsError('one_of_missing', 422)
  const bucket = await ipBucket(request, env, manifest, now)
  if (bucket && await hitRate(db, bucket, now(), RATE.windowMs) > RATE.limit) throw new FormsError('rate_limited', 429)

  const site = env.FORMS_SITE || manifest.site
  // Forms with `enrich` (e.g. the cart quote request) get server-side data before
  // they are stored. The digest above covers what the visitor sent, so a retry
  // still matches; the stored fields are the enriched ones.
  let extra = null
  if (parsed.spec.enrich) {
    const enrich = enrichers?.[parsed.spec.enrich.type]
    if (typeof enrich !== 'function') throw new FormsError('forms_unavailable', 503)
    extra = enrich({ spec: parsed.spec, fields: parsed.fields, site, submissionId: parsed.submissionId })
    if (extra?.error) throw new FormsError(extra.error)
    parsed.fields = extra.fields!
  }

  const kv = env.FORMS_FILES
  const files = parsed.files
  const content: FormJobContent = {
    site,
    senderName: env.FORMS_SENDER_NAME || manifest.site,
    subject: parsed.spec.subject,
    pageTitle: parsed.spec.title || '',
    to: parsed.spec.to,
    replyTo: parsed.email
  }
  // Without a mail account the submission is still stored: its owner notice
  // waits (held, mail_unconfigured) and shows in the panel.
  const confirm = parsed.status === 'accepted' && parsed.spec.confirm && parsed.email && await confirmationAllowed(db, manifest, parsed.email, now())
  const jobs = await planJobs({ env, mailer: providers, parsed, manifest, content, extra, confirm })
  const due = jobs.some(job => job.state === 'pending')

  const stagedKeys = (await db.prepare('SELECT kv_key FROM forms_uploads WHERE submission_id = ?').bind(parsed.submissionId).all<{ kv_key: string }>()).results.map(row => row.kv_key)
  try {
    await insertSubmission(db, { parsed, files, jobs, now: now() })
  } catch (error) {
    // A concurrent request with the same ID may have committed first.
    // Staged uploads stay for a retry (or the orphan sweep).
    const winner = await findSubmission(db, parsed.submissionId).catch(() => null)
    if (!winner) throw error
    if (winner.digest !== parsed.digest) throw new FormsError('submission_conflict', 409)
    return receipt(winner)
  }

  // Staged uploads the submission does not reference (removed by the visitor).
  const referenced = new Set(files.map(file => file.key))
  const unused = stagedKeys.filter(key => !referenced.has(key))
  const work = Promise.all([
    ...unused.map(key => kv?.delete(key).catch(() => {})),
    // waitUntil stops 30 s after the response: Drive gets what the notice does not
    // need; anything unfinished goes to the admin dispatch or the cron.
    due && dispatch({ env, db, kv, providers, now, submissionId: parsed.submissionId, limit: 2, deadline: now() + WAIT_UNTIL_MS })
      .catch(error => console.error('forms_dispatch_error', error?.name, String(error?.message).slice(0, 200)))
  ])
  if (ctx?.waitUntil) ctx.waitUntil(work)
  else await work
  return receipt({ id: parsed.submissionId, status: parsed.status })
}

async function confirmationAllowed (db: D1Database, manifest: Manifest, email: string, time: number) {
  const recipient = (await sha256Hex(`${manifest.site}\n${email.toLowerCase()}`)).slice(0, 32)
  if (await hitRate(db, `c:${recipient}`, time, CONFIRM_RATE.windowMs) > CONFIRM_RATE.perRecipient) return false
  return await hitRate(db, `c:site:${manifest.site}`, time, CONFIRM_RATE.windowMs) <= CONFIRM_RATE.perSite
}

// Returns { fetch, scheduled }. `fetch` answers /api/forms/*, /api/mail/*, /api/publish/*, /api/access/* and /api/cms/*; compose it in
// the project Worker before commerce/ASSETS. `enrichers` maps a spec's
// `enrich.type` to a function (commerce/quote-request.js); the rest exist for tests.
// `connect` replaces cloudflare:sockets (SMTP) in tests.
export function createFormsWorker (manifest: Manifest, { fetch, connect, now = Date.now, enrichers = {} }: WorkerOptions = {}) {
  validateManifest(manifest)
  const send: Fetch = fetch || ((...args) => globalThis.fetch(...args))
  const providers = createMailer({ fetch: send, connect })
  return {
    async fetch (request: Request, env: Env, ctx?: WaitContext | null) {
      const path = new URL(request.url).pathname.replace(/\/$/, '')
      try {
        if (path === '/api/forms/submit') return await (isNavigation(request) ? submitPage : submit)({ request, env, ctx, manifest, providers, enrichers, now })
        if (path === '/api/forms/upload') return await upload({ request, env, ctx, manifest, now })
        if (path.startsWith('/api/forms/admin/')) return await admin({ request, env, ctx, path: path.slice('/api/forms/admin/'.length), manifest, providers, fetch: send, now })
        if (path.startsWith('/api/mail/admin/')) return await mailAdmin({ request, env, ctx, path: path.slice('/api/mail/admin/'.length), manifest, mailer: providers, fetch: send, now })
        if (path.startsWith('/api/publish/')) return await publishRoute({ request, env, ctx, path: path.slice('/api/publish/'.length), manifest, mailer: providers, fetch: send, now })
        if (path.startsWith('/api/access/')) return await accessRoute({ request, env, ctx, path: path.slice('/api/access/'.length), manifest, mailer: providers, now })
        if (path.startsWith('/api/cms/')) return await cmsRoute({ request, env, ctx, path: path.slice('/api/cms/'.length), manifest, fetch: send, now })
        if (path === '/api/forms/google/relay' && request.method === 'GET') return relayCallback({ request, env })
        return jsonResponse({ result: 'error', error: 'not_found' }, 404)
      } catch (error) {
        return errorResponse(error)
      }
    },
    async scheduled (_event: unknown, env: Env, ctx: WaitContext) {
      const db = requireDatabase(env)
      ctx.waitUntil(runSchedule({ env, db, manifest, mailer: providers, fetch: send, now }).catch(error => console.error('publish_schedule_error', error?.name, String(error?.message).slice(0, 200))))
      // The warnings first: a copy to Drive can use up the subrequests of the invocation.
      ctx.waitUntil(warnExpiring({ env, db, providers, now, site: env.FORMS_SITE || manifest.site })
        .catch(error => console.error('forms_expiry_warning_error', error?.name, String(error?.message).slice(0, 200)))
        .then(() => dispatch({ env, db, kv: env.FORMS_FILES, providers, now, limit: 5 }))
        .then(() => pruneSubmissions(db, env.FORMS_FILES, env, now, 5)))
      ctx.waitUntil(sendNotices({ env, db, manifest, mailer: providers, now }).catch(error => console.error('publish_notice_error', error?.name, String(error?.message).slice(0, 200))))
    }
  }
}

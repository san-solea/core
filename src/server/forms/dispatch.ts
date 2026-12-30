import type { Attachment, Authority, DriveFilePlan, Env, FilePlan, FormJobAuthority, FormJobContent, FormJobRow, MailIdentity, MailMessage, Now, SubmissionRow } from '../types.ts'
import type { Mailer } from '../mail/index.ts'
import { UNCONFIGURED } from './delivery.ts'
import { COPY_OVERDUE_MS, copyOverdue, expireCopies, filesForNotice, findCopy, purgeFiles, retryCopy } from './copies.ts'
import { DeliveryError } from './providers/errors.ts'
import { panelUrl, renderConfirmation, renderOwner } from './render.ts'
import { brevoAcceptsFiles } from '../mail/providers/http.ts'
import {
  claimJob, driveFiles, dueJobs, loadSubmission, markDeferred, markFailed, markHeld,
  markRetry, markSending, markSent, pruneRate, recoverExpiredLeases, sweepOrphanUploads
} from './store.ts'

interface DispatchRequest {
  env: Env
  db: D1Database
  kv?: KVNamespace
  providers: Mailer
  now?: Now
  submissionId?: string
  limit?: number
  deadline?: number
}

interface DeliverRequest extends Omit<DispatchRequest, 'now' | 'submissionId' | 'limit'> {
  now: Now
  job: Pick<FormJobRow, 'id' | 'submission_id' | 'channel' | 'authority' | 'attempts'>
  token: string
  // Older copies wait for Drive: this one is only noted down.
  later: boolean
}

type DeliverableAuthority = FormJobContent & Authority

const SEND_TIMEOUT_MS = 25000
// With a deadline (waitUntil stops 30 s after the response), a send that could
// be cut off midway (lease_expired_ambiguous) is left for the next drain.
const SEND_MIN_MS = 8000
export const WAIT_UNTIL_MS = 28000
const DEADLINE_MARGIN_MS = 2000
// With a deadline, Drive leaves the notice time for a slow provider: one cut
// halfway is a doubtful send, which nobody repeats.
const SEND_RESERVE_MS = 16000
// KV is eventually consistent across locations: a just-written file may not
// be visible yet to the dispatcher. Missing files of young submissions retry.
const FILES_SETTLE_MS = 5 * 60 * 1000
const usesDrive = (files: FilePlan | undefined) => files?.mode === 'drive' || files?.archive === true

function sameAuthority (stored: MailIdentity, current: MailIdentity) {
  return (['provider', 'ref', 'account', 'fingerprint'] as const).every(key => stored[key] === current[key])
}

// The stored account must still be the same authority: a changed account never
// takes over history. The Drive account is looked at apart (copies.ts): it can
// delay the files, never the notice.
async function checkAuthority (env: Env, mailer: Mailer, authority: DeliverableAuthority) {
  if (authority.provider === 'hold') return null
  let current
  try {
    current = await mailer.authority(env, authority.ref || '')
  } catch {
    return 'authority_unavailable'
  }
  return sameAuthority(authority, current) ? null : 'authority_drift'
}

async function loadAttachments (kv: KVNamespace | undefined, submission: SubmissionRow): Promise<Attachment[] | null> {
  if (!submission.files.length) return []
  if (submission.files_purged_at || !kv) return null
  const attachments = []
  for (const file of submission.files) {
    const bytes = await kv.get(file.key, 'arrayBuffer')
    if (!bytes || bytes.byteLength !== file.size) return null
    attachments.push({ ...file, bytes: new Uint8Array(bytes) })
  }
  return attachments
}

async function deliver ({ env, db, kv, providers, now, job, token, deadline, later }: DeliverRequest) {
  const frozen: FormJobAuthority = JSON.parse(job.authority)
  let authority = frozen as DeliverableAuthority
  if (authority.provider === 'pending') return markHeld(db, job.id, token, now(), UNCONFIGURED)
  if (!providers.providers[authority.provider]) return markHeld(db, job.id, token, now(), 'provider_unknown')
  let drift = await checkAuthority(env, providers, authority)
  // A gone or changed account hands the job to the next account frozen in its
  // chain (never to whatever account replaced it).
  while (drift && authority.fallbacks?.length) {
    authority = providers.promote(authority, drift)!
    drift = providers.providers[authority.provider] ? await checkAuthority(env, providers, authority) : 'provider_unknown'
  }
  if (drift) return markHeld(db, job.id, token, now(), drift)

  const submission = await loadSubmission(db, job.submission_id)
  if (!submission) return markFailed(db, job.id, token, now(), 'submission_missing')
  const isOwner = job.channel === 'owner'
  const resend = authority.files?.mode === 'resend'
  const toDrive = isOwner && authority.files?.mode === 'drive' && submission.files.length > 0
  const storeInDrive = isOwner && usesDrive(authority.files) && submission.files.length > 0
  // `panel`: too large to attach without Drive; the files stay in KV (TTL) and
  // the notice links to the panel.
  const inPanel = isOwner && !resend && submission.files.length > 0 && (authority.files?.mode === 'panel' ||
    (!toDrive && authority.provider === 'brevo' && !brevoAcceptsFiles(submission.files)))
  const young = now() - submission.created_at < FILES_SETTLE_MS
  const attachments = isOwner && !resend && !toDrive && !inPanel ? await loadAttachments(kv, submission) : []
  if (!attachments) return young ? markRetry(db, job.id, token, now(), 'files_missing', job.attempts) : markHeld(db, job.id, token, now(), 'files_missing')
  let sendingMarked = false
  try {
    // Nothing is sent on hold, so nothing is copied either.
    if (storeInDrive && authority.provider === 'hold') throw new DeliveryError('delivery_disabled', 'hold')
    // The Drive account was frozen with the job: a mail account promoted above does not change it.
    const files = storeInDrive
      ? await filesForNotice({ env, db, kv, providers, now }, { submission, target: { ...(authority.files!.drive || frozen as DeliverableAuthority), files: authority.files as DriveFilePlan }, timeoutMs: deadline ? Math.max(1000, deadline - now() - DEADLINE_MARGIN_MS - SEND_RESERVE_MS) : undefined, later })
      : null
    let links = files?.links ?? null
    if (resend && submission.files.length) {
      const stored = await driveFiles(db, submission.id)
      links = new Map(submission.files.flatMap<[number, string]>(file => {
        const drive = stored.get(file.index)
        const link = drive?.verified_at && drive.link
        return link || !submission.files_purged_at ? [[file.index, link || panelUrl(authority.site)]] : []
      }))
    }
    const sendTimeout = deadline ? Math.min(SEND_TIMEOUT_MS, deadline - now() - DEADLINE_MARGIN_MS) : SEND_TIMEOUT_MS
    if (sendTimeout < SEND_MIN_MS) return markDeferred(db, job.id, token, now())
    const missingFiles = files?.missing || (resend && submission.files.length > (links?.size || 0))
    const body = isOwner ? renderOwner({ submission, authority, links, panel: inPanel, pending: files?.pending, missingFiles }) : renderConfirmation({ submission, authority })
    const message: MailMessage = {
      ...body,
      fromName: authority.senderName!,
      messageId: job.id.replaceAll(':', '.'),
      attachments,
      ...(isOwner
        ? { [authority.to.length > 1 ? 'bcc' : 'to']: authority.to, replyTo: authority.replyTo || undefined }
        : { to: [authority.replyTo], replyTo: authority.to[0] })
    }
    const result = await providers.send({
      env,
      authority,
      message,
      signal: AbortSignal.timeout(sendTimeout),
      beforeSend: async () => {
        if (!await markSending(db, job.id, token, now())) throw Object.assign(new Error('lease_lost'), { kind: 'lost' })
        sendingMarked = true
      }
    })
    const sentWith = result.authority || authority
    const via = sentWith === frozen ? null : JSON.stringify({ provider: sentWith.provider, ref: sentWith.ref, account: sentWith.account, failover: sentWith.failover || [] })
    if (!await markSent(db, job.id, token, now(), result.ref, via)) console.error('forms_lease_lost_after_send', job.id)
    // Looked up after noting the send: a copy that ends meanwhile sees it sent (copies.ts), and one
    // that has not ended still needs the bytes.
    if (isOwner && !resend && !inPanel && !(storeInDrive && await findCopy(db, submission.id))) await purgeFiles(db, kv, submission, now)
    return true
  } catch (error: unknown) {
    const failure = error as { kind?: string, code?: string, message?: string }
    if (failure.kind === 'lost') return false
    const code = String(failure.code || failure.message || 'delivery_error').slice(0, 120)
    if (failure.kind === 'retry' || (code === 'files_missing' && young && !sendingMarked)) return markRetry(db, job.id, token, now(), code, job.attempts)
    // Configuration problems before the provider call are fixable: hold them.
    if (failure.kind === 'fatal' && !sendingMarked) return markHeld(db, job.id, token, now(), code)
    // Unknown errors after the fence, and ambiguous answers, may have sent mail.
    if (failure.kind === 'hold' || failure.kind === 'ambiguous' || sendingMarked) return markHeld(db, job.id, token, now(), code)
    return markRetry(db, job.id, token, now(), code, job.attempts)
  }
}

// Bounded work per invocation keeps Workers Free CPU predictable; callers
// (waitUntil after intake, admin drain, optional cron) repeat as needed.
export async function dispatch ({ env, db, kv, providers, now = Date.now, submissionId, limit = 2, deadline }: DispatchRequest) {
  await recoverExpiredLeases(db, now())
  if (!submissionId) await expireCopies(db, now())
  // Then the notices leave their own copy for later instead of taking its turn, and few go out:
  // the copy needs most of the subrequests.
  const later = !submissionId && await copyOverdue(db, now())
  if (later) limit = Math.min(limit, 2)
  const ids = await dueJobs(db, now(), { submissionId, limit })
  let processed = 0
  for (const id of ids) {
    const token = crypto.randomUUID()
    const job = await claimJob(db, id, token, now())
    if (!job) continue
    processed++
    await deliver({ env, db, kv, providers, now, job, token, deadline, later })
    // A Drive job can use ~40 of the 50 subrequests of a Free invocation.
    if (!later && job.channel === 'owner' && usesDrive((JSON.parse(job.authority) as FormJobAuthority).files)) return { processed, hasMore: true }
  }
  if (!submissionId && await retryCopy({ env, db, kv, providers, now }, { overdueMs: processed ? COPY_OVERDUE_MS : 0 })) return { processed: processed + 1, hasMore: true }
  if (!submissionId && Math.random() < 0.1) {
    await pruneRate(db, now())
    await sweepOrphanUploads(db, kv, now())
  }
  return { processed, hasMore: !submissionId && ids.length === limit }
}

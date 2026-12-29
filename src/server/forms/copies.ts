// Copies to Drive that failed. The owner notice never waits for Drive: it goes out saying that the
// files are still in the panel, the copy is tried again on its own while the bytes last in KV, and
// the owner is warned by mail before they expire.
import type { DriveFilePlan, Env, FormJobContent, MailIdentity, MailMessage, Now, SubmissionRow } from '../types.ts'
import type { Mailer } from '../mail/index.ts'
import { DeliveryError } from './providers/errors.ts'
import { renderExpiry } from './render.ts'
import { UPLOAD_STAGE_MS, driveFiles, forgetFolders, loadSubmission, markFilesPurged } from './store.ts'

const DAY_MS = 24 * 3600 * 1000
// Life of the bytes in KV, counted from the upload.
export const FILE_TTL_MS = 90 * DAY_MS
// Up to 25 MB stream from KV to Drive; the 90 s lease covers it.
const DRIVE_TIMEOUT_MS = 60000
const LEASE_MS = 90000
const BACKOFF_MS = [5 * 60000, 30 * 60000, 2 * 3600000, 6 * 3600000, 12 * 3600000]
// From here on the panel counts the copy as something for a person to look at (about three hours).
export const STUCK_ATTEMPTS = 3
// One warning two weeks before the bytes expire and another three days before.
const WARN_MS = [14 * DAY_MS, 3 * DAY_MS]
const WARN_RETRY_MS = 6 * 3600000
const WARN_TIMEOUT_MS = 20000
const WARN_MAILS = 2
// Problems of one file, not of the account: another copy that works says nothing about them.
const OWN_ERRORS = "('drive_checksum_mismatch', 'drive_file_trashed', 'files_missing')"

export type CopyState = 'pending' | 'leased' | 'lost' | 'closed'
type DriveTarget = MailIdentity & { files: DriveFilePlan }
interface CopyRow {
  state: CopyState
  attempts: number
  next_attempt_at: number
  last_error: string | null
  expires_at: number
}

interface CopyContext {
  env: Env
  db: D1Database
  kv?: KVNamespace
  providers: Mailer
  now: Now
}

const errorCode = (error: unknown) => {
  const { code, message } = (error || {}) as { code?: unknown, message?: unknown }
  return String(code || message || 'drive_error').slice(0, 120)
}

// Bytes are kept while a copy waits for them, so whoever deletes them ends the copy too.
export async function purgeFiles (db: D1Database, kv: KVNamespace | undefined, submission: Pick<SubmissionRow, 'files' | 'files_purged_at' | 'id'>, now: Now) {
  if (!submission.files.length || submission.files_purged_at || !kv) return
  await db.prepare('DELETE FROM forms_drive_copies WHERE submission_id = ?').bind(submission.id).run()
  for (const file of submission.files) await kv.delete(file.key)
  await markFilesPurged(db, submission.id, now())
}

export async function findCopy (db: D1Database, submissionId: string) {
  return db.prepare('SELECT state, attempts, next_attempt_at, last_error, expires_at FROM forms_drive_copies WHERE submission_id = ?').bind(submissionId).first<CopyRow>()
}

// Drive works again for this account: what it left behind does not wait for its turn.
export async function wakeCopies (db: D1Database, ref: string | undefined, now: number) {
  await db.prepare(
    `UPDATE forms_drive_copies SET next_attempt_at = ?1 WHERE state = 'pending' AND next_attempt_at > ?1
     AND json_extract(authority, '$.ref') = ?2 AND IFNULL(last_error, '') NOT IN ${OWN_ERRORS}`
  ).bind(now, ref || '').run()
}

// The account that receives the files, as it is now. Another Google account never takes over old
// files by itself; the same one through another OAuth client does, but it cannot see what the
// previous client created, so unfinished files get new IDs.
async function currentTarget ({ env, db, providers }: CopyContext, submissionId: string, target: DriveTarget, adopt: boolean): Promise<DriveTarget> {
  if (adopt) {
    const chosen = await providers.driveAuthority(env, await providers.resolve(env, 'forms.owner').catch(() => null))
    if (chosen && chosen.fingerprint !== target.fingerprint) return retarget(db, submissionId, target, chosen)
  }
  const current = await providers.authority(env, target.ref).catch(() => null)
  if (current?.provider !== 'gmail') throw new DeliveryError('drive_account_unavailable', 'fatal')
  if (target.account && target.account.toLowerCase() !== current.account!.toLowerCase()) throw new DeliveryError('drive_account_changed', 'fatal')
  return target.fingerprint === current.fingerprint ? target : retarget(db, submissionId, target, current)
}

async function retarget (db: D1Database, submissionId: string, target: DriveTarget, current: MailIdentity): Promise<DriveTarget> {
  await db.prepare('DELETE FROM forms_drive_files WHERE submission_id = ? AND verified_at IS NULL').bind(submissionId).run()
  await forgetFolders(db, current.account)
  return { provider: 'gmail', ref: current.ref, account: current.account, fingerprint: current.fingerprint, files: target.files }
}

// The upload may be up to UPLOAD_STAGE_MS older than the submission: the date given to people is the
// earliest one, and the bytes are taken for gone when none can be left.
const expiry = (submission: Pick<SubmissionRow, 'created_at'>) => submission.created_at - UPLOAD_STAGE_MS + FILE_TTL_MS
const gone = (now: number) => now - UPLOAD_STAGE_MS

interface ClaimedCopy {
  submission_id: string
  authority: string
  attempts: number
}

// One try of a copy claimed with `token`. Drive writes target reserved IDs, so it is safe to repeat.
async function attempt (context: CopyContext, { submission_id: id, authority, attempts }: ClaimedCopy, token: string, timeoutMs: number, adopt = false): Promise<void> {
  const { env, db, kv, providers, now } = context
  const fenced = "WHERE submission_id = ? AND state = 'leased' AND lease_token = ?"
  let target: DriveTarget = JSON.parse(authority)
  try {
    const submission = await loadSubmission(db, id)
    if (!submission) return
    target = await currentTarget(context, id, target, adopt)
    await providers.gmail.storeFiles({ env, db, kv, authority: target, submission, signal: AbortSignal.timeout(timeoutMs), now })
    const removed = await db.prepare(`DELETE FROM forms_drive_copies ${fenced}`).bind(id, token).run()
    await wakeCopies(db, target.ref, now())
    // A notice still to be sent may carry the files; sending it deletes them (dispatch.ts looks for
    // this row after noting the send, so one of the two always does).
    const sent = await db.prepare("SELECT 1 FROM forms_jobs WHERE submission_id = ? AND channel = 'owner' AND state = 'sent' LIMIT 1").bind(id).first()
    if (removed.meta.changes === 1 && sent) await purgeFiles(db, kv, submission, now)
  } catch (error) {
    const code = errorCode(error)
    console.error('forms_drive_failed', code)
    const next = now() + BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)]
    await db.prepare(`UPDATE forms_drive_copies SET state = 'pending', authority = ?, next_attempt_at = ?, last_error = ?, lease_token = NULL, lease_until = NULL, updated_at = ? ${fenced}`)
      .bind(JSON.stringify(target), next, code, now(), id, token).run()
  }
}

export interface NoticeFiles {
  // Drive links of the files that are there.
  links: Map<number, string | null>
  // The rest: still in the panel, until this moment.
  pending: { until: number } | null
  // The rest expired: nobody has them any more.
  missing?: boolean
}

// The files of a notice about to be sent: copied to Drive now or, whatever goes wrong, left waiting.
// The copy is noted down before calling Drive: if that cuts the Worker short, the next pass sends
// the notice without trying again.
export async function filesForNotice (context: CopyContext, { submission, target, timeoutMs = DRIVE_TIMEOUT_MS }: { submission: SubmissionRow, target: DriveTarget, timeoutMs?: number }): Promise<NoticeFiles> {
  const { db, now } = context
  const verified = async () => new Map([...await driveFiles(db, submission.id)].filter(([, row]) => row.verified_at).map(([index, row]) => [index, row.link]))
  const complete = (links: Map<number, string | null>) => submission.files.every(file => links.has(file.index))
  let links = await verified()
  if (complete(links)) return { links, pending: null }
  const until = expiry(submission)
  if (submission.files_purged_at || until <= gone(now())) return { links, pending: null, missing: true }
  const token = crypto.randomUUID()
  const authority = JSON.stringify(target)
  const noted = await db.prepare(
    `INSERT INTO forms_drive_copies (submission_id, authority, state, next_attempt_at, lease_token, lease_until, last_error, expires_at, updated_at)
     VALUES (?1, ?2, 'leased', ?3, ?4, ?5, 'drive_cut', ?6, ?3) ON CONFLICT DO NOTHING`
  ).bind(submission.id, authority, now(), token, now() + LEASE_MS, until).run()
  if (noted.meta.changes === 1) {
    await attempt(context, { submission_id: submission.id, authority, attempts: 0 }, token, timeoutMs)
    links = await verified()
  }
  return { links, pending: complete(links) ? null : { until } }
}

// Tries again the waiting copy whose turn came first. One per invocation: it can use ~40 of the 50
// subrequests of a Free one. `overdueMs`: only if it has been waiting that long.
export async function retryCopy (context: CopyContext, { overdueMs = 0, timeoutMs = DRIVE_TIMEOUT_MS }: { overdueMs?: number, timeoutMs?: number } = {}): Promise<boolean> {
  if (context.env.FORMS_PROVIDER === 'hold') return false
  const token = crypto.randomUUID()
  const time = context.now()
  const row = await context.db.prepare(
    `UPDATE forms_drive_copies SET state = 'leased', lease_token = ?1, lease_until = ?2, attempts = attempts + 1, updated_at = ?3
     WHERE submission_id = (SELECT submission_id FROM forms_drive_copies
       WHERE ((state = 'pending' AND next_attempt_at <= ?4) OR (state = 'leased' AND lease_until < ?4)) AND expires_at > ?5
       ORDER BY next_attempt_at LIMIT 1)
     RETURNING submission_id, authority, attempts`
  ).bind(token, time + LEASE_MS, time, time - overdueMs, gone(time)).first<ClaimedCopy>()
  if (!row) return false
  await attempt(context, row, token, timeoutMs)
  return true
}

// A person asks for another try. With `adopt`, the files may go to the account that Drive uses
// today even if it is another one. Null if the copy is not waiting; else the work under way.
export async function retryByHand (context: CopyContext, submissionId: string, { adopt, timeoutMs }: { adopt: boolean, timeoutMs: number }): Promise<{ work: Promise<void> } | null> {
  const token = crypto.randomUUID()
  const time = context.now()
  const row = await context.db.prepare(
    `UPDATE forms_drive_copies SET state = 'leased', lease_token = ?1, lease_until = ?2, attempts = attempts + 1, updated_at = ?3
     WHERE submission_id = ?4 AND state IN ('pending', 'closed') AND expires_at > ?5 RETURNING submission_id, authority, attempts`
  ).bind(token, time + LEASE_MS, time, submissionId, gone(time)).first<ClaimedCopy>()
  return row && { work: attempt(context, row, token, timeoutMs, adopt) }
}

// Bytes past their time are gone from KV: the panel stops offering them and says so.
export async function expireCopies (db: D1Database, now: number) {
  await db.batch([
    db.prepare("UPDATE forms_drive_copies SET state = 'lost', updated_at = ?1 WHERE state IN ('pending', 'leased') AND expires_at <= ?2").bind(now, gone(now)),
    db.prepare(`UPDATE forms_submissions SET files_purged_at = ?1 WHERE files_purged_at IS NULL
      AND id IN (SELECT submission_id FROM forms_drive_copies WHERE state IN ('lost', 'closed') AND expires_at <= ?2)`).bind(now, gone(now))
  ])
}

// A person already has the files (or accepts losing them): no more tries or warnings. Deletes nothing.
export async function closeCopy (db: D1Database, submissionId: string, now: number): Promise<boolean> {
  const result = await db.prepare("UPDATE forms_drive_copies SET state = 'closed', lease_token = NULL, lease_until = NULL, updated_at = ? WHERE submission_id = ? AND state <> 'closed'").bind(now, submissionId).run()
  return result.meta.changes === 1
}

// Mails that some files are about to expire: one mail per recipient with all of theirs. Each warning
// is noted down before sending it, so two calls at once, or one cut halfway, never repeat it; the
// second warning covers a first one that got lost.
export async function warnExpiring ({ env, db, providers, now, site }: Omit<CopyContext, 'kv'> & { site: string }): Promise<number> {
  if (env.FORMS_PROVIDER === 'hold') return 0
  const time = now()
  const stage = `CASE WHEN expires_at <= ${time + WARN_MS[1]} THEN 2 ELSE 1 END`
  const due = `state IN ('pending', 'leased') AND expires_at > ${time} AND expires_at <= ${time + WARN_MS[0]} AND warn_at <= ${time} AND warned < ${stage}`
  const rows = (await db.prepare(
    `SELECT submission_id AS id, (SELECT json_extract(j.authority, '$.to') FROM forms_jobs j WHERE j.id = forms_drive_copies.submission_id || ':owner') AS recipients
     FROM forms_drive_copies WHERE ${due} ORDER BY expires_at LIMIT 100`
  ).all<{ id: string, recipients: string }>()).results
  if (!rows.length) return 0
  const authority = await providers.resolve(env, 'forms.owner').catch(() => null)
  // Nobody to send it: the panel still says it, and the next pass looks again.
  if (!authority) return 0
  const groups = Map.groupBy(rows, row => row.recipients)
  let sent = 0
  for (const [recipients, group] of [...groups].slice(0, WARN_MAILS)) {
    const claimed = (await db.prepare(`UPDATE forms_drive_copies SET warned = ${stage} WHERE submission_id IN (SELECT value FROM json_each(?)) AND ${due} RETURNING submission_id AS id, expires_at, warned`)
      .bind(JSON.stringify(group.map(row => row.id))).all<{ id: string, expires_at: number, warned: number }>()).results
    if (!claimed.length) continue
    const to: FormJobContent['to'] = JSON.parse(recipients)
    const message: MailMessage = {
      ...renderExpiry({ site, count: claimed.length, until: Math.min(...claimed.map(row => row.expires_at)) }),
      fromName: env.FORMS_SENDER_NAME || site,
      messageId: `files.${crypto.randomUUID()}`,
      [to.length > 1 ? 'bcc' : 'to']: to
    }
    try {
      await providers.send({ env, authority, message, signal: AbortSignal.timeout(WARN_TIMEOUT_MS) })
      sent++
    } catch (error) {
      console.error('forms_expiry_warning_failed', errorCode(error))
      // Only what surely did not go out is tried again.
      if (error instanceof DeliveryError && error.kind !== 'ambiguous') {
        await db.prepare("UPDATE forms_drive_copies SET warned = warned - 1, warn_at = ? WHERE submission_id || ':' || warned IN (SELECT value FROM json_each(?))")
          .bind(time + WARN_RETRY_MS, JSON.stringify(claimed.map(row => `${row.id}:${row.warned}`))).run()
      }
    }
  }
  return sent
}


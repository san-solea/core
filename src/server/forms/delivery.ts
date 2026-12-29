// Delivery plan of a form submission: the account of each channel (site mail
// kinds `forms.owner` and `forms.visitor`) and where large files go. The plan
// is frozen in each job's authority when the submission is accepted.
import type { Authority, DriveFilePlan, Env, FilePlan, FormJobAuthority, FormJobContent, FormSpec, JobChannel, MailIdentity, Manifest, MessageLead, ParsedSubmission, PendingAuthority, PlannedJob, StoredFile, SubmissionRow } from '../types.ts'
import type { MailRoutes } from '../mail/accounts.ts'
import type { Mailer } from '../mail/index.ts'
import { FormsError, sha256Hex } from './http.ts'
import { LIMITS, driveEnabled } from './intake.ts'
import { findSpec } from './manifest.ts'
import { loadRoutes } from '../mail/accounts.ts'
import { DRIVE_KIND } from '../mail/kinds.ts'
import { brevoAcceptsFiles } from '../mail/providers/http.ts'

interface AuthorityRequest {
  env: Env
  mailer: Mailer
  channel: JobChannel
  spec: Pick<FormSpec, 'account'>
  routes: MailRoutes
}

interface FilePlanRequest {
  env: Env
  mailer: Mailer
  authority: MailIdentity
  files: StoredFile[]
  manifest: Manifest
  spec: Pick<FormSpec, 'id'>
  routes: MailRoutes
}

interface PlanJobsRequest {
  env: Env
  mailer: Mailer
  parsed: ParsedSubmission
  manifest: Manifest
  content: FormJobContent
  extra: { owner?: MessageLead, visitor?: MessageLead, hide?: string[] } | null
  confirm: boolean | '' | null
}

interface ReleaseRequest {
  env: Env
  mailer: Mailer
  channel: JobChannel
  stored: FormJobAuthority
  submission: Pick<SubmissionRow, 'form_key' | 'page' | 'files'>
  manifest: Manifest
  resend?: boolean
}

export const OWNER_KIND = 'forms.owner'
export const VISITOR_KIND = 'forms.visitor'
const CHANNEL_KIND = { owner: OWNER_KIND, confirmation: VISITOR_KIND }
// No account yet (or the chosen one is missing): the submission is stored and
// its owner job waits, held, until someone configures mail and releases it.
export const UNCONFIGURED = 'mail_unconfigured'

async function withFingerprint (authority: { provider: string, choice: string, fingerprint?: string }) {
  return { ...authority, fingerprint: authority.fingerprint || await sha256Hex(JSON.stringify(authority)) }
}

// Authority of one channel: `hold` on previews, the resolved account, or a
// `pending` placeholder that names what to resolve later.
export async function channelAuthority ({ env, mailer, channel, spec, routes }: AuthorityRequest): Promise<Authority | PendingAuthority> {
  const kind = CHANNEL_KIND[channel]
  if (env.FORMS_PROVIDER === 'hold') return withFingerprint({ provider: 'hold', choice: spec.account || '' })
  try {
    const resolved = await mailer.resolve(env, kind, { account: spec.account || '', routes })
    if (resolved) return resolved
  } catch (error) {
    if (!(error instanceof FormsError)) throw error
  }
  return { provider: 'pending', kind, choice: spec.account || '' }
}

// Small totals ride inside the email. An explicit Drive route archives them
// too. Larger sets are linked from Drive, or from the panel without Drive.
// Measured on Workers Free (14.20, mail/README.md): encoding 1 MB costs 4-9 ms
// of CPU and 2 MB 8-23 ms, so Brevo, SMTP2GO and SMTP attach up to
// LIMITS.inlineBytes; Gmail keeps its historical LIMITS.noDriveBytes
// (FORMS_DRIVE = "false"), which can exceed the 10 ms budget.
export async function filesPlan ({ env, mailer, authority, files, manifest, spec, routes }: FilePlanRequest): Promise<DriveFilePlan | null> {
  if (!files.length) return null
  const bytes = files.reduce((total, file) => total + file.size, 0)
  const base = { root: env.FORMS_DRIVE_FOLDER || '', project: manifest.project || manifest.site, label: spec.id }
  const canAttach = authority.provider !== 'brevo' || brevoAcceptsFiles(files)
  const small = canAttach && bytes <= LIMITS.inlineBytes
  if (small && !routes[DRIVE_KIND]) return { ...base, mode: 'inline' }
  if (driveEnabled(env)) {
    // Hold: nothing is sent; keep the historical plan.
    if (authority.provider === 'hold') return { ...base, mode: small ? 'inline' : 'drive' }
    // An account chosen for Drive that cannot be used now still gets the files when it is back.
    const drive = await mailer.driveAuthority(env, authority, routes) ||
      (routes[DRIVE_KIND] ? { provider: 'gmail', ref: routes[DRIVE_KIND], account: '', fingerprint: '' } : null)
    if (drive) return {
      ...base, mode: small ? 'inline' : 'drive',
      ...(small ? { archive: true } : {}),
      ...(drive.ref !== authority.ref || drive.provider !== authority.provider ? { drive } : {})
    }
  }
  const attachable = authority.provider === 'gmail' ? LIMITS.noDriveBytes : LIMITS.inlineBytes
  return { ...base, mode: canAttach && bytes <= attachable ? 'inline' : 'panel' }
}

// Owner and visitor jobs for an accepted (or review) submission.
export async function planJobs ({ env, mailer, parsed, manifest, content, extra, confirm }: PlanJobsRequest): Promise<PlannedJob[]> {
  const routes = await loadRoutes(env)
  const spec = parsed.spec
  const owner = await channelAuthority({ env, mailer, channel: 'owner', spec, routes })
  const storage = owner.provider === 'pending' ? null : await filesPlan({ env, mailer, authority: owner as Authority, files: parsed.files, manifest, spec, routes })
  const held = parsed.status === 'review' ? 'review' : owner.provider === 'hold' ? 'delivery_disabled' : owner.provider === 'pending' ? UNCONFIGURED : null
  const ownerLead = extra?.owner ? { lead: extra.owner, leadHide: extra.hide || [] } : null
  const jobs: PlannedJob[] = [{ channel: 'owner', state: held ? 'held' : 'pending', reason: held, authority: { ...content, ...owner, ...(storage ? { files: storage } : {}), ...ownerLead } }]
  if (!confirm) return jobs
  const visitor = await channelAuthority({ env, mailer, channel: 'confirmation', spec, routes })
  // A confirmation days later would confuse the visitor: none without an account.
  if (visitor.provider === 'pending') return jobs
  const visitorHeld = parsed.status === 'review' ? 'review' : visitor.provider === 'hold' ? 'delivery_disabled' : null
  jobs.push({ channel: 'confirmation', state: visitorHeld ? 'held' : 'pending', reason: visitorHeld, authority: { ...content, ...visitor, confirm: spec.confirm, ...(extra?.visitor ? { lead: extra.visitor } : null) } })
  return jobs
}

// Resolve a released placeholder or a notice definitively rejected by Brevo.
// Older holds had no saved choice, so consult the current form if it exists.
export async function resolveRelease ({ env, mailer, channel, stored, submission, manifest, resend = false }: ReleaseRequest): Promise<FormJobAuthority | null> {
  const routes = await loadRoutes(env)
  const id = formLabel(submission)
  const spec = { account: stored.choice ?? findSpec(manifest, submission.page, id)?.account ?? '', id: stored.files?.label || id }
  const authority = await channelAuthority({ env, mailer, channel, spec, routes }) as Authority
  if (authority.provider === 'pending' || authority.provider === 'hold') return null
  const { provider, kind, choice, files, ref, account, fingerprint, senderName, fallbacks, failover, ...content } = stored
  const storage: FilePlan | null = resend ? { mode: 'resend' } : channel === 'owner' ? await filesPlan({ env, mailer, authority, files: submission.files, manifest, spec, routes }) : null
  const fromName = resend || provider === 'brevo' ? env.FORMS_SENDER_NAME || manifest.site : senderName
  return { ...content, senderName: fromName, ...authority, ...(storage ? { files: storage } : {}) }
}

const formLabel = (submission: Pick<SubmissionRow, 'form_key'>) => String(submission.form_key || '').split('#').slice(1).join('#') || 'form'

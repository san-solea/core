// Shared contracts of the server: Worker bindings, the forms manifest and the
// site mailer. Types only: nothing here exists at runtime.

export type Now = () => number
export type Fetch = typeof globalThis.fetch
// `connect` of `cloudflare:sockets`, injectable in tests.
export type Connect = (address: string | SocketAddress, options?: SocketOptions) => Socket

// Bindings and variables a project Worker may define (wrangler / cloudflare.config).
// Variables are strings as Cloudflare delivers them; absent means unset.
export interface Env {
  FORMS_DB?: D1Database
  FORMS_FILES?: KVNamespace
  MAIL_SEND?: SendEmail
  FORMS_PROVIDER?: string
  FORMS_SITE?: string
  FORMS_SENDER_NAME?: string
  FORMS_ADMIN_TOKEN?: string
  FORMS_ADMIN_REPO?: string
  FORMS_RETENTION_DAYS?: string
  FORMS_DRIVE?: string
  FORMS_DRIVE_FOLDER?: string
  FORMS_GMAIL_CREDENTIALS?: string
  FORMS_GMAIL_DEFAULT?: string
  FORMS_GMAIL_FALLBACK?: string
  FORMS_GMAIL_CONNECT?: string
  FORMS_GOOGLE_CLIENT_ID?: string
  FORMS_GOOGLE_CLIENT_SECRET?: string
  FORMS_GOOGLE_REDIRECT?: string
  // Another client only for entering /admin/ with Google (access/google.ts).
  ACCESS_GOOGLE_CLIENT_ID?: string
  ACCESS_GOOGLE_CLIENT_SECRET?: string
  ACCESS_GOOGLE_REDIRECT?: string
  FORMS_GRANT_KEY?: string
  FORMS_OAUTH_RELAY_HOSTS?: string
  MAIL_ACCOUNTS?: string
  MAIL_CLOUDFLARE?: string
  MAIL_FALLBACK?: string
  MAIL_SHARED?: string
  // Writes in the site's repository for whoever enters /admin/ without a GitHub account.
  // Fixed, or asked of the agency's broker with this site's key (access/token.ts).
  CMS_GITHUB_TOKEN?: string
  CMS_TOKEN_URL?: string
  CMS_TOKEN_KEY?: string
  COMMERCE_NOTIFY_ACCOUNT?: string
  SANSOUL_PROXY_SECRET?: string
}

// --- Forms manifest (generated at build, bundled with the Worker) ---

export type FieldType = 'text' | 'email' | 'tel' | 'number' | 'date' | 'time' | 'range' | 'area' | 'select' | 'radio' | 'checkbox' | 'file' | 'geo' | 'hidden'

export interface FieldSpec {
  name: string
  type: FieldType
  // File fields: max files and the input's `accept`.
  max?: number
  accept?: string
  // The browser rules, checked again by the server: a submission that misses a
  // required visible field is kept for review (`required_missing`), not lost.
  // Conditions: `{a} && {b} || {c}` over fields with a value; `{a} = x` asks for that value.
  required?: boolean
  showIf?: string
  reqIf?: string
}

export interface ConfirmSpec {
  enabled?: boolean
  fields?: boolean
  subject: string
  introHtml?: string
  noticeHtml?: string
}

export interface FormSpec {
  id: string
  lang: string
  subject: string
  title?: string
  to: string[]
  account: string
  confirm: ConfirmSpec | null
  fields: FieldSpec[]
  // At least one of these fields must have a value. Unlike `required_missing`, a submission
  // without any is rejected (422, nothing is stored) and the visitor reads `text`.
  requireOneOf?: { fields: string[], text: string }
  // Server-side enrichment (createFormsWorker `enrichers`) reading a hidden field.
  enrich?: { type: string, cart: string, fields?: Record<string, string> }
}

// Notices about publications of the CMS (server/publish/).
export interface PublishSpec {
  // Who edits the site: gets the notice when the commit has no usable address.
  notify?: string[]
  // Who maintains it: gets what the editor cannot fix. Default: `notify`.
  maintenance?: string[]
  // Branch the CMS writes to and the site is published from. Default: main.
  branch?: string
}

// Entering /admin/ with Google or a code by mail (server/access/): what the CMS may write.
export interface AccessSpec {
  branch: string
  // Folders (ending in `/`) and files of the CMS configuration.
  paths: string[]
  // Configuration formats (`yml`, `toml`) in which a collection keeps its entries.
  extensions: string[]
}

// Links of the project (dashboards, shared sheets) for whoever manages the panel. They live only in
// the Worker, which gives them after signing in: never in a page.
export interface PanelLink { label: string, url: string }

// What `scheduled()` found when the site was built (astro/schedule.ts). It lives only in the Worker:
// nobody without a session gets the title of what is not out yet.
export interface ScheduleItem {
  collection: string
  // As in the CMS address.
  id: string
  title: string
  kind?: string
  // Only while it is to come.
  publish?: number
  retire?: number
}
export interface SchedulePlan {
  // Instant the build took as «now».
  built: number
  source?: string
  timeZone: string
  // Instants after it in which the site has to be built again, in order.
  changes: number[]
  items: ScheduleItem[]
}

export interface Manifest {
  version: number
  site: string
  project?: string
  repo?: string
  origins?: string[]
  publish?: PublishSpec
  access?: AccessSpec
  links?: PanelLink[]
  schedule?: SchedulePlan
  // `<page>#<form id>` (or `*#<form id>` for any page) → spec reference.
  forms: Record<string, string>
  specs: Record<string, FormSpec>
}

// --- Mail ---

// `retry`: nothing was delivered, try later. `ambiguous`: the provider may have
// accepted it. `hold`: keep the job durable without effects. `fatal`: will not
// succeed as configured.
export type DeliveryKind = 'retry' | 'ambiguous' | 'hold' | 'fatal'

export interface Attachment {
  name: string
  type: string
  bytes: Uint8Array
}

export interface MailMessage {
  fromName: string
  messageId: string
  to?: string[]
  bcc?: string[]
  replyTo?: string
  subject: string
  text: string
  html: string
  attachments?: Attachment[]
}

// The account that sends, frozen when a job is accepted.
export interface MailIdentity {
  provider: string
  ref?: string
  account?: string
  fingerprint: string
  senderName?: string
}

// An identity plus the job content stored with it (form data, files plan…).
export interface Authority extends MailIdentity {
  kind?: string
  choice?: string
  fallbacks?: MailIdentity[]
  failover?: { ref?: string, error?: string }[]
  [content: string]: unknown
}

export interface SendRequest {
  env: Env
  authority: Authority
  message: MailMessage
  signal?: AbortSignal
  beforeSend: () => Promise<void>
}

export interface SendResult {
  ref: string
  via?: string
  authority?: Authority
}

export interface MailProvider {
  name: string
  send (request: SendRequest): Promise<SendResult>
}

// --- Submissions ---

// A file of a submission, staged in KV (key) until delivered or purged.
export interface StoredFile {
  field: string
  index: number
  name: string
  type: string
  size: number
  sha256: string
  key: string
}

export type SubmissionStatus = 'accepted' | 'review'

export interface ParsedSubmission {
  submissionId: string
  key: string
  page: string
  spec: FormSpec
  fields: [string, string][]
  files: StoredFile[]
  reasons: string[]
  digest: string
  email: string
  status: SubmissionStatus
}

export interface StagedUploadRow extends Omit<StoredFile, 'index' | 'key'> {
  idx: number
  form_key: string
  kv_key: string
}

export interface Upload extends StoredFile {
  submissionId: string
}

export interface SubmissionRow {
  id: string
  form_key: string
  page: string
  status: SubmissionStatus
  fields: ParsedSubmission['fields']
  files: StoredFile[]
  files_purged_at: number | null
  created_at: number
}

export interface DriveFileRow {
  idx: number
  drive_id: string
  folder_id: string | null
  link: string | null
  verified_at: number | null
}

export type JobChannel = 'owner' | 'confirmation'
export type JobState = 'pending' | 'leased' | 'sent' | 'held' | 'failed'

export interface FormJobRow {
  id: string
  submission_id: string
  channel: JobChannel
  authority: string
  attempts: number
  state: JobState
  updated_at: number
  provider_ref: string | null
  last_error: string | null
}

export interface DriveFilePlan {
  mode: 'inline' | 'drive' | 'panel'
  root: string
  project: string
  label: string
  archive?: boolean
  drive?: MailIdentity
}

export type FilePlan = DriveFilePlan | ({ mode: 'resend' } & Partial<Record<Exclude<keyof DriveFilePlan, 'mode'>, never>>)

export interface MessageLead {
  html: string
  text: string
}

export interface FormJobContent {
  site: string
  senderName?: string
  subject: string
  pageTitle?: string
  to: string[]
  replyTo: string
  files?: FilePlan
  confirm?: ConfirmSpec | null
  lead?: MessageLead
  leadHide?: string[]
}

export type PendingAuthority = Partial<Authority> & { provider: 'pending', kind: string, choice: string }
export type FormJobAuthority = FormJobContent & (Authority | PendingAuthority)

export interface PlannedJob {
  channel: JobChannel
  state: 'held' | 'pending'
  reason: string | null
  authority: FormJobAuthority
}

export interface GoogleCredential {
  account: string
  client_id: string
  client_secret: string
  refresh_token: string
}

export interface GoogleTokenInfo {
  email?: unknown
  scope?: unknown
}

export interface GoogleApiError {
  error?: { errors?: { reason?: string }[], status?: string }
}

export type WaitContext = Pick<ExecutionContext, 'waitUntil'>

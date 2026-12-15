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
  FORMS_GRANT_KEY?: string
  FORMS_OAUTH_RELAY_HOSTS?: string
  MAIL_ACCOUNTS?: string
  MAIL_CLOUDFLARE?: string
  MAIL_FALLBACK?: string
  MAIL_SHARED?: string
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
  // Server-side enrichment (createFormsWorker `enrichers`) reading a hidden field.
  enrich?: { type: string, cart: string }
}

export interface Manifest {
  version: number
  site: string
  project?: string
  repo?: string
  origins?: string[]
  // `<page>#<form id>` → spec reference.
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

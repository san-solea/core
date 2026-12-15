// Sending accounts of the site and the route of each kind of mail.
//
// Gmail accounts are the Google grants already used by forms: the panel's
// `forms_grants` rows and the `FORMS_GMAIL_CREDENTIALS` secret. The other
// providers (Brevo, SMTP2GO, generic SMTP) live in `mail_accounts`, with the API
// key or password encrypted with FORMS_GRANT_KEY, or in the `MAIL_ACCOUNTS`
// secret. Every account shares one id namespace; a secret entry wins over a
// D1 row with the same id and is read-only in the panel.
//
// Fallback chain (14.32): when the account a kind resolves to cannot send, the
// job moves to the next account of its chain. The chain is MAIL_FALLBACK (ids,
// comma separated) or, by default, the Cloudflare account of the Worker
// (MAIL_CLOUDFLARE = sender address, `send_email` binding MAIL_SEND), then the
// shared accounts of the MAIL_SHARED secret (same shape as MAIL_ACCOUNTS) and
// the MAIL_ACCOUNTS entries marked `"fallback": true`. With a chain,
// FORMS_GMAIL_DEFAULT closes it; without one it stays the last default.
import { FormsError, sha256Hex } from '../forms/http.ts'
import { validAddress } from '../forms/mime.ts'
import { decryptSecret, encryptSecret, googleConfigured, grantKeyConfigured, listGrants } from '../forms/grants.ts'
import type { Env } from '../types.ts'
import { DEFAULT_ROUTE, DRIVE_KIND, isMailKind } from './kinds.ts'

export const ACCOUNT_ID = /^[A-Za-z0-9_.-]{1,64}$/
export const MAIL_PROVIDERS = Object.freeze(['brevo', 'smtp2go', 'smtp', 'resend', 'cloudflare'])
// Providers that send without a stored credential (a Worker binding).
export const SECRETLESS = new Set(['cloudflare'])
export const CLOUDFLARE_ACCOUNT = 'cloudflare'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const LINE = /^[^\r\n\0]*$/

export interface AccountSettings {
  host?: string
  port?: number
  security?: string
  username?: string
}

interface AccountInput {
  id?: unknown
  provider?: unknown
  sender?: unknown
  senderName?: unknown
  sender_name?: unknown
  label?: unknown
  displayName?: unknown
  host?: unknown
  port?: unknown
  security?: unknown
  username?: unknown
  settings?: Partial<Record<keyof AccountSettings, unknown>>
  secret?: unknown
  api_key?: unknown
  apiKey?: unknown
  password?: unknown
  fallback?: unknown
}

interface MailAccountRow {
  id: string
  provider: string
  sender: string
  sender_name: string
  display_name: string
  label: string
  settings: string
  secret_enc: string
  fingerprint: string
  tested_at: number | null
  test_error: string | null
  updated_at: number
}

interface Account {
  id: string
  provider: string
  sender: string
  senderName: string
  label: string
  settings: AccountSettings
  source: 'secret' | 'panel'
}

interface SecretAccount extends Account {
  secret: string
  fallback: boolean
  shared?: boolean
}

interface PublicAccount extends Account {
  displayName: string
  fallback?: boolean
  shared?: boolean
  drive?: boolean | null
  testedAt?: number | null
  testError?: string | null
  updatedAt?: number
}

export type MailRoutes = Record<string, string>

export interface ResolveAccountOptions {
  account?: string
  fallback?: string
  routes?: MailRoutes
}

export interface AccountChoice {
  id: string
  source: 'form' | 'route' | 'variable' | 'default' | 'fallback'
}

function displayName (value: unknown) {
  if (typeof value !== 'string' || value.trim().length > 80 || !LINE.test(value)) throw new FormsError('mail_label_invalid', 400)
  return value.trim()
}

const parseJson = <T extends object>(text: string | undefined): Partial<T> => {
  try {
    const value: unknown = JSON.parse(text || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<T> : {}
  } catch {
    return {}
  }
}

// Validates author/panel input into the stored shape. Throws FormsError (400).
export function normalizeAccount (input: AccountInput, { requireSecret = true } = {}) {
  const fail = (code: string): never => { throw new FormsError(code, 400) }
  const provider = String(input?.provider || '')
  if (!MAIL_PROVIDERS.includes(provider)) fail('mail_provider_invalid')
  const sender = String(input.sender || '').trim().toLowerCase()
  if (!validAddress(sender)) fail('mail_sender_invalid')
  const senderName = String(input.senderName ?? input.sender_name ?? '').trim()
  const label = String(input.label || '').trim()
  if (senderName.length > 80 || !LINE.test(senderName) || label.length > 80 || !LINE.test(label)) fail('mail_label_invalid')
  const settings: AccountSettings = {}
  if (provider === 'smtp') {
    const host = String(input.host || input.settings?.host || '').trim().toLowerCase()
    const port = Number(input.port || input.settings?.port || 587)
    const security = String(input.security || input.settings?.security || (port === 465 ? 'tls' : 'starttls'))
    const username = String(input.username ?? input.settings?.username ?? '').trim()
    if (!/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) fail('mail_host_invalid')
    // Port 25 is blocked for Workers outbound sockets.
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 25) fail('mail_port_invalid')
    if (!['starttls', 'tls'].includes(security)) fail('mail_security_invalid')
    if (!username || username.length > 254 || !LINE.test(username)) fail('mail_username_invalid')
    Object.assign(settings, { host, port, security, username })
  }
  const secret = input.secret ?? input.api_key ?? input.apiKey ?? input.password
  if (secret !== undefined && secret !== null && secret !== '') {
    if (typeof secret !== 'string' || secret.length > 500 || !LINE.test(secret)) fail('mail_secret_invalid')
  } else if (requireSecret && !SECRETLESS.has(provider)) fail('mail_secret_required')
  return { provider, sender, senderName, label, settings, secret: (secret || '') as string }
}

// Who the account is: rotating its key or password keeps the authority; another
// provider, sender, server or user does not (jobs then stay `authority_drift`).
export async function accountFingerprint ({ provider, sender, settings = {} }: { provider: string, sender: string, settings?: AccountSettings }) {
  return (await sha256Hex([provider, sender.toLowerCase(), settings.host || '', settings.username || ''].join('\n'))).slice(0, 32)
}

function secretEntries (accounts: Map<string, SecretAccount>, json: string | undefined, shared: boolean) {
  for (const [id, value] of Object.entries(parseJson<Record<string, AccountInput>>(json))) {
    if (!ACCOUNT_ID.test(id)) continue
    try {
      accounts.set(id, { id, ...normalizeAccount(value!), source: 'secret', fallback: shared || value!.fallback === true, ...(shared ? { shared: true } : {}) })
    } catch {
      console.error('mail_secret_account_invalid', id)
    }
  }
}

// Read-only accounts of the Worker: its Cloudflare sender, the shared ones and
// MAIL_ACCOUNTS (which wins on the same id).
function secretAccounts (env: Env) {
  const accounts = new Map<string, SecretAccount>()
  const sender = String(env.MAIL_CLOUDFLARE || '').trim().toLowerCase()
  if (sender && validAddress(sender)) {
    accounts.set(CLOUDFLARE_ACCOUNT, { id: CLOUDFLARE_ACCOUNT, provider: 'cloudflare', sender, senderName: '', label: '', settings: {}, secret: '', source: 'secret', fallback: true })
  }
  secretEntries(accounts, env.MAIL_SHARED, true)
  secretEntries(accounts, env.MAIL_ACCOUNTS, false)
  return accounts
}

// Ids of the fallback chain, in order (see the header).
export function fallbackIds (env: Env) {
  if (env.MAIL_FALLBACK) return [...new Set(String(env.MAIL_FALLBACK).split(',').map(id => id.trim()).filter(id => ACCOUNT_ID.test(id)))]
  return [...secretAccounts(env).values()].filter(account => account.fallback).map(account => account.id)
}

function gmailSecretRefs (env: Env) {
  const refs = new Map<string, string>()
  for (const [ref, value] of Object.entries(parseJson<Record<string, { account?: unknown }>>(env.FORMS_GMAIL_CREDENTIALS))) {
    if (ACCOUNT_ID.test(ref) && validAddress(value?.account)) refs.set(ref, value.account.toLowerCase())
  }
  return refs
}

// Reads tolerate a database without migration 0006 (nothing configured yet).
async function rows<T> (env: Env, sql: string, ...values: unknown[]): Promise<T[]> {
  if (!env.FORMS_DB) return []
  try {
    return (await env.FORMS_DB.prepare(sql).bind(...values).all<T>()).results
  } catch {
    return []
  }
}

async function panelRow (env: Env, id: string) {
  return (await rows<MailAccountRow>(env, 'SELECT * FROM mail_accounts WHERE id = ?', id))[0] || null
}

async function grantRow (env: Env, id: string) {
  if (!googleConfigured(env)) return null
  return (await rows<{ ref: string, account: string, scopes: string }>(env, 'SELECT ref, account, scopes FROM forms_grants WHERE ref = ?', id))[0] || null
}

const context = (id: string, provider: string, sender: string) => `${id}|${provider}|${sender.toLowerCase()}`

// Provider of an account id, or null when no account has that id.
export async function accountProvider (env: Env, id: string | undefined) {
  if (!id || !ACCOUNT_ID.test(id)) return null
  const secret = secretAccounts(env).get(id)
  if (secret) return secret.provider
  if (gmailSecretRefs(env).has(id)) return 'gmail'
  const row = await panelRow(env, id)
  if (row) return row.provider
  return await grantRow(env, id) ? 'gmail' : null
}

// A non-Gmail account with its secret, or null. `secret` is null when the stored
// value can no longer be decrypted (FORMS_GRANT_KEY rotated).
export async function loadAccount (env: Env, id: string | undefined) {
  if (!id || !ACCOUNT_ID.test(id)) return null
  const secret = secretAccounts(env).get(id)
  if (secret) return { ...secret, fingerprint: await accountFingerprint(secret) }
  if (gmailSecretRefs(env).has(id)) return null
  const row = await panelRow(env, id)
  if (!row) return null
  const settings = parseJson<AccountSettings>(row.settings)
  const value = { id, provider: row.provider, sender: row.sender, senderName: row.sender_name, label: row.label, settings, source: 'panel' as const }
  return {
    ...value,
    secret: grantKeyConfigured(env) ? await decryptSecret(env, row.secret_enc, context(id, row.provider, row.sender)) : null,
    fingerprint: row.fingerprint
  }
}

const publicSettings = (settings: AccountSettings) => settings.host ? { host: settings.host, port: settings.port, security: settings.security, username: settings.username } : {}

// Every account, without secrets, for the panel and the routing table.
export async function listAccounts (env: Env) {
  const list = new Map<string, PublicAccount>()
  for (const account of secretAccounts(env).values()) {
    list.set(account.id, { id: account.id, provider: account.provider, sender: account.sender, senderName: account.senderName, displayName: account.id, label: account.label, settings: publicSettings(account.settings), source: 'secret', ...(account.fallback ? { fallback: true } : {}), ...(account.shared ? { shared: true } : {}) })
  }
  for (const [ref, account] of gmailSecretRefs(env)) {
    if (!list.has(ref)) list.set(ref, { id: ref, provider: 'gmail', sender: account, senderName: '', displayName: ref, label: '', settings: {}, source: 'secret', drive: null })
  }
  for (const row of await rows<Omit<MailAccountRow, 'secret_enc' | 'fingerprint'>>(env, 'SELECT id, provider, display_name, label, sender, sender_name, settings, tested_at, test_error, updated_at FROM mail_accounts ORDER BY id')) {
    if (list.has(row.id)) continue
    list.set(row.id, { id: row.id, provider: row.provider, sender: row.sender, senderName: row.sender_name, displayName: row.display_name, label: row.label, settings: publicSettings(parseJson<AccountSettings>(row.settings)), source: 'panel', testedAt: row.tested_at, testError: row.test_error, updatedAt: row.updated_at })
  }
  if (googleConfigured(env)) {
    for (const grant of await listGrants(env).catch(() => [])) {
      if (list.has(grant.ref)) continue
      list.set(grant.ref, { id: grant.ref, provider: 'gmail', sender: grant.account, senderName: '', displayName: grant.displayName, label: '', settings: {}, source: 'panel', drive: grant.scopes.includes(DRIVE_SCOPE), updatedAt: grant.created_at })
    }
  }
  return [...list.values()]
}

function requireDb (env: Env) {
  if (!env.FORMS_DB) throw new FormsError('forms_unavailable', 503)
  return env.FORMS_DB
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'cuenta'

// Creates or updates a panel account. Leaving the secret empty keeps the stored one.
export async function saveAccount (env: Env, input: AccountInput, now: number) {
  const db = requireDb(env)
  if (!grantKeyConfigured(env)) throw new FormsError('grant_key_missing', 503)
  const id = String(input?.id || '').trim()
  if (id && !ACCOUNT_ID.test(id)) throw new FormsError('mail_account_id_invalid', 400)
  const existing = id ? await panelRow(env, id) : null
  const account = normalizeAccount(input, { requireSecret: !existing })
  const target = id || `${account.provider}-${slug(account.sender.split('@')[0])}-${crypto.randomUUID().slice(0, 8)}`
  const name = displayName(input.displayName ?? existing?.display_name ?? '')
  if (secretAccounts(env).has(target) || gmailSecretRefs(env).has(target)) throw new FormsError('account_in_secret', 409)
  if (await grantRow(env, target)) throw new FormsError('account_exists', 409)
  if (!id && await panelRow(env, target)) throw new FormsError('account_exists', 409)
  let secret: string | null = account.secret
  if (!secret) {
    secret = await decryptSecret(env, existing!.secret_enc, context(target, existing!.provider, existing!.sender))
    if (!secret) throw new FormsError('mail_secret_required', 400)
  }
  const fingerprint = await accountFingerprint(account)
  const encrypted = await encryptSecret(env, secret, context(target, account.provider, account.sender))
  try {
    await db.prepare(
      `INSERT INTO mail_accounts (id, provider, label, sender, sender_name, settings, secret_enc, fingerprint, display_name, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
       ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, label = excluded.label, display_name = excluded.display_name, sender = excluded.sender,
         sender_name = excluded.sender_name, settings = excluded.settings, secret_enc = excluded.secret_enc,
         fingerprint = excluded.fingerprint, updated_at = excluded.updated_at, tested_at = NULL, test_error = NULL`
    ).bind(target, account.provider, account.label, account.sender, account.senderName, JSON.stringify(account.settings), encrypted, fingerprint, name, now).run()
  } catch {
    throw new FormsError('mail_tables_missing', 503)
  }
  await adoptDefault(env, target, now)
  return target
}

export async function renameGmail (env: Env, id: string, name: unknown) {
  const db = requireDb(env)
  if (secretAccounts(env).has(id) || gmailSecretRefs(env).has(id)) throw new FormsError('account_in_secret', 409)
  const result = await db.prepare('UPDATE forms_grants SET display_name = ? WHERE ref = ?').bind(displayName(name), id).run()
  if (!result.meta.changes) throw new FormsError('mail_account_missing', 404)
}

// Removes a panel account (a Gmail one disconnects its grant) and its routes.
export async function deleteAccount (env: Env, id: string) {
  const db = requireDb(env)
  if (!ACCOUNT_ID.test(id)) throw new FormsError('mail_account_id_invalid', 400)
  if (secretAccounts(env).has(id) || gmailSecretRefs(env).has(id)) throw new FormsError('account_in_secret', 409)
  const results = await db.batch([
    db.prepare('DELETE FROM mail_accounts WHERE id = ?').bind(id),
    db.prepare('DELETE FROM forms_grants WHERE ref = ?').bind(id),
    db.prepare('DELETE FROM mail_routes WHERE account = ?').bind(id)
  ])
  return results[0].meta.changes + results[1].meta.changes > 0
}

export async function recordTest (env: Env, id: string, error: string | null, now: number) {
  await env.FORMS_DB?.prepare('UPDATE mail_accounts SET tested_at = ?, test_error = ? WHERE id = ?').bind(now, error || null, id).run().catch(() => {})
}

export async function loadRoutes (env: Env) {
  const routes: MailRoutes = {}
  for (const row of await rows<{ kind: string, account: string }>(env, 'SELECT kind, account FROM mail_routes')) routes[row.kind] = row.account
  return routes
}

// `{ kind: accountId | '' }`; an empty value removes the route.
export async function saveRoutes (env: Env, routes: unknown, now: number) {
  const db = requireDb(env)
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) throw new FormsError('mail_routes_invalid', 400)
  const statements = []
  for (const [kind, account] of Object.entries(routes)) {
    if (kind !== DEFAULT_ROUTE && !isMailKind(kind)) throw new FormsError('mail_kind_invalid', 400)
    if (account === '' || account === null) {
      statements.push(db.prepare('DELETE FROM mail_routes WHERE kind = ?').bind(kind))
      continue
    }
    // Keep the existing RegExp coercion and pass the original value to D1.
    const provider = await accountProvider(env, account as string)
    if (!provider) throw new FormsError('mail_account_missing', 400)
    if (kind === DRIVE_KIND && provider !== 'gmail') throw new FormsError('mail_drive_needs_gmail', 400)
    statements.push(db.prepare('INSERT INTO mail_routes (kind, account, updated_at) VALUES (?, ?, ?) ON CONFLICT (kind) DO UPDATE SET account = excluded.account, updated_at = excluded.updated_at').bind(kind, account, now))
  }
  if (!statements.length) return
  try {
    await db.batch(statements)
  } catch {
    throw new FormsError('mail_tables_missing', 503)
  }
}

// The first account a project configures becomes its default, unless a
// default already exists (a route, or the FORMS_GMAIL_DEFAULT variable).
export async function adoptDefault (env: Env, id: string, now: number) {
  if (env.FORMS_GMAIL_DEFAULT) return
  await env.FORMS_DB?.prepare("INSERT INTO mail_routes (kind, account, updated_at) VALUES ('default', ?, ?) ON CONFLICT (kind) DO NOTHING").bind(id, now).run().catch(() => {})
}

// Account for one kind of mail: an explicit choice (`account`: a form's own
// `form.account`), the kind's route, a Worker variable for that feature
// (`fallback`: COMMERCE_NOTIFY_ACCOUNT), the default route, then the legacy
// FORMS_GMAIL_DEFAULT. Returns { id, source } or null.
export async function resolveAccountId (env: Env, kind: string, options: ResolveAccountOptions = {}) {
  return (await resolveAccountChain(env, kind, options))[0] || null
}

// Every candidate for one kind of mail, in order: the explicit choice (form,
// kind route, feature variable or default route), then the fallback chain and
// FORMS_GMAIL_DEFAULT. Availability is checked by the caller.
export async function resolveAccountChain (env: Env, kind: string, { account = '', fallback = '', routes }: ResolveAccountOptions = {}) {
  routes ||= await loadRoutes(env)
  const chain: AccountChoice[] = []
  const add = (id: string, source: AccountChoice['source']) => { if (id && !chain.some(item => item.id === id)) chain.push({ id, source }) }
  if (account) add(account, 'form')
  else if (routes[kind]) add(routes[kind], 'route')
  else if (fallback) add(fallback, 'variable')
  else if (routes[DEFAULT_ROUTE]) add(routes[DEFAULT_ROUTE], 'default')
  const fallbacks = fallbackIds(env)
  for (const id of fallbacks) add(id, 'fallback')
  // Without a chain FORMS_GMAIL_DEFAULT is only the last default (as before 14.32).
  if (env.FORMS_GMAIL_DEFAULT && (fallbacks.length || !chain.length)) add(env.FORMS_GMAIL_DEFAULT, 'variable')
  return chain
}

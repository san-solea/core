import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CliError } from './project.ts'

// provision.json: what `solea provision` needs beyond the code (no secrets).
export const SETTINGS_FILE = 'provision.json'

export type AnalyticsMode = 'agency' | 'client' | 'none'

export interface NetlifySettings {
  // Netlify site name (<site>.netlify.app); created without Git if missing.
  site: string
  // Netlify team slug for a new site (default: the token's own team).
  team?: string
  // On-demand pages outside /api/ (exact path or ending in /*): also proxied to the Worker.
  proxy?: string[]
}

export interface Settings {
  // Production host (apex or www): the canonical one; the other answers 301.
  domain?: string
  // Other hosts of the zone that answer 301 to `domain` (old subdomains).
  aliases?: string[]
  agency?: {
    // Client name as the agency knows it (Drive files, Cloudflare account).
    project?: string
    // Client mails: access sheet and GA4 read access.
    mails?: string[]
    // Client GitHub users (team `clients`).
    members?: string[]
    // agency: property in the agency's GA4 account (found or created);
    // client: the client's own (never created); none: no analytics.
    analytics?: AnalyticsMode
    driveUrl?: string
  }
  // Optional Netlify mirror of the static site (`solea mirror`).
  netlify?: NetlifySettings
}

export function readSettings (root: string): Settings {
  const file = join(root, SETTINGS_FILE)
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Settings
  } catch (error) {
    throw new CliError(`${SETTINGS_FILE}: JSON no válido (${(error as Error).message})`)
  }
}

export function writeSettings (root: string, settings: Settings) {
  writeFileSync(join(root, SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`)
}

// Agency configuration, outside every project: ~/.config/solea/agency.json or SOLEA_AGENCY.
// A missing section disables its steps. Secrets are file names in `secretsDir`
// (`file` or `file#KEY` for a KEY=value line), never values.
export interface AgencyConfig {
  name: string
  secretsDir: string
  secrets: Partial<Record<'cloudflare' | 'cloudflareTokenManager' | 'gitlab' | 'googleAnalytics' | 'googleAgency' | 'resend' | 'gmailClient', string>>
  github?: { owners: string[], teams: Array<{ slug: string, permission: string, description: string }> }
  gitlab?: { namespace: string }
  ga4?: { account: string, timeZone: string, currency: string }
  drive?: { templates: { md: string, tsv: string }, shareMessage?: string }
  mail?: { sharedId: string, sharedDomain: string }
  // Token of each client's Netlify team: `{site}` is provision.json netlify.site.
  netlify?: { secret: string }
}

const expand = (path: string) => path.replace(/^~(?=\/|$)/, homedir())

export function agencyFile (): string {
  return expand(process.env.SOLEA_AGENCY || '~/.config/solea/agency.json')
}

export function readAgency (): AgencyConfig | null {
  const file = agencyFile()
  if (!existsSync(file)) return null
  const config = JSON.parse(readFileSync(file, 'utf8')) as AgencyConfig
  return { ...config, secretsDir: expand(config.secretsDir || '~/.config/agentes/secrets'), secrets: config.secrets ?? {} }
}

export function hasSecret (agency: AgencyConfig, key: keyof AgencyConfig['secrets']): boolean {
  const ref = agency.secrets[key]
  return Boolean(ref && existsSync(join(agency.secretsDir, ref.split('#')[0])))
}

// Value of an agency secret; read into memory only, never printed.
export function secret (agency: AgencyConfig, key: keyof AgencyConfig['secrets']): string {
  const ref = agency.secrets[key]
  if (!ref) throw new CliError(`agencia: falta secrets.${key} en ${agencyFile()}`)
  return readSecretRef(agency, ref)
}

// `file` (whole file) or `file#KEY` (a KEY=value line) in the agency's secretsDir.
export function readSecretRef (agency: AgencyConfig, ref: string): string {
  const [file, name] = ref.split('#')
  const full = join(agency.secretsDir, file)
  if (!existsSync(full)) throw new CliError(`agencia: falta el archivo de credenciales ${full}`)
  const text = readFileSync(full, 'utf8')
  if (!name) return text.trim()
  const line = text.split('\n').find(l => l.startsWith(`${name}=`))
  if (!line) throw new CliError(`agencia: falta ${name} en ${full}`)
  return line.slice(name.length + 1).trim().replace(/^["']|["']$/g, '')
}

// Transient failures (429, 5xx, dropped connections) are retried with backoff;
// a 5xx or a network error only for idempotent methods (a POST may have applied).
const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE'])
export const retryPolicy = { attempts: 5, baseMs: Number(process.env.SOLEA_HTTP_RETRY_MS ?? 1000) }

export interface HttpOptions {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  ok?: number[]
}

export async function http<T = any> (url: string, { method = 'GET', headers = {}, body, ok = [200, 201, 204] }: HttpOptions = {}): Promise<{ status: number, data: T }> {
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= retryPolicy.attempts - 1
    let response: Response
    try {
      response = await fetch(url, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
    } catch (error) {
      if (last || !IDEMPOTENT.has(method)) throw new CliError(`${method} ${url.split('?')[0]}: ${(error as { cause?: { code?: string } }).cause?.code ?? (error as Error).message}`)
      await sleep(Math.min(retryPolicy.baseMs * 2 ** attempt, 30000))
      continue
    }
    const text = await response.text()
    let data: any = null
    try { data = text ? JSON.parse(text) : null } catch { data = text }
    if (ok.includes(response.status)) return { status: response.status, data }
    if (!last && (response.status === 429 || (response.status >= 500 && IDEMPOTENT.has(method)))) {
      const after = Number(response.headers.get('retry-after'))
      await sleep(after ? Math.min(after * 1000, 60000) : Math.min(retryPolicy.baseMs * 2 ** attempt, 30000))
      continue
    }
    const detail = typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data?.errors ?? data?.error ?? data).slice(0, 300)
    throw Object.assign(new CliError(`${method} ${url.split('?')[0]}: HTTP ${response.status} ${detail}`), { status: response.status })
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

// Access token from a Google authorized_user JSON (refresh token grant).
const googleTokens = new Map<string, string>()
export async function googleToken (agency: AgencyConfig, key: 'googleAnalytics' | 'googleAgency'): Promise<string> {
  const cached = googleTokens.get(key)
  if (cached) return cached
  const saved = JSON.parse(secret(agency, key)) as { refresh_token: string, client_id: string, client_secret: string, token_uri?: string }
  const response = await fetch(saved.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: saved.refresh_token, client_id: saved.client_id, client_secret: saved.client_secret })
  })
  const data = await response.json() as { access_token?: string, error?: string }
  if (!data.access_token) throw new CliError(`Google (${agency.secrets[key]}): ${data.error ?? response.status}; hay que renovar el permiso`)
  googleTokens.set(key, data.access_token)
  return data.access_token
}

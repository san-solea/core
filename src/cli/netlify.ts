import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { editionFromMessage, editionOf } from '../astro/schedule.ts'
import { CliError, FILES, hasBinding, run, setBinding } from './project.ts'
import type { Project } from './project.ts'
import type { Context } from './provision.ts'
import { readSecretRef, readSettings } from './settings.ts'
import type { NetlifySettings } from './settings.ts'

// Optional Netlify mirror (provision.json `netlify`): the same prerendered
// assets on Netlify, with /api/* (and `netlify.proxy` paths) rewritten to
// the project Worker with a signed proxy (src/server/edge/proxy.ts). Ported
// from SanSoul scripts/netlify-mirror.js (14.48.1), same rules:
// - Credits (Netlify Free since 2025: 300 per team and cycle, 15 per production
//   deploy): at most one deploy an hour per site and TEAM_DEPLOYS per team in
//   any 31 days. Teams on the legacy Free plan (no credits) have no limit; the
//   plan is read from the API on every run. A skipped commit is published by
//   the next run or `mirror --catch-up`, which only publishes a commit the
//   Worker already runs.
// - _redirects moves into netlify.toml after the proxy (Netlify applies
//   _redirects first, and a splat there would swallow /api/*).
// - The proxy secret is generated once and never rotated here. On Free it
//   cannot be masked: anyone with access to the Netlify site can read it.

export const NETLIFY_CLI_VERSION = '27.14.2'
// Name kept from SanSoul: the server reads it (src/server/types.ts).
export const SECRET_NAME = 'SANSOUL_PROXY_SECRET'
export const MIN_INTERVAL_MS = 60 * 60 * 1000
export const TEAM_DEPLOYS = 15
export const BUDGET_WINDOW_MS = 31 * 24 * 60 * 60 * 1000
// Netlify refuses proxied requests over 8 MiB: the form caps each file there.
export const MIRROR_FILE_MAX = 8 * 1024 * 1024
const NETLIFY_API = 'https://api.netlify.com/api/v1'
const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'
// Exact paths or a trailing `/*` (on-demand pages outside /api/).
const PROXY_PATH = /^\/[A-Za-z0-9._~\-/]*(?:\/\*)?$/
const SITE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

type Fetch = typeof globalThis.fetch
export interface NetlifySite { id: string, name: string, account_id: string, custom_domain?: string | null, domain_aliases?: string[], published_deploy?: { id: string } | null, built_with_badge_enabled?: boolean, ssl_url?: string, url?: string }
export interface NetlifyDeploy { id?: string, context?: string, state?: string, title?: string, created_at?: string, site_id?: string }
export interface Decision { deploy: boolean, reason: string, throttled?: boolean }

export function validateNetlify (settings: NetlifySettings): NetlifySettings {
  if (!SITE_NAME.test(settings.site ?? '')) throw new CliError(`provision.json netlify.site: nombre de sitio no válido («${settings.site}»)`)
  for (const path of settings.proxy ?? []) {
    if (!PROXY_PATH.test(path) || path.startsWith('/api/')) throw new CliError(`provision.json netlify.proxy: «${path}» debe ser una ruta exacta o terminar en /* (y /api/* ya va al Worker)`)
  }
  return settings
}

export function renderNetlifyToml ({ worker, subdomain, redirects = '', proxy = [] }: { worker: string, subdomain: string, redirects?: string, proxy?: string[] }): string {
  if (!subdomain) throw new CliError('la cuenta de Cloudflare no tiene subdominio workers.dev: el espejo no puede llegar al Worker')
  const base = `https://${worker}.${subdomain}.workers.dev`
  const lines = ['# Generado por `solea mirror` (espejo de Netlify). No editar.']
  for (const [from, to] of [['/api/*', '/api/:splat'] as const, ...proxy.map(path => [path, path.endsWith('/*') ? `${path.slice(0, -1)}:splat` : path] as const)]) {
    lines.push('[[redirects]]', `from = ${JSON.stringify(from)}`, `to = ${JSON.stringify(base + to)}`, 'status = 200', 'force = true', `signed = "${SECRET_NAME}"`, '')
  }
  for (const rule of parseRedirects(redirects)) {
    // Netlify already moves an address to its spelling with the final slash.
    if (rule.from.replace(/\/$/, '') === rule.to.replace(/\/$/, '')) continue
    lines.push('[[redirects]]', `from = ${JSON.stringify(rule.from)}`, `to = ${JSON.stringify(rule.to)}`, `status = ${rule.status}`)
    if (rule.force) lines.push('force = true')
    lines.push('')
  }
  return lines.join('\n').replace(/\n+$/, '\n')
}

// `from to [status][!]` lines; anything else (conditions, query matches) stops the deploy visibly.
export function parseRedirects (text: string): Array<{ from: string, to: string, status: number, force: boolean }> {
  const rules = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const match = /^(\d{3})(!?)$/.exec(parts[2] || '301')
    if (parts.length > 3 || !match) throw new CliError(`_redirects, línea ${index + 1}, no es \`origen destino [estado]\`: ${line}`)
    rules.push({ from: parts[0], to: parts[1], status: Number(match[1]), force: match[2] === '!' })
  }
  return rules
}

// deploys: this site's, newest first; teamDeploys: every site of its team.
// Failed deploys count for the throttle and the budget (they may cost credits);
// unreadable ones (no created_at, listed last) only for the budget.
export function deployDecision ({ deploys, teamDeploys = deploys, sha, credits = true, serving = '', catchUp = false, now = Date.now(), minInterval = MIN_INTERVAL_MS, budget = TEAM_DEPLOYS, window = BUDGET_WINDOW_MS }: {
  deploys: NetlifyDeploy[], teamDeploys?: NetlifyDeploy[], sha: string, credits?: boolean, serving?: string, catchUp?: boolean, now?: number, minInterval?: number, budget?: number, window?: number
}): Decision {
  const production = (list: NetlifyDeploy[]) => list.filter(deploy => deploy.context === 'production')
  const site = production(deploys)
  const newest = site.find(deploy => deploy.state === 'ready')
  // Someone went back to an earlier publication (`--rollback`, or by hand in Netlify): the scheduled
  // recovery respects it, and publishing on purpose replaces it, even with the same commit. The one
  // being served may be too old to be in the list, unless the list has some it could not read.
  const known = deploys.every(deploy => deploy.id) || deploys.some(deploy => deploy.id === serving)
  const wentBack = Boolean(serving && known && newest?.id && newest.id !== serving)
  if (wentBack && catchUp) return { deploy: false, reason: 'Netlify se devolvió a una publicación anterior; la siguiente publicación la sustituye.' }
  const served = wentBack ? undefined : newest
  if (sha && served?.title?.includes(sha)) return { deploy: false, reason: `Netlify ya sirve ${sha.slice(0, 7)}.` }
  if (!credits) return { deploy: true, reason: 'plan antiguo de Netlify: publicar no gasta créditos.' }
  if (site[0]?.created_at) {
    const wait = minInterval - (now - Date.parse(site[0].created_at))
    if (wait > 0) return { deploy: false, reason: `la última publicación en Netlify fue hace menos de una hora; este commit lo publica el siguiente push o la recuperación programada (en ${Math.ceil(wait / 60000)} min o más).`, throttled: true }
  }
  const used = production(teamDeploys).filter(deploy => !deploy.created_at || now - Date.parse(deploy.created_at) < window).length
  if (used >= budget) return { deploy: false, reason: `cupo del equipo de Netlify agotado (${used}/${budget} publicaciones en 31 días); lo reintenta la recuperación programada.`, throttled: true }
  return { deploy: true, reason: `publicación ${used + 1}/${budget} del equipo en 31 días.` }
}

function client (base: string, token: string, fetchImpl: Fetch, label: string) {
  return async <T = any>(method: string, route: string, body?: unknown, { allow404 = false } = {}): Promise<T> => {
    const response = await fetchImpl(`${base}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    if (allow404 && response.status === 404) return null as T
    const data = await response.json().catch(() => ({})) as any
    if (!response.ok || data?.success === false) {
      const reason = data?.message || (data?.errors || []).map((error: { code: number, message: string }) => `${error.code} ${error.message}`).join('; ') || `HTTP ${response.status}`
      throw Object.assign(new CliError(`${label} ${method} ${route.split('?')[0]}: ${reason}`), { status: response.status })
    }
    return data as T
  }
}

export async function findSite (name: string, { token, fetch = globalThis.fetch, create = false, team = '' }: { token: string, fetch?: Fetch, create?: boolean, team?: string }): Promise<NetlifySite | null> {
  const netlify = client(NETLIFY_API, token, fetch, 'Netlify')
  const sites = await netlify<NetlifySite[]>('GET', `/sites?name=${encodeURIComponent(name)}&filter=all&per_page=100`)
  let site = sites.find(item => item.name === name)
  if (!site && create) site = await netlify<NetlifySite>('POST', team ? `/${encodeURIComponent(team)}/sites` : '/sites', { name })
  // Free sites get a «Powered by Netlify» script injected unless this is off.
  if (site && create && site.built_with_badge_enabled !== false) site = await netlify<NetlifySite>('PATCH', `/sites/${site.id}`, { built_with_badge_enabled: false })
  return site ?? null
}

// Netlify answers 500 for the whole list when a single old deploy no longer
// serializes (seen after unlinking a site's Git repo). The list is then read one
// deploy per page: an unreadable one counts for the budget but not for the
// throttle. If none is readable, Netlify is down and the error stays visible.
export async function listDeploys (siteId: string, { token, fetch = globalThis.fetch, max = 100 }: { token: string, fetch?: Fetch, max?: number }): Promise<NetlifyDeploy[]> {
  const netlify = client(NETLIFY_API, token, fetch, 'Netlify')
  const newestFirst = (list: NetlifyDeploy[]) => list.sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''))
  try {
    return newestFirst(await netlify<NetlifyDeploy[]>('GET', `/sites/${siteId}/deploys?per_page=${max}`))
  } catch (error) {
    if (!((error as { status?: number }).status! >= 500)) throw error
    const readable: NetlifyDeploy[] = []
    let unreadable = 0
    let failures = 0
    for (let page = 1; page <= max && failures < 5; page++) {
      try {
        const [item] = await netlify<NetlifyDeploy[]>('GET', `/sites/${siteId}/deploys?per_page=1&page=${page}`)
        if (!item) break
        readable.push(item)
        failures = 0
      } catch (inner) {
        if (!((inner as { status?: number }).status! >= 500)) throw inner
        unreadable++
        failures++
      }
    }
    if (!readable.length) throw error
    console.log(`::warning::Netlify no puede leer ${unreadable} publicación(es) del sitio ${siteId} (HTTP ${(error as { status?: number }).status}); cuentan para el cupo del equipo. Bórralas en Netlify si persisten.`)
    return [...newestFirst(readable), ...Array.from({ length: unreadable }, () => ({ context: 'production', state: 'unreadable', site_id: siteId }))]
  }
}

// Credits are per team: count the deploys of every site the team owns.
export async function listTeamDeploys (site: NetlifySite, { token, fetch = globalThis.fetch }: { token: string, fetch?: Fetch }): Promise<NetlifyDeploy[]> {
  const netlify = client(NETLIFY_API, token, fetch, 'Netlify')
  const sites: NetlifySite[] = []
  for (let page = 1; ; page++) {
    const batch = await netlify<NetlifySite[]>('GET', `/sites?filter=all&per_page=100&page=${page}`)
    sites.push(...batch.filter(item => item.account_id === site.account_id))
    if (batch.length < 100) break
  }
  const deploys: NetlifyDeploy[] = []
  for (const item of sites) deploys.push(...await listDeploys(item.id, { token, fetch }))
  return deploys
}

// Credit-based plans (Free since 2025) charge every production deploy; the
// legacy Free plan (build minutes and bandwidth) does not. Unknown = credits.
export async function teamUsesCredits (site: NetlifySite, { token, fetch = globalThis.fetch }: { token: string, fetch?: Fetch }): Promise<boolean> {
  try {
    const accounts = await client(NETLIFY_API, token, fetch, 'Netlify')<Array<{ id: string, capabilities?: { credit_features?: { included?: boolean } } }>>('GET', '/accounts')
    const account = accounts.find(item => item.id === site.account_id)
    return account?.capabilities?.credit_features?.included !== false
  } catch {
    return true
  }
}

// The Worker asked for this publication because a date arrived (server/publish/schedule.ts). The
// button «Publicar cambios» sends the same event without `scheduled`.
export function askedByDate (env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.GITHUB_EVENT_NAME !== 'repository_dispatch' || !env.GITHUB_EVENT_PATH) return false
  try { return Boolean(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).client_payload?.scheduled) } catch { return false }
}

async function decisionFor (site: NetlifySite, sha: string, token: string, catchUp = false): Promise<Decision> {
  const credits = await teamUsesCredits(site, { token })
  return deployDecision({ deploys: await listDeploys(site.id, { token }), teamDeploys: credits ? await listTeamDeploys(site, { token }) : [], sha, credits, serving: site.published_deploy?.id, catchUp })
}

// `solea deploy --message <sha>` leaves the commit and the edition in the deployment annotation;
// secret changes create deployments of their own and are skipped.
export async function workerDeploymentMessage ({ token, account, worker, fetch = globalThis.fetch }: { token: string, account: string, worker: string, fetch?: Fetch }): Promise<string> {
  const { result } = await client(CLOUDFLARE_API, token, fetch, 'Cloudflare')<{ result?: { deployments?: Array<{ annotations?: Record<string, string> }> } }>('GET', `/accounts/${account}/workers/scripts/${worker}/deployments`)
  const deployment = (result?.deployments ?? []).find(item => item.annotations?.['workers/triggered_by'] !== 'secret')
  return deployment?.annotations?.['workers/message'] ?? ''
}

export async function workersSubdomain ({ token, account, fetch = globalThis.fetch }: { token: string, account: string, fetch?: Fetch }): Promise<string> {
  const { result } = await client(CLOUDFLARE_API, token, fetch, 'Cloudflare')<{ result?: { subdomain?: string } }>('GET', `/accounts/${account}/workers/subdomain`)
  return result?.subdomain ?? ''
}

// In Actions, another queued or running run of this workflow may be deploying
// a newer commit: the catch-up leaves the mirror to it.
export async function otherRunsActive ({ token, repository, runId, fetch = globalThis.fetch }: { token?: string, repository?: string, runId?: string, fetch?: Fetch }): Promise<boolean> {
  if (!token || !repository || !runId) return false
  const github = async (route: string) => {
    const response = await fetch(`https://api.github.com/repos/${repository}${route}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } })
    if (!response.ok) throw new CliError(`GitHub ${route.split('?')[0]}: HTTP ${response.status}`)
    return response.json() as Promise<any>
  }
  const { workflow_id: workflow } = await github(`/actions/runs/${runId}`)
  for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
    const { workflow_runs: runs = [] } = await github(`/actions/workflows/${workflow}/runs?status=${status}&per_page=20`)
    if (runs.some((item: { id: number }) => String(item.id) !== String(runId))) return true
  }
  return false
}

// The Netlify value is the source; the Worker only receives it when it lacks
// the secret or the Netlify value was just created.
export async function syncSecret ({ site, worker, account, netlifyToken, cloudflareToken, fetch = globalThis.fetch, generate = () => randomBytes(32).toString('hex') }: {
  site: NetlifySite, worker: string, account: string, netlifyToken: string, cloudflareToken: string, fetch?: Fetch, generate?: () => string
}): Promise<{ netlifyCreated: boolean, workerUpdated: boolean }> {
  const netlify = client(NETLIFY_API, netlifyToken, fetch, 'Netlify')
  const cloudflare = client(CLOUDFLARE_API, cloudflareToken, fetch, 'Cloudflare')
  const query = `?site_id=${encodeURIComponent(site.id)}`
  const existing = await netlify<{ values?: Array<{ context: string, value: string }> } | null>('GET', `/accounts/${site.account_id}/env/${SECRET_NAME}${query}`, undefined, { allow404: true })
  let value = existing?.values?.find(item => item.context === 'all' || item.context === 'production')?.value ?? ''
  let created = false
  if (!value) {
    value = generate()
    await netlify('POST', `/accounts/${site.account_id}/env${query}`, [{ key: SECRET_NAME, values: [{ value, context: 'all' }] }])
    created = true
  }
  if (value.length < 32) throw new CliError(`${SECRET_NAME} de Netlify tiene menos de 32 caracteres: bórralo en Netlify y repite para generar otro`)
  const { result } = await cloudflare<{ result: Array<{ name: string }> }>('GET', `/accounts/${account}/workers/scripts/${worker}/secrets`)
  const workerHasSecret = result.some(item => item.name === SECRET_NAME)
  if (created || !workerHasSecret) {
    await cloudflare('PUT', `/accounts/${account}/workers/scripts/${worker}/secrets`, { name: SECRET_NAME, text: value, type: 'secret_text' })
  }
  return { netlifyCreated: created, workerUpdated: created || !workerHasSecret }
}

// Static assets of the last build: Cloudflare's build output (Astro 7 +
// @astrojs/cloudflare 15), or dist/client in older adapters.
export function assetsDir (root: string): string {
  for (const dir of [join(root, '.cloudflare', 'output', 'v1', 'workers', 'default', 'assets'), join(root, 'dist', 'client')]) {
    if (existsSync(join(dir, 'index.html'))) return dir
  }
  throw new CliError('no encuentro los archivos compilados (.cloudflare/output/v1/workers/default/assets): compila antes (solea deploy o pnpm run build)')
}

export function stageNetlifyAssets (source: string, destination: string): void {
  const headersFile = join(source, '_headers')
  const redirectsFile = join(source, '_redirects')
  cpSync(source, destination, {
    recursive: true,
    filter: path => path !== headersFile && path !== redirectsFile
  })
  if (!existsSync(headersFile)) return

  // Netlify ignores absolute URL lines and attaches their headers to the previous path.
  let absoluteBlock = false
  const headers = readFileSync(headersFile, 'utf8').split('\n').filter(line => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return true
    if (trimmed.startsWith('/')) absoluteBlock = false
    else if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) absoluteBlock = true
    return !absoluteBlock
  })
  writeFileSync(join(destination, '_headers'), headers.join('\n'))
}

function currentSha (root: string): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  return run('git', ['rev-parse', 'HEAD'], { cwd: root, capture: true, allowFail: true }).stdout.trim()
}

// `solea mirror`: after `solea deploy` in CI, or `--catch-up` from a scheduled job
// outside Actions, where each run would cost at least a minute
// (decides first, builds only when it publishes). Without provision.json
// `netlify` or the NETLIFY_AUTH_TOKEN secret it does nothing.
export async function mirror (project: Project, { catchUp = false } = {}): Promise<void> {
  const settings = readSettings(project.root).netlify
  const token = process.env.NETLIFY_AUTH_TOKEN
  if (!settings || !token) {
    if (settings) console.log('::warning::provision.json tiene netlify pero falta el secreto NETLIFY_AUTH_TOKEN: espejo omitido.')
    return
  }
  validateNetlify(settings)
  const cloudflareToken = process.env.CLOUDFLARE_API_TOKEN
  if (!cloudflareToken) throw new CliError('el espejo necesita CLOUDFLARE_API_TOKEN (el Worker de detrás)')
  if (!project.account) throw new CliError(`${FILES.cloudflare}: falta accountId`)
  const sha = currentSha(project.root)
  const readDeployment = () => workerDeploymentMessage({ token: cloudflareToken, account: project.account, worker: project.name })
  if (catchUp) {
    let liveMessage = ''
    const skip = async (): Promise<string> => {
      liveMessage = await readDeployment()
      if (!sha || !liveMessage.includes(sha)) return `el Worker aún no ejecuta ${sha.slice(0, 7)} (su despliegue falló o sigue en marcha).`
      const liveEdition = editionFromMessage(liveMessage)
      if (await otherRunsActive({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY, runId: process.env.GITHUB_RUN_ID })) return 'hay otra ejecución de este workflow en cola o en marcha.'
      const site = await findSite(settings.site, { token })
      if (!site) return ''
      const decision = await decisionFor(site, [sha, liveEdition?.edition].filter(Boolean).join(' '), token, true)
      return decision.deploy ? '' : decision.reason
    }
    const reason = await skip()
    if (reason) return console.log(`Recuperación del espejo: nada que hacer, ${reason}`)
    const snapshot = editionFromMessage(liveMessage)
    run('pnpm', ['run', 'build'], {
      cwd: project.root,
      // Rebuild an edition that the Worker already accepted, including edits whose SEO notices
      // were warnings in the original publication.
      env: snapshot ? { SOLEA_MIRROR_BUILT: String(snapshot.built), SOLEA_CMS_EDIT: '1' } : {}
    })
    if (await readDeployment() !== liveMessage || editionOf(project.root) !== (snapshot?.edition ?? '')) {
      return console.log('Recuperación del espejo: el resultado compilado ya no coincide con el Worker activo.')
    }
  }

  const dir = assetsDir(project.root)
  const redirectsFile = join(dir, '_redirects')
  const redirects = existsSync(redirectsFile) ? readFileSync(redirectsFile, 'utf8') : ''
  const subdomain = await workersSubdomain({ token: cloudflareToken, account: project.account })
  const toml = renderNetlifyToml({ worker: project.name, subdomain, redirects, proxy: settings.proxy })
  const site = await findSite(settings.site, { token, create: true, team: settings.team })
  if (!site) throw new CliError(`Netlify: no se pudo crear el sitio ${settings.site}`)
  // Before the decision: it costs no credits and repairs a deleted secret even
  // when this commit is already published.
  const secret = await syncSecret({ site, worker: project.name, account: project.account, netlifyToken: token, cloudflareToken })
  console.log(`Secreto del proxy: Netlify ${secret.netlifyCreated ? 'creado' : 'sin cambios'}, Worker ${secret.workerUpdated ? 'actualizado' : 'sin cambios'}.`)
  // With pages that come out or go by date, the same commit is not the same site.
  const edition = editionOf(project.root)
  const version = [sha || 'local', edition].filter(Boolean).join(' ')
  const decision = await decisionFor(site, edition ? version : sha, token, catchUp)
  if (!decision.deploy) {
    // The Worker already has this edition. The mirror can catch up separately when the limit lifts.
    if (decision.throttled && edition && askedByDate()) throw new CliError(`el espejo de Netlify sigue con lo de antes de la última fecha: ${decision.reason}`)
    console.log(`::${decision.throttled ? 'warning' : 'notice'}::Espejo de Netlify omitido: ${decision.reason}`)
    return
  }

  // Isolate Netlify's config and assets from the Cloudflare build.
  // _redirects has already been moved into netlify.toml.
  const staging = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'solea-netlify-'))
  const publishDir = join(staging, 'web')
  try {
    stageNetlifyAssets(dir, publishDir)
    writeFileSync(join(staging, 'netlify.toml'), toml)
    mkdirSync(join(staging, 'no-functions'))
    run('npx', ['--yes', `netlify-cli@${NETLIFY_CLI_VERSION}`, 'deploy', '--prod', '--no-build',
      '--dir', publishDir, '--functions', join(staging, 'no-functions'),
      '--site', site.id, '--message', `sansolea ${version}`], { cwd: staging, env: { NETLIFY_SITE_ID: site.id, NETLIFY_AUTH_TOKEN: token } })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  console.log(`Espejo de Netlify: ${site.ssl_url || site.url} (${decision.reason})`)
}

// The publication to go back to: the newest finished one before the one being served. With
// `previous`, the newest that this package did not publish: the site as it was before migrating.
export function rollbackTarget (deploys: NetlifyDeploy[], served: string, { previous = false } = {}): NetlifyDeploy | null {
  const ready = deploys.filter(deploy => deploy.context === 'production' && deploy.state === 'ready' && deploy.id)
  const at = ready.findIndex(deploy => deploy.id === served)
  if (at < 0) throw new CliError('no se reconoce la publicación que sirve Netlify entre las últimas: elígela a mano en su panel (Deploys → Publish deploy)')
  if (!previous) return ready[at + 1] ?? null
  // Already back: repeating it stays there.
  return ready.slice(at).find(deploy => !deploy.title?.startsWith('sansolea ')) ?? null
}

// `solea mirror --rollback [--previous-site]`: Netlify serves an earlier publication again, in
// seconds, without building or touching DNS. Its own proxy rules come back with it, so the forms of
// the web that was replaced return to its Worker.
export async function rollback (project: Project, { apply = false, previous = false, fetch = globalThis.fetch }: { apply?: boolean, previous?: boolean, fetch?: Fetch } = {}): Promise<void> {
  const settings = readSettings(project.root).netlify
  const token = process.env.NETLIFY_AUTH_TOKEN
  if (!settings) throw new CliError('provision.json no tiene netlify')
  if (!token) throw new CliError('falta NETLIFY_AUTH_TOKEN en el entorno')
  const site = await findSite(settings.site, { token, fetch }) 
  if (!site) throw new CliError(`Netlify: no existe el sitio ${settings.site}`)
  const target = rollbackTarget(await listDeploys(site.id, { token, fetch }), site.published_deploy?.id ?? '', { previous })
  if (!target) throw new CliError(previous ? 'no queda ninguna publicación anterior a Soleá en Netlify' : 'no hay una publicación anterior en Netlify')
  if (target.id === site.published_deploy?.id) return console.log(`Netlify ya sirve la publicación del ${target.created_at ?? ''} «${target.title ?? 'sin mensaje'}».`)
  const label = `${target.created_at ?? ''} «${target.title ?? 'sin mensaje'}»`
  if (!apply) return console.log(`Volvería a servirse la publicación del ${label}. Con --apply se hace.`)
  await client(NETLIFY_API, token, fetch, 'Netlify')('POST', `/sites/${site.id}/deploys/${target.id}/restore`)
  console.log(`Netlify sirve otra vez la publicación del ${label}. La siguiente publicación con \`solea mirror\` la sustituye.`)
}

// ── `solea provision` step ──────────────────────────────────────────────────
// Site, NETLIFY_AUTH_TOKEN as a repository secret, proxy secret on both sides
// (declared in cloudflare.config.ts).
const gh = (args: string[], input?: string) => run('gh', args, { capture: true, allowFail: true, input })

function netlifyToken (ctx: Context, site: string): string {
  if (process.env.NETLIFY_AUTH_TOKEN) return process.env.NETLIFY_AUTH_TOKEN
  const ref = ctx.agency?.netlify?.secret
  if (!ctx.agency || !ref) return ''
  try {
    return readSecretRef(ctx.agency, ref.replaceAll('{site}', site))
  } catch {
    return ''
  }
}

// Whether the domain is one of the project's site: a domain can also be on another site of Netlify
// (the old web, while this one is on trial). Null when there is no token to ask.
export async function ownsDomain (ctx: Context, domain: string, fetch = globalThis.fetch): Promise<boolean | null> {
  const name = ctx.settings.netlify!.site
  const token = netlifyToken(ctx, name)
  if (!token) return null
  const site = await findSite(name, { token, fetch })
  const bare = (host: string) => host.toLowerCase().replace(/^www\./, '')
  return [site?.custom_domain, ...(site?.domain_aliases ?? [])].some(host => host && bare(host) === bare(domain))
}

export async function netlify (ctx: Context) {
  const settings = ctx.settings.netlify
  if (!settings) return ctx.done('sin espejo de Netlify')
  validateNetlify(settings)
  const { project } = ctx
  const token = netlifyToken(ctx, settings.site)
  if (!token) return ctx.need(`Netlify: falta el token del sitio ${settings.site} (NETLIFY_AUTH_TOKEN en el entorno${ctx.agency ? ' o el archivo de agency.json netlify.secret' : ''})`)

  let site = await findSite(settings.site, { token })
  if (!site) {
    if (!ctx.apply) ctx.todo(`crear el sitio de Netlify «${settings.site}» (sin Git)`)
    else { site = await findSite(settings.site, { token, create: true, team: settings.team }); ctx.done(`sitio de Netlify «${settings.site}» creado`) }
  } else ctx.done(`sitio de Netlify ${site.ssl_url || site.url || settings.site}`)
  if (site) ctx.done(await teamUsesCredits(site, { token }) ? 'equipo con créditos: máx. 1 publicación/hora y 15 por equipo en 31 días' : 'equipo en el plan antiguo: publica en cada push')

  const secrets = (JSON.parse(gh(['secret', 'list', '-R', project.repo, '--json', 'name']).stdout || '[]') as Array<{ name: string }>).map(s => s.name)
  if (secrets.includes('NETLIFY_AUTH_TOKEN') && !ctx.rotate) ctx.done('secreto NETLIFY_AUTH_TOKEN')
  else if (!ctx.apply) ctx.todo('guardar el token de Netlify como secreto NETLIFY_AUTH_TOKEN del repositorio')
  else {
    const set = gh(['secret', 'set', 'NETLIFY_AUTH_TOKEN', '-R', project.repo], token)
    if (set.status !== 0) throw new CliError(`gh secret set: ${set.stderr.trim().slice(0, 300)}`)
    ctx.done('secreto NETLIFY_AUTH_TOKEN guardado')
  }

  // The proxy secret: declared so every deploy keeps it; created with the Worker.
  if (!site) ctx.todo(`secreto ${SECRET_NAME} en Netlify y en el Worker (tras crear el sitio)`)
  else if (!ctx.apply) ctx.todo(`comprobar el secreto ${SECRET_NAME} en Netlify y en el Worker`)
  else {
    const cloudflareToken = process.env.CLOUDFLARE_API_TOKEN
    if (!cloudflareToken) throw new CliError('falta CLOUDFLARE_API_TOKEN en el entorno')
    try {
      const result = await syncSecret({ site, worker: project.name, account: project.account, netlifyToken: token, cloudflareToken })
      ctx.done(`secreto ${SECRET_NAME}: Netlify ${result.netlifyCreated ? 'creado' : 'sin cambios'}, Worker ${result.workerUpdated ? 'actualizado' : 'sin cambios'}`)
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error
      return ctx.todo(`${SECRET_NAME}: el Worker ${project.name} aún no existe; repetir tras el primer despliegue`)
    }
  }
  if (hasBinding(project.root, SECRET_NAME)) ctx.done(`${SECRET_NAME} declarado en ${FILES.cloudflare}`)
  else if (!ctx.apply || !site) ctx.todo(`declarar ${SECRET_NAME} en ${FILES.cloudflare}`)
  else {
    setBinding(project.root, SECRET_NAME, 'bindings.secret()', 'Firma del espejo de Netlify (proxy de /api/*). Lo crea `solea provision`.')
    ctx.done(`${SECRET_NAME} declarado en ${FILES.cloudflare}`)
  }
}

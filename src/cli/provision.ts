import { checkBases, cloudflare, CliError, d1Pattern, FILES, LOCAL_D1, LOCAL_SHOP_D1, readProject, run, setValue, SHOP_DB } from './project.ts'
import type { Project } from './project.ts'
import { migrate } from './commands.ts'
import { drive, ga4, gitlab, gmail, gsc, sharedMail, team } from './agency.ts'
import { mail } from './mail.ts'
import { netlify, validateNetlify } from './netlify.ts'
import { production } from './production.ts'
import { readAgency, readSettings, secret, SETTINGS_FILE, writeSettings } from './settings.ts'
import type { AgencyConfig, AnalyticsMode, Settings } from './settings.ts'

// Permissions of the CI token (same base as SanSoul's `ci-token` step).
export const CI_PERMISSIONS = [
  'e086da7e2179491d91ee5f35b3ca210a', // Workers Scripts Write
  '09b2857d1c31407795e75e3fed8617a1', // D1 Write
  'f7f0eda5697f475c90846e879bab8666', // Workers KV Storage Write
  'c1fde68c7bcc44588cbb6ddbc16d6480' // Account Settings Read
]

export interface ProvisionOptions {
  apply?: boolean
  account?: string
  // Token able to create account API tokens; defaults to CLOUDFLARE_API_TOKEN.
  tokenManager?: string
  // Own domain on the Worker, 301s and DNS records (approval: it touches DNS).
  production?: boolean
  // Agency steps (~/.config/solea/agency.json).
  agency?: boolean
  rotate?: boolean
  // Cloudflare verification mails to the form recipients (mail to the client).
  verifyMails?: boolean
  only?: string[]
  // Saved in provision.json with --apply.
  domain?: string
  aliases?: string[]
  project?: string
  mails?: string[]
  members?: string[]
  analytics?: string
  // Netlify mirror site name.
  netlify?: string
}

export interface Context {
  project: Project
  settings: Settings
  agency: AgencyConfig | null
  // Production host: provision.json `domain`, else the site's when it is not workers.dev.
  domain: string
  apply: boolean
  production: boolean
  rotate: boolean
  verifyMails: boolean
  todos: number
  manual: string[]
  settingsChanged?: boolean
  zoneId?: string
  domainLive?: boolean
  ga4Property?: string
  done: (item: string) => void
  todo: (item: string) => void
  warn: (item: string) => void
  // For a person: approval, a browser, a reply from the client.
  need: (item: string) => void
}

const gh = (args: string[], input?: string) => run('gh', args, { capture: true, allowFail: true, input })
const git = (project: Project, args: string[], allowFail = false) => run('git', args, { cwd: project.root, capture: true, allowFail })

async function account (ctx: Context) {
  const { project } = ctx
  if (!project.account) throw new CliError(`${FILES.cloudflare}: falta accountId (o pasa --account ID)`)
  const found = await cloudflare<{ name: string }>(`/accounts/${project.account}`)
  ctx.done(`cuenta de Cloudflare «${found.name}»`)
}

async function subdomain (ctx: Context) {
  const { project } = ctx
  let sub = (await cloudflare<{ subdomain?: string }>(`/accounts/${project.account}/workers/subdomain`).catch(() => null))?.subdomain
  if (!sub) {
    // The account's subdomain is the brand (the GitHub organization), like `<worker>.<brand>.workers.dev`.
    const wanted = project.repo.split('/')[0]?.toLowerCase() || project.name
    if (!ctx.production) return ctx.need(`Registrar workers.dev «${wanted}» con --production --apply`)
    if (!ctx.apply) return ctx.todo(`registrar el subdominio workers.dev «${wanted}»`)
    sub = (await cloudflare<{ subdomain: string }>(`/accounts/${project.account}/workers/subdomain`, { method: 'PUT', body: { subdomain: wanted } })).subdomain
  }
  const url = `https://${project.name}.${sub}.workers.dev/`
  // Only a workers.dev site follows the account; a custom domain is the project's decision.
  if (new URL(project.site).host.endsWith('.workers.dev') && project.site !== url) {
    if (!ctx.apply) return ctx.todo(`site → ${url}`)
    const host = new URL(url).host
    setValue(project.root, FILES.astro, /\bsite:\s*'([^']+)'/, url)
    setValue(project.root, FILES.forms, /\bsite:\s*'([^']+)'/, host)
    setValue(project.root, FILES.cms, /^site_url:\s*(\S+)/m, url)
    project.site = url
  }
  ctx.done(`site ${url}`)
}

async function database (ctx: Context) {
  const { project } = ctx
  checkBases(project)
  const d1 = await base(ctx, project.name, project.d1Binding, project.d1, LOCAL_D1)
  if (d1) project.d1 = d1
  if (project.shopD1 === undefined) return
  const shop = await base(ctx, `${project.name}-tienda`, SHOP_DB, project.shopD1, LOCAL_SHOP_D1)
  if (shop) project.shopD1 = shop
}

// One base of the site: its ID, or nothing while it is only planned.
async function base (ctx: Context, name: string, binding: string, current: string, placeholder: string): Promise<string | undefined> {
  const { project } = ctx
  if (current && current !== placeholder) {
    ctx.done(`D1 ${current}`)
    return current
  }
  // The search also returns names that only contain this one («web» finds «web-tienda»).
  const found = await cloudflare<Array<{ uuid: string, name: string }>>(`/accounts/${project.account}/d1/database?name=${encodeURIComponent(name)}`)
  let id = found.find(item => item.name === name)?.uuid ?? ''
  if (!ctx.apply) {
    ctx.todo(id ? `poner el ID de la D1 «${name}» (ya existe) en ${FILES.cloudflare}` : `crear la D1 «${name}» y poner su ID en ${FILES.cloudflare}`)
    return undefined
  }
  if (!id) id = (await cloudflare<{ uuid: string }>(`/accounts/${project.account}/d1/database`, { method: 'POST', body: { name } })).uuid
  setValue(project.root, FILES.cloudflare, d1Pattern(binding), id)
  ctx.done(`D1 «${name}» ${id}`)
  return id
}

async function migrations (ctx: Context) {
  if (ctx.project.d1 === LOCAL_D1 || ctx.project.shopD1 === LOCAL_SHOP_D1) return ctx.todo('migraciones D1 (tras crear la D1)')
  if (!ctx.apply) return ctx.todo('aplicar las migraciones D1 pendientes')
  await migrate(ctx.project)
  ctx.done('migraciones D1 al día')
}

function repository (ctx: Context) {
  const { project } = ctx
  if (!project.repo) throw new CliError(`${FILES.forms}: falta repo ('org/nombre')`)
  const exists = gh(['repo', 'view', project.repo, '--json', 'name']).status === 0
  if (!exists) {
    if (!ctx.apply) return ctx.todo(`crear el repositorio privado ${project.repo}`)
    const created = gh(['repo', 'create', project.repo, '--private', '--disable-wiki'])
    if (created.status !== 0) throw new CliError(`gh repo create: ${created.stderr.trim().slice(0, 300)}`)
  }
  const url = `https://github.com/${project.repo}.git`
  const origin = git(project, ['remote', 'get-url', 'origin'], true)
  if (origin.status !== 0) {
    if (!ctx.apply) return ctx.todo(`remoto origin → ${url}`)
    git(project, ['remote', 'add', 'origin', url])
  }
  ctx.done(`repositorio ${project.repo}`)
}

async function ciToken (ctx: Context, manager: string | undefined) {
  const { project } = ctx
  const listed = gh(['secret', 'list', '-R', project.repo, '--json', 'name'])
  const stored = listed.status === 0 && (JSON.parse(listed.stdout || '[]') as Array<{ name: string }>).some(s => s.name === 'CLOUDFLARE_API_TOKEN')
  const name = `CI ${project.repo}`
  if (stored && !ctx.rotate) return ctx.done('secreto CLOUDFLARE_API_TOKEN')
  if (!ctx.apply) return ctx.todo(`${stored ? 'rotar' : 'crear'} el token de Cloudflare «${name}» y guardarlo como secreto CLOUDFLARE_API_TOKEN`)
  const base = `/accounts/${project.account}/tokens`
  // With --rotate the old tokens go only after the new secret is stored.
  const previous = stored ? (await cloudflare<Array<{ id: string, name: string }>>(`${base}?per_page=100`, { token: manager })).filter(t => t.name === name) : []
  const created = await cloudflare<{ id: string, value: string }>(base, {
    method: 'POST',
    token: manager,
    body: {
      name,
      policies: [{ effect: 'allow', resources: { [`com.cloudflare.api.account.${project.account}`]: '*' }, permission_groups: CI_PERMISSIONS.map(id => ({ id })) }]
    }
  })
  // The value only travels from the API response to `gh secret set` stdin.
  const set = gh(['secret', 'set', 'CLOUDFLARE_API_TOKEN', '-R', project.repo], created.value)
  if (set.status !== 0) {
    await cloudflare(`${base}/${created.id}`, { method: 'DELETE', token: manager })
    throw new CliError(`gh secret set: ${set.stderr.trim().slice(0, 300)}; token borrado`)
  }
  for (const old of previous) await cloudflare(`${base}/${old.id}`, { method: 'DELETE', token: manager })
  ctx.done(`token «${name}» guardado como CLOUDFLARE_API_TOKEN${previous.length ? ` (${previous.length} anterior(es) borrado(s))` : ''}`)
}

const MODES: AnalyticsMode[] = ['agency', 'client', 'none']

// Flags given now (saved in provision.json with --apply) over the saved ones.
export function mergeSettings (saved: Settings, options: ProvisionOptions): Settings {
  const settings: Settings = structuredClone(saved)
  if (options.domain) settings.domain = options.domain.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (options.aliases?.length) settings.aliases = [...new Set([...(settings.aliases ?? []), ...options.aliases.map(a => a.toLowerCase())])]
  const agency = { ...settings.agency }
  if (options.project) agency.project = options.project.trim()
  if (options.mails) agency.mails = options.mails
  if (options.members) agency.members = options.members.map(m => m.replace(/^@/, ''))
  if (options.analytics) {
    if (!MODES.includes(options.analytics as AnalyticsMode)) throw new CliError(`--analytics: ${MODES.join(', ')}`)
    agency.analytics = options.analytics as AnalyticsMode
  }
  if (Object.keys(agency).length) settings.agency = agency
  if (options.netlify) settings.netlify = validateNetlify({ ...settings.netlify, site: options.netlify.trim().toLowerCase().replace(/\.netlify\.app$/, '') })
  return settings
}

export function productionHost (settings: Settings, site: string): string {
  if (settings.domain) return settings.domain
  try {
    const host = new URL(site).host
    return host.endsWith('.workers.dev') ? '' : host
  } catch {
    return ''
  }
}

export async function provision (root: string, options: ProvisionOptions = {}): Promise<{ todos: number, manual: string[] }> {
  if (options.apply) {
    const status = run('git', ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'], { cwd: root, capture: true })
    if (status.stdout.trim()) throw new CliError('árbol de trabajo sucio: revisa y guarda los cambios antes de ejecutar --apply')
  }
  const project = readProject(root)
  if (options.account) project.account = options.account
  const saved = readSettings(root)
  const settings = mergeSettings(saved, options)
  const agency = options.agency ? readAgency() : null
  if (options.agency && !agency) throw new CliError('--agency necesita ~/.config/solea/agency.json (o SOLEA_AGENCY)')
  // The agency's credentials stand in for the environment (read into memory only).
  let manager = options.tokenManager
  if (agency) {
    if (!process.env.CLOUDFLARE_API_TOKEN && agency.secrets.cloudflare) process.env.CLOUDFLARE_API_TOKEN = secret(agency, 'cloudflare')
    if (!manager && agency.secrets.cloudflareTokenManager) manager = secret(agency, 'cloudflareTokenManager')
  }
  const ctx: Context = {
    project,
    settings,
    agency,
    domain: productionHost(settings, project.site),
    apply: Boolean(options.apply),
    production: Boolean(options.production),
    rotate: Boolean(options.rotate),
    verifyMails: Boolean(options.verifyMails),
    todos: 0,
    manual: [],
    settingsChanged: JSON.stringify(saved) !== JSON.stringify(settings),
    done: item => console.log(`  ✓ ${item}`),
    todo: item => { ctx.todos++; console.log(`  + ${item}`) },
    warn: item => console.log(`  ! ${item}`),
    need: item => { ctx.manual.push(item) }
  }
  const mode = options.apply ? 'EJECUCIÓN' : 'PLAN (sin cambios; --apply para ejecutar)'
  console.log(`\nsolea provision · ${project.name}${ctx.domain ? ` · ${ctx.domain}` : ''} · ${mode}${ctx.production ? ' · PRODUCCIÓN' : ''}${agency ? ` · agencia ${agency.name}` : ''}`)
  const steps: Array<[string, string, () => unknown]> = [
    ['cloudflare', 'Cloudflare', () => account(ctx)],
    ['workers-dev', 'workers.dev', () => subdomain(ctx)],
    ['d1', 'D1', () => database(ctx)],
    ['migrations', 'Migraciones', () => migrations(ctx)],
    ['github', 'GitHub', () => repository(ctx)],
    ['ci-token', 'Token de CI', () => ciToken(ctx, manager)],
    ['production', 'Dominio propio', () => production(ctx)],
    ['mail', 'Correo de Cloudflare', () => mail(ctx, manager)],
    ['netlify', 'Espejo de Netlify', () => netlify(ctx)]
  ]
  if (agency) {
    steps.push(
      ['team', 'Permisos en la organización', () => team(ctx)],
      ['gitlab', 'Copia en GitLab', () => gitlab(ctx)],
      ['ga4', 'Analítica', () => ga4(ctx)],
      ['gsc', 'Search Console', () => gsc(ctx)],
      ['drive', 'Drive (notas y accesos)', () => drive(ctx)],
      ['gmail', 'Conectar Gmail', () => gmail(ctx)],
      ['shared-mail', 'Correo de respaldo', () => sharedMail(ctx)]
    )
  }
  const only = options.only?.length ? options.only : null
  const unknown = (only ?? []).filter(id => !steps.some(([key]) => key === id))
  if (unknown.length) throw new CliError(`pasos desconocidos: ${unknown.join(', ')} (hay: ${steps.map(([id]) => id).join(', ')})`)
  if (options.apply && options.account) setValue(root, FILES.cloudflare, /\baccountId:\s*'([^']*)'/, options.account)
  const failed: string[] = []
  for (const [id, title, step] of steps) {
    if (only && !only.includes(id)) continue
    console.log(`\n▸ ${title}`)
    try {
      await step()
    } catch (error) {
      // Core steps depend on each other; an agency step failing leaves the rest.
      if (!agency || steps.findIndex(([key]) => key === id) < steps.findIndex(([key]) => key === 'team')) throw error
      failed.push(id)
      console.log(`  ✗ ${(error as Error).message}`)
    }
  }
  if (ctx.settingsChanged) {
    if (ctx.apply) { writeSettings(root, ctx.settings); console.log(`\n  ✓ ${SETTINGS_FILE} guardado`) } else ctx.todo(`guardar ${SETTINGS_FILE}`)
  }
  // Applying may write IDs and URLs into the sources; the next --apply needs them committed.
  if (ctx.apply && run('git', ['status', '--porcelain'], { cwd: root, capture: true, allowFail: true }).stdout.trim()) {
    ctx.need('Revisar y confirmar en Git los archivos que acaba de cambiar provision antes de repetir --apply')
  }
  const owner = project.repo.split('/')[0]
  ctx.need(`Si la organización ${owner} restringe las aplicaciones OAuth de GitHub, aprobar la del relay de Sveltia (si no, /admin/ no puede guardar).`)
  if (!agency) ctx.need('Remitente de los formularios: Cloudflare Email Sending (dominio en esta cuenta) o una cuenta en /admin/mail/. Sin él, los envíos se guardan en D1 y se ven en /admin/forms/.')
  console.log('\nA mano:')
  for (const item of ctx.manual) console.log(`  [ ] ${item}`)
  const summary = ctx.todos ? `${ctx.todos} acción(es) ${ctx.apply ? 'pendientes' : 'por ejecutar con --apply'}.` : 'Todo al día.'
  console.log(`\n${failed.length ? `Fallaron: ${failed.join(', ')}. ` : ''}${summary} Repetir es seguro.`)
  if (failed.length) ctx.todos += failed.length
  return { todos: ctx.todos, manual: ctx.manual }
}

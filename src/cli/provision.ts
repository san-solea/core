import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cloudflare, CliError, FILES, LOCAL_D1, readProject, run, setValue } from './project.ts'
import type { Project } from './project.ts'
import { migrate } from './commands.ts'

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
}

interface Context {
  project: Project
  apply: boolean
  todos: number
  manual: string[]
  done: (item: string) => void
  todo: (item: string) => void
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
  if (project.d1 && project.d1 !== LOCAL_D1) return ctx.done(`D1 ${project.d1}`)
  const [found] = await cloudflare<Array<{ uuid: string, name: string }>>(`/accounts/${project.account}/d1/database?name=${encodeURIComponent(project.name)}`)
  let id = found?.name === project.name ? found.uuid : ''
  if (!id) {
    if (!ctx.apply) return ctx.todo(`crear la D1 «${project.name}» y poner su ID en ${FILES.cloudflare}`)
    id = (await cloudflare<{ uuid: string }>(`/accounts/${project.account}/d1/database`, { method: 'POST', body: { name: project.name } })).uuid
  } else if (!ctx.apply) {
    return ctx.todo(`poner el ID de la D1 «${project.name}» (ya existe) en ${FILES.cloudflare}`)
  }
  setValue(project.root, FILES.cloudflare, /bindings\.d1\(\{[^}]*\bid:\s*'([^']*)'/, id)
  project.d1 = id
  ctx.done(`D1 «${project.name}» ${id}`)
}

function migrations (ctx: Context) {
  if (ctx.project.d1 === LOCAL_D1) return ctx.todo('migraciones D1 (tras crear la D1)')
  if (!ctx.apply) return ctx.todo('aplicar las migraciones D1 pendientes')
  migrate(ctx.project)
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
  if (stored) return ctx.done('secreto CLOUDFLARE_API_TOKEN')
  const name = `CI ${project.repo}`
  if (!ctx.apply) return ctx.todo(`crear el token de Cloudflare «${name}» y guardarlo como secreto CLOUDFLARE_API_TOKEN`)
  const base = `/accounts/${project.account}/tokens`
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
  ctx.done(`token «${name}» guardado como CLOUDFLARE_API_TOKEN`)
}

function publish (ctx: Context) {
  const { project } = ctx
  // The CI installs with --frozen-lockfile.
  if (!existsSync(join(project.root, 'pnpm-lock.yaml'))) throw new CliError('falta pnpm-lock.yaml: ejecuta pnpm install antes de publicar')
  const dirty = git(project, ['status', '--porcelain']).stdout.trim()
  const hasCommits = git(project, ['rev-parse', '--verify', 'HEAD'], true).status === 0
  const unpushed = !hasCommits || git(project, ['rev-list', '--count', '@{u}..'], true).stdout.trim() !== '0'
  if (!dirty && !unpushed) return ctx.done('nada que publicar')
  if (!ctx.apply) return ctx.todo('commit y push a main (el CI despliega)')
  if (dirty) {
    git(project, ['add', '-A'])
    git(project, ['commit', '--quiet', '-m', hasCommits ? 'solea provision: configuración de Cloudflare' : 'Proyecto nuevo con sansolea'])
  }
  git(project, ['push', '--quiet', '-u', 'origin', 'main'])
  ctx.done(`publicado en ${project.repo}: el CI despliega en ${project.site}`)
}

export async function provision (root: string, options: ProvisionOptions = {}): Promise<{ todos: number, manual: string[] }> {
  if (options.account) setValue(root, FILES.cloudflare, /\baccountId:\s*'([^']*)'/, options.account)
  const project = readProject(root)
  const ctx: Context = {
    project,
    apply: Boolean(options.apply),
    todos: 0,
    manual: [],
    done: item => console.log(`  ✓ ${item}`),
    todo: item => { ctx.todos++; console.log(`  + ${item}`) }
  }
  console.log(`\nsolea provision · ${project.name} · ${options.apply ? 'EJECUCIÓN' : 'PLAN (sin cambios; --apply para ejecutar)'}`)
  const steps: Array<[string, () => unknown]> = [
    ['Cloudflare', () => account(ctx)],
    ['workers.dev', () => subdomain(ctx)],
    ['D1', () => database(ctx)],
    ['Migraciones', () => migrations(ctx)],
    ['GitHub', () => repository(ctx)],
    ['Token de CI', () => ciToken(ctx, options.tokenManager)],
    ['Publicación', () => publish(ctx)]
  ]
  for (const [title, step] of steps) {
    console.log(`\n▸ ${title}`)
    await step()
  }
  const owner = project.repo.split('/')[0]
  ctx.manual.push(`Si la organización ${owner} restringe las aplicaciones OAuth de GitHub, aprobar la del relay de Sveltia (si no, /admin/ no puede guardar).`)
  ctx.manual.push('Remitente de los formularios: Cloudflare Email Sending (dominio en esta cuenta) o una cuenta en /admin/mail/. Sin él, los envíos se guardan en D1 y se ven en /admin/forms/.')
  console.log('\nA mano:')
  for (const item of ctx.manual) console.log(`  [ ] ${item}`)
  console.log(`\n${ctx.todos ? `${ctx.todos} acción(es) ${ctx.apply ? 'pendientes' : 'por ejecutar con --apply'}.` : 'Todo al día.'} Repetir es seguro.`)
  return { todos: ctx.todos, manual: ctx.manual }
}

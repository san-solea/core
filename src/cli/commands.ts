import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { editionAnnotation, readEdition } from '../astro/schedule.ts'
import { checkBases, cloudflare, CliError, LOCAL_D1, LOCAL_SHOP_D1, MIGRATIONS_DIR, PACKAGE_MIGRATIONS_TABLE, PACKAGE_ROOT, PACKAGE_VERSION, readProject, run, SHOP_MIGRATIONS_DIR, SHOP_MIGRATIONS_TABLE } from './project.ts'
import type { Project } from './project.ts'
import { isCi, isCmsEdit, openReport, step } from './publish/report.ts'
import { checkPublishedForms } from './publish/forms.ts'
import { shopBase } from './shop-base.ts'
import { fromSansoul, toSansoul } from './shop-move.ts'
import { copyTemplate, planUpdate } from './template.ts'

export const randomKey = (): string => randomBytes(32).toString('base64')

// Worker, D1 and package names: lowercase letters, digits and hyphens.
export function slug (value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 54)
}

export interface CreateOptions {
  dir: string
  title?: string
  email?: string
  repo?: string
  account?: string
  site?: string
  name?: string
  install?: boolean
  git?: boolean
  today?: string
}

export function create (options: CreateOptions): Project {
  const root = resolve(options.dir)
  if (existsSync(root) && readdirSync(root).length) throw new CliError(`${options.dir} existe y no está vacía`)
  const name = slug(options.name ?? basename(root))
  if (!name) throw new CliError('nombre de proyecto no válido: usa --name')
  if (!options.email) throw new CliError('falta --email (destinatario del formulario de contacto)')
  const site = new URL(options.site ?? `https://${name}.workers.dev`)
  const today = options.today ?? new Date().toISOString().slice(0, 10)
  copyTemplate(root, {
    name,
    title: options.title ?? name,
    email: options.email,
    repo: options.repo ?? '',
    account: options.account ?? '',
    site: site.href,
    host: site.host,
    d1: LOCAL_D1,
    date: today,
    version: PACKAGE_VERSION
  })
  // Local secret for `astro dev`/`preview` (never committed; production gets its own).
  writeFileSync(join(root, '.dev.vars'), `FORMS_GRANT_KEY=${randomKey()}\n`, { mode: 0o600 })
  if (options.git !== false) run('git', ['init', '--quiet', '--initial-branch=main'], { cwd: root })
  if (options.install !== false) run('pnpm', ['install'], { cwd: root })
  return readProject(root)
}

function accountEnv (project: Project): Record<string, string> {
  return project.account ? { CLOUDFLARE_ACCOUNT_ID: project.account } : {}
}

// Package migrations first (their own table, so names never collide), then the project's.
// In the CI the output is kept, to send its end to whoever maintains the site; by hand, the terminal
// is the command's own.
async function cf (args: string[], options: { cwd: string, env?: Record<string, string | undefined> }): Promise<void> {
  if (isCi()) await step(args, options, 'cf')
  else run('cf', args, options)
}

export async function migrate (project: Project, { local = false } = {}): Promise<void> {
  if (!project.d1) throw new CliError('cloudflare.config.ts: no encuentro el binding D1 con `id`')
  checkBases(project)
  if (!local && (project.d1 === LOCAL_D1 || project.shopD1 === LOCAL_SHOP_D1)) throw new CliError('la D1 aún no existe en Cloudflare: ejecuta `solea provision --apply`')
  const flags = local ? ['--local'] : []
  const env = accountEnv(project)
  await cf(['d1', 'migrations', 'apply', project.d1, '--dir', relative(project.root, MIGRATIONS_DIR), '--table', PACKAGE_MIGRATIONS_TABLE, ...flags], { cwd: project.root, env })
  const own = join(project.root, 'db', 'migrations')
  if (existsSync(own) && readdirSync(own).some(file => file.endsWith('.sql'))) {
    await cf(['d1', 'migrations', 'apply', project.d1, '--dir', 'db/migrations', ...flags], { cwd: project.root, env })
  }
  if (project.shopD1) await migrateShop(project, flags)
}

const migrateShop = (project: Project, flags: string[] = []) => cf(['d1', 'migrations', 'apply', project.shopD1!, '--dir', relative(project.root, SHOP_MIGRATIONS_DIR), '--table', SHOP_MIGRATIONS_TABLE, ...flags], { cwd: project.root, env: accountEnv(project) })

// The base of a shop passes from SanSoul to this engine, or back. Always the one in Cloudflare.
export async function moveShop (project: Project, to: 'solea' | 'sansoul', { check = false }: { check?: boolean } = {}): Promise<void> {
  checkBases(project)
  const base = shopBase(project)
  const notes = to === 'solea' ? await fromSansoul(base, () => migrateShop(project), { check }) : await toSansoul(base, { check })
  console.log([...notes, check ? 'Sin cambios: solo se ha comprobado.' : to === 'solea' ? 'La base queda para Soleá.' : 'La base queda para SanSoul: Soleá no debe volver a escribir en ella hasta repetir --desde-sansoul.'].join('\n'))
}

// Secrets `solea deploy` can create on the first deploy; any other must be set by hand.
const GENERATED_SECRETS: Record<string, () => string> = { FORMS_GRANT_KEY: randomKey, COMMERCE_RATE_LIMIT_SALT: randomKey }

async function workerExists (project: Project): Promise<boolean> {
  if (!project.account) throw new CliError('cloudflare.config.ts: falta accountId')
  try {
    await cloudflare(`/accounts/${project.account}/workers/scripts/${project.name}/settings`)
    return true
  } catch (error) {
    if ((error as { status?: number }).status === 404) return false
    throw error
  }
}

export async function deploy (project: Project, options: { message?: string, skipCheck?: boolean, deferFormsCheck?: boolean } = {}): Promise<void> {
  const report = openReport(project)
  let stage = 'check'
  try {
    await report.building()
    await publish(project, options, report.auditFile, name => { stage = name })
    await report.published()
    if (!options.deferFormsCheck) {
      try {
        await checkPublishedForms(project.site)
        console.log('Formularios: el dominio público llega al Worker.')
      } catch (error) {
        console.warn(`::warning::Formularios tras publicar: ${(error as Error).message}`)
      }
    }
  } catch (error) {
    await report.failed(stage, error)
    throw error
  } finally {
    report.close()
  }
}

async function publish (project: Project, { message = '', skipCheck = false }: { message?: string, skipCheck?: boolean }, auditFile: string, enter: (stage: string) => void): Promise<void> {
  checkBases(project)
  if (!skipCheck) await step(['run', 'check'], { cwd: project.root })
  enter('build')
  await step(['run', 'build'], { cwd: project.root, env: { SOLEA_CMS_EDIT: isCmsEdit(project.root) ? '1' : '', SOLEA_REPORT: auditFile } })
  enter('migrate')
  await migrate(project)
  enter('deploy')
  const edition = readEdition(project.root)
  const annotation = [message, edition && editionAnnotation(edition)].filter(Boolean).join(' ')
  const args = ['deploy', '--prebuilt', ...(annotation ? ['--message', annotation] : [])]
  const env = accountEnv(project)
  if (!project.secrets.length || await workerExists(project)) {
    await cf(args, { cwd: project.root, env })
    return
  }
  // First deploy: declared secrets must travel with it (they persist afterwards).
  const manual = project.secrets.filter(name => !GENERATED_SECRETS[name] && !process.env[name])
  if (manual.length) throw new CliError(`primer despliegue: define ${manual.join(', ')} en el entorno`)
  const dir = mkdtempSync(join(tmpdir(), 'solea-'))
  const file = join(dir, 'secrets.env')
  try {
    writeFileSync(file, project.secrets.map(name => `${name}=${process.env[name] ?? GENERATED_SECRETS[name]()}`).join('\n') + '\n', { mode: 0o600 })
    console.log(`Primer despliegue: secretos ${project.secrets.join(', ')} creados en el Worker.`)
    await cf([...args, '--secrets-file', file], { cwd: project.root, env })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function update (root: string, { check = false }: { check?: boolean } = {}): string[] {
  const plans = planUpdate(root)
  if (!check) {
    for (const plan of plans) {
      mkdirSync(dirname(join(root, plan.file)), { recursive: true })
      writeFileSync(join(root, plan.file), plan.next)
    }
  }
  return plans.map(plan => plan.file)
}

export function eject (root: string): string {
  const target = join(root, 'vendor', 'sansolea')
  if (PACKAGE_ROOT === target || existsSync(target)) throw new CliError('el paquete ya está en vendor/sansolea')
  cpSync(PACKAGE_ROOT, target, { recursive: true, dereference: true, filter: source => !relative(PACKAGE_ROOT, source).split(/[\\/]/).includes('node_modules') })
  const path = join(root, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  pkg.dependencies = { ...pkg.dependencies, sansolea: 'file:./vendor/sansolea' }
  writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n')
  return target
}

// A workers.dev subdomain registered in the same run takes a minute or two to resolve:
// retry network errors (not HTTP errors) before giving up.
export async function fetchWhenReady (url: URL, { attempts = 12, delay = 15_000 } = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url)
    } catch (error) {
      if (attempt >= attempts) throw new CliError(`${url.host} no responde: ${(error as Error).message}`)
      console.log(`${url.host} aún no responde; reintento en ${delay / 1000} s (${attempt}/${attempts - 1})`)
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
}

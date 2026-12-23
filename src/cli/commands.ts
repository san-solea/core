import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { cloudflare, CliError, LOCAL_D1, MIGRATIONS_DIR, PACKAGE_MIGRATIONS_TABLE, PACKAGE_ROOT, PACKAGE_VERSION, readProject, run } from './project.ts'
import type { Project } from './project.ts'
import type { Settings } from './settings.ts'
import { copyTemplate, planUpdate, workflowValues } from './template.ts'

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
    version: PACKAGE_VERSION,
    ...workflowValues({})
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
export function migrate (project: Project, { local = false } = {}): void {
  if (!project.d1) throw new CliError('cloudflare.config.ts: no encuentro el binding D1 con `id`')
  if (!local && project.d1 === LOCAL_D1) throw new CliError('la D1 aún no existe en Cloudflare: ejecuta `solea provision --apply`')
  const flags = local ? ['--local'] : []
  const env = accountEnv(project)
  run('cf', ['d1', 'migrations', 'apply', project.d1, '--dir', relative(project.root, MIGRATIONS_DIR), '--table', PACKAGE_MIGRATIONS_TABLE, ...flags], { cwd: project.root, env })
  const own = join(project.root, 'db', 'migrations')
  if (existsSync(own) && readdirSync(own).some(file => file.endsWith('.sql'))) {
    run('cf', ['d1', 'migrations', 'apply', project.d1, '--dir', 'db/migrations', ...flags], { cwd: project.root, env })
  }
}

// Secrets `solea deploy` can create on the first deploy; any other must be set by hand.
const GENERATED_SECRETS: Record<string, () => string> = { FORMS_GRANT_KEY: randomKey }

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

// Ends the first line of every commit made by the CMS (`commit_messages` in public/admin/config.yml).
export const CMS_MARK = '[cms]'

// True when the CI is publishing an edit saved in the CMS. Its author cannot fix a template: an
// SEO error must not hold back a text that builds. Never outside the CI: there, a developer is
// working on top of whatever commit was last.
export function isCmsEdit (root: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!env.CI || env.CI === 'false') return false
  const { status, stdout } = run('git', ['log', '-1', '--format=%s'], { cwd: root, capture: true, allowFail: true })
  return status === 0 && stdout.trimEnd().endsWith(CMS_MARK)
}

export async function deploy (project: Project, { message = '', skipCheck = false } = {}): Promise<void> {
  if (!skipCheck) run('pnpm', ['run', 'check'], { cwd: project.root })
  run('pnpm', ['run', 'build'], { cwd: project.root, env: { SOLEA_CMS_EDIT: isCmsEdit(project.root) ? '1' : '' } })
  migrate(project)
  const args = ['deploy', '--prebuilt', ...(message ? ['--message', message] : [])]
  const env = accountEnv(project)
  if (!project.secrets.length || await workerExists(project)) {
    run('cf', args, { cwd: project.root, env })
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
    run('cf', [...args, '--secrets-file', file], { cwd: project.root, env })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function update (root: string, { check = false, settings }: { check?: boolean, settings?: Settings } = {}): string[] {
  const plans = planUpdate(root, settings)
  if (!check) for (const plan of plans) writeFileSync(join(root, plan.file), plan.next)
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

// One URL per first path segment from the deployed sitemap, the home page first.
export function pickUrls (sitemap: string, max = 5): string[] {
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim())
  const seen = new Set<string>()
  const picked: string[] = []
  for (const url of urls.toSorted((a, b) => new URL(a).pathname.length - new URL(b).pathname.length)) {
    const segments = new URL(url).pathname.split('/').filter(Boolean)
    // Section index and one detail page per section.
    const key = segments.length > 1 ? `${segments[0]}/*` : segments[0] ?? ''
    if (seen.has(key)) continue
    seen.add(key)
    picked.push(url)
    if (picked.length >= max) break
  }
  return picked
}

const median = (values: number[]): number => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]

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

export async function lighthouse (project: Project, { urls = [] as string[], minimum = 95, runs = 3, max = 5 } = {}): Promise<boolean> {
  let targets = urls
  const response = await fetchWhenReady(new URL('/sitemap.xml', project.site))
  if (!targets.length) {
    if (!response.ok) throw new CliError(`sitemap.xml: HTTP ${response.status}`)
    targets = pickUrls(await response.text(), max)
  }
  const failed: string[] = []
  for (const url of targets) {
    const results: Array<Record<string, number>> = []
    for (let i = 0; i < runs; i++) {
      // A loaded runner gives blocking-time spikes that are not the page's: median of several runs.
      const { stdout } = run('lighthouse', [url, '--quiet', '--output=json', '--chrome-flags=--headless=new --no-sandbox', '--only-categories=performance,accessibility,best-practices,seo'], { cwd: project.root, capture: true })
      const categories = JSON.parse(stdout).categories as Record<string, { score: number }>
      results.push(Object.fromEntries(Object.entries(categories).map(([id, category]) => [id, Math.round(category.score * 100)])))
    }
    const scores = Object.keys(results[0]).map(id => [id, median(results.map(result => result[id]))] as const)
    console.log(new URL(url).pathname.padEnd(30), scores.map(([id, score]) => `${id} ${score}`).join(' · '))
    if (scores.some(([, score]) => score < minimum)) failed.push(new URL(url).pathname)
  }
  if (failed.length) console.error(`Por debajo de ${minimum}: ${failed.join(', ')}`)
  return !failed.length
}

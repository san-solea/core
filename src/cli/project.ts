import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Package root (dist/cli/ or src/cli/ → ../..): template/ and migrations/ live there.
export const PACKAGE_ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..'))
export const TEMPLATE_DIR = join(PACKAGE_ROOT, 'template')
export const MIGRATIONS_DIR = join(PACKAGE_ROOT, 'migrations')
export const SHOP_MIGRATIONS_DIR = join(PACKAGE_ROOT, 'migrations-shop')
export const PACKAGE_VERSION: string = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version

// Before `solea provision` the D1 has no real ID; local development works with it.
export const LOCAL_D1 = '00000000-0000-4000-8000-000000000000'
// The shop's own: with the same one, both bindings would open the same local base.
export const LOCAL_SHOP_D1 = '00000000-0000-4000-8000-000000000001'
export const PACKAGE_MIGRATIONS_TABLE = 'sansolea_migrations'
export const SHOP_MIGRATIONS_TABLE = 'sansolea_shop_migrations'
export const SHOP_DB = 'COMMERCE_DB'

export const FILES = {
  cloudflare: 'cloudflare.config.ts',
  astro: 'astro.config.mjs',
  forms: 'src/forms.ts',
  site: 'src/site.ts',
  cms: 'public/admin/config.yml'
}

export interface Project {
  root: string
  account: string
  name: string
  d1: string
  d1Binding: string
  // Only a site with a shop: `shop` of astro.config and its own base.
  shop?: string
  shopD1?: string
  secrets: string[]
  site: string
  repo: string
}

export class CliError extends Error {}

const read = (root: string, file: string): string => {
  const path = join(root, file)
  if (!existsSync(path)) throw new CliError(`no encuentro ${file}: ejecuta solea desde la raíz del proyecto`)
  return readFileSync(path, 'utf8')
}

const match = (text: string, pattern: RegExp): string => pattern.exec(text)?.[1] ?? ''

// `NAME: bindings.d1({ … id: '…'`; the ID is the first group. A commented line is not the site's base.
export const d1Pattern = (binding: string): RegExp => new RegExp(`(?<!//[^\\n]*)\\b${binding}:\\s*bindings\\.d1\\(\\{(?:\\/\\/[^\\n]*\\n|[^}/]|\\/(?!\\/))*?\\bid:\\s*'([^']*)'`, 'g')

// Orders and form entries never share a base: the shop's moves, is copied and is erased on its own.
export function checkBases (project: Project): void {
  if (project.shop && project.shopD1 === undefined) throw new CliError(`${FILES.cloudflare}: la web tiene tienda (${project.shop}) y falta ${SHOP_DB}: bindings.d1({ id: '${LOCAL_SHOP_D1}' })`)
  if (project.shopD1 !== undefined && project.shopD1 === project.d1) throw new CliError(`${FILES.cloudflare}: ${SHOP_DB} y ${project.d1Binding} tienen el mismo ID; la tienda necesita su propia D1`)
}

// The CLI reads the project's own sources (single source of truth) with simple
// patterns; they are the shapes the template writes.
export function parseProject (sources: { cloudflare: string, astro: string, forms: string }, root = '.'): Project {
  const { cloudflare, astro, forms } = sources
  // By name: the order in the file says nothing about which base is which. The site's was not always
  // called FORMS_DB, so it is the one that is not the shop's.
  const bases = [...cloudflare.matchAll(d1Pattern('\\w+'))].map(([text, id]) => ({ binding: match(text, /^(\w+)/), id }))
  const d1 = bases.find(base => base.binding === 'FORMS_DB') ?? bases.find(base => base.binding !== SHOP_DB)
  const shopD1 = bases.find(base => base.binding === SHOP_DB)
  const shop = match(astro, /^[^/\n]*\bshop:\s*['"]([^'"]+)['"]/m)
  return {
    root,
    account: match(cloudflare, /\baccountId:\s*'([^']*)'/),
    name: match(cloudflare, /\bworker:\s*\{[\s\S]*?\bname:\s*'([^']+)'/),
    d1Binding: d1?.binding ?? '',
    d1: d1?.id ?? '',
    ...(shop ? { shop } : {}),
    ...(shopD1 ? { shopD1: shopD1.id } : {}),
    secrets: [...cloudflare.matchAll(/(\w+):\s*bindings\.secret\(\)/g)].map(m => m[1]),
    site: match(astro, /\bsite:\s*'([^']+)'/),
    repo: match(forms, /\brepo:\s*'([^']*)'/)
  }
}

export function readProject (root = process.cwd()): Project {
  const project = parseProject({ cloudflare: read(root, FILES.cloudflare), astro: read(root, FILES.astro), forms: read(root, FILES.forms) }, root)
  if (!project.name) throw new CliError(`${FILES.cloudflare}: falta worker.name`)
  return project
}

// Replace the first capture group of `pattern` in a project file.
export function setValue (root: string, file: string, pattern: RegExp, value: string): boolean {
  const path = join(root, file)
  if (!existsSync(path)) return false
  const text = readFileSync(path, 'utf8')
  // By the group's own position: an empty value ('') would match at the start of the whole match.
  const match = new RegExp(pattern.source, pattern.flags.replace('g', '') + 'd').exec(text)
  const span = match?.indices?.[1]
  if (!span) return false
  const next = text.slice(0, span[0]) + value + text.slice(span[1])
  if (next === text) return false
  writeFileSync(path, next)
  return true
}

// Binding `name` in cloudflare.config.ts `env`: replaced if present, else added
// first in the block with its indentation. Returns whether the file changed.
export function setBinding (root: string, name: string, expression: string, comment = ''): boolean {
  const path = join(root, FILES.cloudflare)
  const text = readFileSync(path, 'utf8')
  const existing = new RegExp(`^([ \\t]*)${name}:\\s*bindings\\.[^\\n]*?(,?)$`, 'm')
  let next: string
  if (existing.test(text)) next = text.replace(existing, (_, indent: string, comma: string) => `${indent}${name}: ${expression}${comma}`)
  else {
    const env = /^[ \t]*env:\s*\{\n([ \t]*)/m.exec(text)
    if (!env) throw new CliError(`${FILES.cloudflare}: no encuentro worker.env`)
    const indent = env[1]
    const line = `${comment ? `${indent}// ${comment}\n` : ''}${indent}${name}: ${expression},\n`
    next = text.slice(0, env.index + env[0].length - indent.length) + line + text.slice(env.index + env[0].length - indent.length)
  }
  if (next === text) return false
  writeFileSync(path, next)
  return true
}

export function hasBinding (root: string, name: string): boolean {
  return new RegExp(`^[ \\t]*${name}:\\s*bindings\\.`, 'm').test(readFileSync(join(root, FILES.cloudflare), 'utf8'))
}

// Recipients of every form (`to: [...]` in src/forms.ts).
export function formRecipients (root: string): string[] {
  const text = readFileSync(join(root, FILES.forms), 'utf8')
  const found = new Set<string>()
  for (const list of text.matchAll(/\bto:\s*\[([^\]]*)\]/g)) {
    for (const mail of list[1].matchAll(/['"]([^'"\s]+@[^'"\s]+)['"]/g)) found.add(mail[1].toLowerCase())
  }
  return [...found]
}

export interface RunOptions {
  cwd?: string
  env?: Record<string, string | undefined>
  input?: string
  capture?: boolean
  allowFail?: boolean
}

// Run a command; binaries of the project's node_modules come first in PATH.
export function run (command: string, args: string[], options: RunOptions = {}): { status: number, stdout: string, stderr: string } {
  const cwd = options.cwd ?? process.cwd()
  const env = { ...process.env, ...options.env, PATH: `${join(cwd, 'node_modules', '.bin')}:${process.env.PATH ?? ''}` }
  const result = spawnSync(command, args, {
    cwd,
    env,
    input: options.input,
    encoding: 'utf8',
    stdio: options.capture || options.input !== undefined ? ['pipe', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 64 * 1024 * 1024
  })
  if (result.error) throw new CliError(`${command}: ${result.error.message}`)
  const status = result.status ?? 1
  const out = { status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  if (status !== 0 && !options.allowFail) {
    const detail = options.capture ? `: ${(out.stderr || out.stdout).trim().slice(-500)}` : ''
    throw new CliError(`${command} ${args.slice(0, 3).join(' ')} terminó con código ${status}${detail}`)
  }
  return out
}

// Cloudflare REST API with the token from the environment; errors carry the
// API's own message, never the request headers.
export async function cloudflare<T = any> (path: string, init: { method?: string, body?: unknown, token?: string, signal?: AbortSignal } = {}): Promise<T> {
  const token = init.token ?? process.env.CLOUDFLARE_API_TOKEN
  if (!token) throw new CliError('falta CLOUDFLARE_API_TOKEN en el entorno')
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal
  })
  const data = await response.json().catch(() => null) as { success?: boolean, result?: T, errors?: Array<{ code: number, message: string }> } | null
  if (!response.ok || !data?.success) {
    const error = new CliError(`Cloudflare ${init.method ?? 'GET'} ${path.split('?')[0]}: HTTP ${response.status} ${JSON.stringify(data?.errors ?? data).slice(0, 300)}`)
    Object.assign(error, { status: response.status })
    throw error
  }
  return data.result as T
}

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Package root (dist/cli/ or src/cli/ → ../..): template/ and migrations/ live there.
export const PACKAGE_ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..'))
export const TEMPLATE_DIR = join(PACKAGE_ROOT, 'template')
export const MIGRATIONS_DIR = join(PACKAGE_ROOT, 'migrations')
export const PACKAGE_VERSION: string = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version

// Before `solea provision` the D1 has no real ID; local development works with it.
export const LOCAL_D1 = '00000000-0000-4000-8000-000000000000'
export const PACKAGE_MIGRATIONS_TABLE = 'sansolea_migrations'

export const FILES = {
  cloudflare: 'cloudflare.config.ts',
  astro: 'astro.config.mjs',
  forms: 'src/forms.ts',
  cms: 'public/admin/config.yml'
}

export interface Project {
  root: string
  account: string
  name: string
  d1: string
  d1Binding: string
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

// The CLI reads the project's own sources (single source of truth) with simple
// patterns; they are the shapes the template writes.
export function parseProject (sources: { cloudflare: string, astro: string, forms: string }, root = '.'): Project {
  const { cloudflare, astro, forms } = sources
  const d1 = /(\w+):\s*bindings\.d1\(\{[^}]*\bid:\s*'([^']*)'/.exec(cloudflare)
  return {
    root,
    account: match(cloudflare, /\baccountId:\s*'([^']*)'/),
    name: match(cloudflare, /\bworker:\s*\{[\s\S]*?\bname:\s*'([^']+)'/),
    d1Binding: d1?.[1] ?? '',
    d1: d1?.[2] ?? '',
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
  const next = text.replace(pattern, (whole, current: string) => whole.replace(current, value))
  if (next === text) return false
  writeFileSync(path, next)
  return true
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
export async function cloudflare<T = any> (path: string, init: { method?: string, body?: unknown, token?: string } = {}): Promise<T> {
  const token = init.token ?? process.env.CLOUDFLARE_API_TOKEN
  if (!token) throw new CliError('falta CLOUDFLARE_API_TOKEN en el entorno')
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body)
  })
  const data = await response.json().catch(() => null) as { success?: boolean, result?: T, errors?: Array<{ code: number, message: string }> } | null
  if (!response.ok || !data?.success) {
    const error = new CliError(`Cloudflare ${init.method ?? 'GET'} ${path.split('?')[0]}: HTTP ${response.status} ${JSON.stringify(data?.errors ?? data).slice(0, 300)}`)
    Object.assign(error, { status: response.status })
    throw error
  }
  return data.result as T
}

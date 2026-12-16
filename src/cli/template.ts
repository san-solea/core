import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { TEMPLATE_DIR } from './project.ts'
import { readSettings } from './settings.ts'
import type { Settings } from './settings.ts'

export type Values = Record<string, string>

// `@@name@@` placeholders (Sveltia already uses `{{slug}}`).
export function render (text: string, values: Values): string {
  return text.replace(/@@(\w+)@@/g, (whole, key: string) => {
    if (!(key in values)) throw new Error(`plantilla: falta el valor «${key}»`)
    return values[key]
  })
}

// npm drops `.gitignore` from published packages: the template ships it without the dot.
const RENAMES: Record<string, string> = { gitignore: '.gitignore' }

export function templateFiles (dir = TEMPLATE_DIR): string[] {
  const files: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(relative(dir, full))
    }
  }
  walk(dir)
  return files.sort()
}

export const targetPath = (file: string): string => RENAMES[file] ?? file

export function copyTemplate (destination: string, values: Values, dir = TEMPLATE_DIR): string[] {
  const written: string[] = []
  for (const file of templateFiles(dir)) {
    const target = join(destination, targetPath(file))
    mkdirSync(dirname(target), { recursive: true })
    const source = readFileSync(join(dir, file))
    // Binary files (images) are copied as they are.
    const text = source.includes(0) ? null : source.toString('utf8')
    writeFileSync(target, text === null ? source : render(text, values))
    written.push(targetPath(file))
  }
  return written
}

// Files `solea update` owns: whole files, or a marked block inside a file the project also edits.
export const MANAGED_FILES = ['.github/workflows/deploy.yml']
export const MANAGED_BLOCKS = ['AGENTS.md']
const BLOCK = /<!-- sansolea:inicio[\s\S]*?<!-- sansolea:fin -->/

export function extractBlock (text: string): string | null {
  return BLOCK.exec(text)?.[0] ?? null
}

// Replace the managed block, or append it when the file has none.
export function replaceBlock (text: string, block: string): string {
  if (BLOCK.test(text)) return text.replace(BLOCK, () => block)
  const head = text.replace(/\s*$/, '')
  return head ? `${head}\n\n${block}\n` : `${block}\n`
}

// Netlify mirror catch-up, only in projects with a mirror (every 6 h: a few
// seconds of Actions when there is nothing to publish).
export const CATCH_UP_CRON = '41 */6 * * *'

// Values of the managed workflow, from provision.json.
export function workflowValues (settings: Settings): Values {
  return {
    netlify_schedule: settings.netlify
      ? `  # Recuperación del espejo de Netlify (solea mirror --catch-up).\n  schedule:\n    - cron: '${CATCH_UP_CRON}'\n`
      : ''
  }
}

export interface UpdatePlan {
  file: string
  next: string
}

export function planUpdate (root: string, settings: Settings = readSettings(root), dir = TEMPLATE_DIR): UpdatePlan[] {
  const plans: UpdatePlan[] = []
  for (const file of MANAGED_FILES) {
    const next = render(readFileSync(join(dir, file), 'utf8'), workflowValues(settings))
    const path = join(root, file)
    if (!existsSync(path) || readFileSync(path, 'utf8') !== next) plans.push({ file, next })
  }
  for (const file of MANAGED_BLOCKS) {
    const block = extractBlock(readFileSync(join(dir, file), 'utf8'))
    if (!block) throw new Error(`plantilla: ${file} sin bloque gestionado`)
    const path = join(root, file)
    const current = existsSync(path) ? readFileSync(path, 'utf8') : ''
    const next = replaceBlock(current, block)
    if (next !== current) plans.push({ file, next })
  }
  return plans
}

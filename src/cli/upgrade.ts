import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { CliError, run } from './project.ts'
import { MANAGED_FILES } from './template.ts'

// `solea upgrade`: takes one site to a newer engine and says whether anything visible changes. It
// never commits nor publishes, and leaves the site as it was if the new version does not build.

const PACKAGE = 'sansolea'
const ASSETS = '.cloudflare/output/v1/workers/default/assets'
const TOUCHED = ['package.json', 'pnpm-lock.yaml', ...MANAGED_FILES]

export interface Step { version: string, byHand: boolean, text: string }

export interface UpgradeResult {
  from: string
  to: string
  // `current`: nothing to do. `held`: the site has it turned off. `ready`: builds with the new version.
  // `failed`: does not, and everything is back as it was.
  state: 'current' | 'held' | 'ready' | 'failed'
  // What a visitor or a search engine would notice: published pages and files that differ.
  changed: string[]
  // The engine's scripts differ: only a browser tells whether they work.
  scripts: boolean
  // Managed files the site has made its own: they stay as they are.
  kept: string[]
  // Notes of docs/migracion.md between both versions.
  steps: Step[]
  reason?: string
  // Without visible changes, own files or steps by hand it can be published without anyone looking.
  automatic: boolean
}

export function compareVersions (a: string, b: string): number {
  const [x, y] = [a, b].map(version => version.split('-')[0]!.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return (x![i] ?? 0) - (y![i] ?? 0)
  return 0
}

// «14. Desde 0.14.2: …»; with «(a mano)» after the version, the site has to be touched.
export function migrationSteps (guide: string, from: string, to: string): Step[] {
  return [...guide.matchAll(/^\d+\. Desde (\d+\.\d+\.\d+)( \(a mano\))?: (.+)$/gm)]
    .map(([, version, byHand, text]) => ({ version: version!, byHand: Boolean(byHand), text: text! }))
    .filter(({ version }) => compareVersions(version, from) > 0 && compareVersions(version, to) <= 0)
}

// Pages, styles and what search engines read. The scripts are left out: the engine's own change with
// every version and are covered by its tests. The names of the compiled files carry a hash of their content, and Astro's scoped styles one of
// their file: neither is a change by itself.
const normal = (text: string): string => text
  .replace(/(\/_astro\/[^"'\s)>,]*?)[.-][\w-]{8}(?:_[\w-]+)?(\.\w+)/g, '$1$2')
  .replace(/astro-[a-z0-9]{8}/g, 'astro-')

export function snapshot (root: string): Map<string, string> {
  const base = join(root, ASSETS)
  const files = new Map<string, string>()
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const path = `/${relative(base, full).replaceAll('\\', '/')}`
      if (path === '/admin') continue
      if (entry.isDirectory()) walk(full)
      else if (/\.(html|xml|txt|css)$|^\/_(headers|redirects)$/.test(path)) {
        // Two style sheets can share the name once the hash is gone.
        const name = normal(path).replace(/index\.html$/, '')
        // The build adds the pages of the panel to its block of rules for the final slash. Only there: an own rule counts.
        const text = path === '/_redirects' ? readFileSync(full, 'utf8').replace(/^# Generado por sansolea:.*\n(?:\S.*\n)*/, block => block.replace(/^(\/admin(?:\/\S*)?) \1\/ 301\n/gm, '')) : normal(readFileSync(full, 'utf8'))
        files.set(name, [files.get(name), text].filter(text => text !== undefined).sort().join('\n'))
      }
    }
  }
  if (existsSync(base)) walk(base)
  // The panel's own styles: nobody visiting the site sees them. Both the name and the lack of a page
  // that uses them are asked for, since pages rendered on request are not here to be read.
  const pages = [...files].filter(([path]) => !path.endsWith('.css')).map(([, text]) => text)
  for (const path of ['/_astro/login.css', '/_astro/panel.css']) if (!pages.some(text => text.includes(path))) files.delete(path)
  return files
}

// Their text says nothing about whether they still work: that takes a browser.
function scripts (root: string): Map<string, string> {
  const dir = join(root, ASSETS, '_astro')
  const texts = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.js')).map(name => normal(readFileSync(join(dir, name), 'utf8')).replace(/([\w-]+)\.[\w-]{8}\.js/g, '$1.js')) : []
  return new Map(texts.map(text => [text, '']))
}

export const differences = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path)).sort()

const readPackage = (root: string) => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>, solea?: { upgrade?: boolean } }
const installed = (root: string) => join(root, 'node_modules', PACKAGE)
const versionOf = (root: string): string => JSON.parse(readFileSync(join(installed(root), 'package.json'), 'utf8')).version

export interface UpgradeOptions {
  // A version or, to try one before publishing it, a `file:` package.
  to?: string
  exec?: (command: string, args: string[], cwd: string) => { status: number, output: string }
}

const command = (name: string, args: string[], cwd: string) => {
  const { status, stdout, stderr } = run(name, args, { cwd, capture: true, allowFail: true })
  return { status, output: `${stdout}\n${stderr}` }
}

export function upgrade (root: string, { to, exec = command }: UpgradeOptions = {}): UpgradeResult {
  const pkg = readPackage(root)
  const range = pkg.dependencies?.[PACKAGE]
  if (!range) throw new CliError(`package.json: falta ${PACKAGE} en dependencies`)
  if (range.startsWith('file:./vendor')) throw new CliError('esta web lleva el motor en vendor/sansolea (eject): se actualiza a mano')
  const must = (name: string, args: string[]): string => {
    const { status, output } = exec(name, args, root)
    if (status !== 0) throw new CliError(`${name} ${args.join(' ')}: ${output.trim().slice(-600)}`)
    return output
  }
  if (must('git', ['status', '--porcelain']).trim()) throw new CliError('hay cambios sin confirmar: confírmalos o descártalos antes, para poder volver atrás')
  if (!existsSync(installed(root))) must('pnpm', ['install', '--frozen-lockfile'])

  const from = versionOf(root)
  const local = to?.startsWith('file:')
  const target = local ? '' : to ?? must('pnpm', ['view', PACKAGE, 'version']).trim()
  if (!local && !/^\d+\.\d+\.\d+$/.test(target)) throw new CliError(`versión no válida: ${target}`)
  const result: UpgradeResult = { from, to: target, state: 'current', changed: [], scripts: false, kept: [], steps: [], automatic: false }
  if (pkg.solea?.upgrade === false) return { ...result, state: 'held', reason: 'package.json tiene "solea": { "upgrade": false }' }
  if (!local && compareVersions(target, from) <= 0) return result

  // Before installing: the template of the version in use tells an untouched file from an own one.
  const template = (file: string) => join(installed(root), 'template', file)
  const text = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : ''
  result.kept = MANAGED_FILES.filter(file => text(join(root, file)) !== text(template(file)))
  const original = new Map(TOUCHED.map(file => [file, text(join(root, file))]))
  const restore = () => {
    for (const [file, content] of original) if (content) writeFileSync(join(root, file), content)
    const { status } = exec('pnpm', ['install', '--frozen-lockfile'], root)
    if (status !== 0 || versionOf(root) !== from) throw new CliError(`los archivos vuelven a la ${from}, pero no se ha podido reinstalar. Ejecuta: pnpm install --frozen-lockfile`)
  }

  must('pnpm', ['build'])
  const before = snapshot(root)
  const scriptsBefore = scripts(root)
  if (!before.size) throw new CliError(`la compilación no ha dejado páginas en ${ASSETS}`)
  try {
    const source = original.get('package.json')!
    writeFileSync(join(root, 'package.json'), source.replace(new RegExp(`("${PACKAGE}":\\s*")[^"]+`), `$1${local ? to : `^${target}`}`))
    must('pnpm', ['install', '--no-frozen-lockfile'])
    result.to = versionOf(root)
    // One published in the meantime has not been tried anywhere.
    if (!local && result.to !== target) throw new CliError(`se ha instalado la ${result.to} y no la ${target}: repite con la última`)
    for (const file of MANAGED_FILES) if (!result.kept.includes(file)) writeFileSync(join(root, file), text(template(file)))
    must('pnpm', ['check'])
    must('pnpm', ['build'])
  } catch (error) {
    restore()
    return { ...result, state: 'failed', reason: (error as Error).message }
  }
  result.kept = result.kept.filter(file => text(join(root, file)) !== text(template(file)))
  result.changed = differences(before, snapshot(root))
  result.scripts = differences(scriptsBefore, scripts(root)).length > 0
  result.steps = migrationSteps(text(join(installed(root), 'docs', 'migracion.md')), from, result.to)
  result.state = 'ready'
  result.automatic = !result.changed.length && !result.kept.length && !result.steps.some(step => step.byHand)
  return result
}

export function explainUpgrade (result: UpgradeResult): string {
  const { from, to, state, changed, kept, steps, reason } = result
  if (state === 'current') return `Motor al día (${from}).`
  if (state === 'held') return `Actualización parada en esta web (${from}): ${reason}.`
  if (state === 'failed') return `La web no compila con la ${to}. Sigue en la ${from}, sin cambios.\n\n${reason}`
  const lines = [`Motor ${from} → ${to}: compila. Nada confirmado ni publicado.`]
  if (changed.length) lines.push('', `Cambia lo que se publica en ${changed.length} ${changed.length === 1 ? 'dirección' : 'direcciones'}. Míralas antes de publicar (pnpm preview):`, ...changed.slice(0, 20).map(path => `  ${path}`), ...(changed.length > 20 ? [`  … y ${changed.length - 20} más`] : []))
  else lines.push('Las páginas y los estilos publicados no cambian.')
  if (result.scripts) lines.push('Cambia el JavaScript del motor: prueba formularios, menús y panel en pnpm preview.')
  if (kept.length) lines.push('', `Archivos propios que no se han tocado; compáralos con node_modules/${PACKAGE}/template/:`, ...kept.map(file => `  ${file}`))
  if (steps.length) lines.push('', `Novedades (node_modules/${PACKAGE}/docs/migracion.md):`, ...steps.map(step => `  ${step.version}${step.byHand ? ' · A MANO' : ''}: ${step.text}`))
  lines.push('', 'Si está bien: git add -A && git commit. Para deshacer: git checkout -- . && pnpm install')
  return lines.join('\n')
}

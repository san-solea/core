import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CmsRule } from '../../astro/admin/rules.ts'
import type { AuditIssue } from '../../astro/seo/audit.ts'
import { FLAG_RUN, PRUNE_RUNS, SETTLE_RUNS, UPSERT_RUN, runParams } from '../../server/publish/store.ts'
import type { Fault, PublishIssue, RunInput, RunState } from '../../server/publish/store.ts'
import { cloudflare, CliError, LOCAL_D1, run } from '../project.ts'
import type { Project } from '../project.ts'
import { readContent } from './content.ts'
import { explainFailure, explainWarnings, plain } from './explain.ts'

// Leaves the result of `solea deploy` in the site's D1, for the notice in /admin/ and the mail.
// Nothing here may stop a publication: whatever fails is said in the log and forgotten.

// Ends the first line of every commit made by the CMS (`commit_messages` in public/admin/config.yml).
// With several files (an entry and its image) Sveltia adds how many more: `… [cms] +1`.
export const CMS_MARK = '[cms]'
const CMS_COMMIT = /\[cms\](?: \+\d+)?$/

export const isCi = (env: Record<string, string | undefined> = process.env): boolean => Boolean(env.CI) && env.CI !== 'false'

const git = (root: string, ...args: string[]): string => {
  try {
    const { status, stdout } = run('git', args, { cwd: root, capture: true, allowFail: true })
    return status === 0 ? stdout.trimEnd() : ''
  } catch {
    // Without git installed nothing is recorded, but the site is published.
    return ''
  }
}

// True when the CI is publishing an edit saved in the CMS. Its author cannot fix a template: an
// SEO error must not hold back a text that builds. Never outside the CI: there, a developer is
// working on top of whatever commit was last.
export function isCmsEdit (root: string, env: Record<string, string | undefined> = process.env): boolean {
  // «Publicar cambios» is a button of the CMS, whatever commit came last.
  return isCi(env) && (env.GITHUB_EVENT_NAME === 'repository_dispatch' || CMS_COMMIT.test(git(root, 'log', '-1', '--format=%s')))
}

// The command's output goes to the log as it comes and is kept to explain a failure.
export function tee (command: string, args: string[], { cwd, env = {} }: { cwd: string, env?: Record<string, string | undefined> }): Promise<{ status: number, output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env, PATH: `${join(cwd, 'node_modules', '.bin')}:${process.env.PATH ?? ''}` }, stdio: ['inherit', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => { chunks.push(chunk); process.stdout.write(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { chunks.push(chunk); process.stderr.write(chunk) })
    child.on('error', error => reject(new CliError(`${command}: ${error.message}`)))
    child.on('close', status => resolve({ status: status ?? 1, output: Buffer.concat(chunks).toString('utf8') }))
  })
}

export class StepError extends CliError {
  output: string
  constructor (message: string, output: string) {
    super(message)
    this.output = output
  }
}

export async function step (args: string[], options: { cwd: string, env?: Record<string, string | undefined> }, command = 'pnpm'): Promise<void> {
  const { status, output } = await tee(command, args, options)
  if (status !== 0) throw new StepError(`${command} ${args.slice(0, 3).join(' ')} terminó con código ${status}`, output)
}

const DETAIL_MAX = 4000

// End of the log for whoever maintains the site: it travels by mail, so no value of a secret variable.
export function logTail (output: string, env: Record<string, string | undefined>): string {
  let text = plain(output).trim()
  for (const [name, value] of Object.entries(env)) if (value && value.length >= 8 && /TOKEN|SECRET|PASS|KEY|CREDENTIAL/i.test(name)) text = text.replaceAll(value, '***')
  return text.slice(-DETAIL_MAX)
}

// Settings in `src/cms.ts`. Node reads its types away; what it imports needs its extension.
export async function projectCms (root: string): Promise<{ rules: CmsRule[], markdownVideo: boolean }> {
  const file = join(root, 'src/cms.ts')
  const defaults = { rules: [], markdownVideo: false }
  if (!existsSync(file)) return defaults
  try {
    const { default: rules = [], markdownVideo } = await import(pathToFileURL(file).href) as { default?: unknown, markdownVideo?: unknown }
    if (!Array.isArray(rules)) throw new Error('la exportación por defecto tiene que ser una lista')
    return { rules: rules.filter(rule => typeof rule?.check === 'function'), markdownVideo: markdownVideo === true }
  } catch (error) {
    console.warn(`solea: no se ha podido leer src/cms.ts (${(error as Error).message}). La publicación sigue.`)
    return defaults
  }
}

const issueLine = ({ entry, page, field, text, fix }: PublishIssue): string =>
  `  · ${entry ? `«${entry}»` : page ?? 'la web'}${field ? `, campo «${field}»` : ''}: ${text} ${fix}`

export interface Report {
  // File where the build leaves the findings of the SEO audit.
  auditFile: string
  building: () => Promise<void>
  published: () => Promise<void>
  failed: (stage: string, error: unknown) => Promise<void>
  after: (stage: string) => Promise<void>
  close: () => void
}

type Query = (sql: string, params?: Array<string | number | null>) => Promise<Array<{ results?: Array<Record<string, unknown>> }>>

export interface ReportOptions {
  env?: Record<string, string | undefined>
  query?: Query
  fetch?: typeof globalThis.fetch
  now?: () => number
}

export function openReport (project: Project, { env = process.env, query, fetch = globalThis.fetch, now = Date.now }: ReportOptions = {}): Report {
  const { root } = project
  const dir = mkdtempSync(join(tmpdir(), 'solea-report-'))
  const auditFile = join(dir, 'audit.json')
  const sha = git(root, 'rev-parse', 'HEAD')
  const account = project.account || env.CLOUDFLARE_ACCOUNT_ID
  const on = Boolean(sha && account && project.d1 && project.d1 !== LOCAL_D1 && (query || env.CLOUDFLARE_API_TOKEN))
  const send: Query = query ?? ((sql, params = []) => cloudflare(`/accounts/${account}/d1/database/${project.d1}/query`, { method: 'POST', body: { sql, params }, signal: AbortSignal.timeout(15_000) }))
  const cms = isCmsEdit(root, env)
  // Who saved the last change of the CMS, of all or of one file. The oldest commit of a shallow
  // clone seems to have written every file: it says nothing.
  const saver = (file?: string): string[] | undefined => git(root, 'log', '-50', '--format=%an%x00%ae%x00%P%x00%s', ...(file ? ['--', file] : [])).split('\n')
    .map(line => line.split('\0')).slice(0, file ? 1 : undefined).find(([, , parents, subject = '']) => (parents || !file) && CMS_COMMIT.test(subject))
  const [author = '', email = ''] = (cms && saver()) || git(root, 'log', '-1', '--format=%an%x00%ae').split('\0')
  let changed: string[] | null | undefined

  const attempt = async (what: string, work: () => Promise<unknown>): Promise<void> => {
    try { await work() } catch (error) {
      console.warn(`solea: no se ha podido ${what} (${(error as Error).message}). La publicación sigue.`)
    }
  }

  // Files since the last publication. The CI's clone is shallow: without that commit in it, null.
  const changedFiles = async (): Promise<string[] | null> => {
    if (changed !== undefined) return changed
    changed = null
    const rows = (await send("SELECT sha FROM publish_runs WHERE state = 'published' ORDER BY updated_at DESC LIMIT 1"))[0]?.results
    const from = rows?.[0]?.sha
    if (typeof from === 'string' && /^[0-9a-f]{40}$/.test(from) && git(root, 'cat-file', '-t', from) === 'commit') {
      changed = git(root, 'diff', '--name-only', '--no-renames', '-z', from, sha).split('\0').filter(Boolean)
    }
    return changed
  }

  const input = async () => {
    let audit: AuditIssue[] = []
    try { audit = JSON.parse(readFileSync(auditFile, 'utf8')) as AuditIssue[] } catch {}
    const { rules, markdownVideo } = await projectCms(root)
    return { root, content: readContent(root, markdownVideo), audit, changed: await changedFiles().catch(() => null), rules }
  }

  const save = async (state: RunState, rest: { fault?: Fault | null, issues?: PublishIssue[], stage?: string, detail?: string, file?: string } = {}) => {
    // What fails may have been saved by someone else, who did not publish it.
    const [name, address] = (cms && rest.file && saver(rest.file)) || [author, email]
    const row: RunInput = {
      sha, state, cms: cms ? 1 : 0, author: name!, email: address!, updated_at: now(),
      fault: rest.fault ?? null, issues: JSON.stringify(rest.issues ?? []), stage: rest.stage ?? '', detail: rest.detail ?? ''
    }
    await send(UPSERT_RUN, runParams(row))
  }

  // The Worker sends the mail (it has the accounts); its cron does it too if this call is lost.
  const ring = async () => {
    if (!project.site) return
    const response = await fetch(new URL('/api/publish/notify', project.site), { method: 'POST', signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`${new URL(project.site).host}: HTTP ${response.status}`)
  }

  return {
    auditFile,
    async building () {
      if (on && isCi(env)) await attempt('anotar el inicio', () => save('building'))
    },
    async published () {
      if (!on) return
      await attempt('anotar el resultado', async () => {
        await save('published', { issues: explainWarnings(await input()).issues })
        await send(SETTLE_RUNS, [sha])
        await send(PRUNE_RUNS)
      })
    },
    async failed (stage, error) {
      const output = error instanceof StepError ? error.output : (error as Error)?.message ?? String(error)
      const content = ['check', 'build'].includes(stage)
      const found = content || (on && isCi(env)) ? await input().catch(cause => { console.warn(`solea: no se ha podido explicar el fallo (${(cause as Error).message}).`); return null }) : null
      const { fault, issues } = content && found ? explainFailure(output, found) : { fault: 'system' as const, issues: [] }
      // The end of the log, which is what GitHub shows first.
      const errors = issues.filter(issue => issue.level === 'error')
      if (errors.length) console.error(`\nsolea: no se ha publicado y la web sigue como estaba. Qué hay que corregir:\n${errors.map(issueLine).join('\n')}\n`)
      // By hand, whoever runs it is reading the error.
      if (!on || !isCi(env) || !found) return
      await attempt('anotar el fallo', async () => {
        const file = found.content?.entries.find(entry => entry.collection === issues[0]?.collection && entry.id === issues[0]?.id)?.file
        await save('failed', { fault, issues, stage, detail: logTail(output, env), file })
      })
      if (cms) await attempt('pedir el aviso por correo', ring)
    },
    async after (stage) {
      if (!on) return
      let ringing = cms
      await attempt('anotar el fallo', async () => {
        const state = (await send('SELECT state FROM publish_runs WHERE sha = ?1', [sha]))[0]?.results?.[0]?.state
        // `solea deploy` already explained it better.
        if (state === 'failed') return
        if (stage === 'workflow') return save('failed', { fault: 'system', stage })
        await send(FLAG_RUN, [sha, stage, '', now()])
        ringing = true
      })
      if (ringing) await attempt('pedir el aviso por correo', ring)
    },
    close () { rmSync(dir, { recursive: true, force: true }) }
  }
}

export const REPORT_STAGES = ['workflow', 'mirror', 'forms', 'copy'] as const

// Last step of the workflow, only if a previous one failed: what `solea deploy` could not tell.
// `workflow`: nothing was published; `mirror`, `forms` and `copy`: it was, and those steps came after.
export async function reportFailure (project: Project, stage: string, options: ReportOptions = {}): Promise<void> {
  if (!(REPORT_STAGES as readonly string[]).includes(stage)) throw new CliError(`solea report ${REPORT_STAGES.join('|')}`)
  const report = openReport(project, { ...options, env: { CI: 'true', ...(options.env ?? process.env) } })
  try {
    await report.after(stage)
  } finally {
    report.close()
  }
}

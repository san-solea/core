// What the CMS has to explain about the last publication. Sveltia already shows whether the site is
// being built, updated or failed; this says why, in terms of entries and fields. Two sources: the
// site's D1, with what the CI said, and GitHub, for the executions that never got to say anything
// (no minutes left, a failed installation, a stopped runner).
import type { Fetch, Manifest } from '../types.ts'
import type { PublishIssue, RunRow } from './store.ts'

// Commit that GitHub does not publish by itself (`skip_ci` of the CMS: «Guardar»).
const SKIP = /\[(?:skip[ -](?:ci|actions)|(?:ci|actions)[ -]skip|no[ -]ci)\]/i
const CMS = /\[cms\](?: \+\d+)?$/
export const WORKFLOW = 'deploy.yml'
// The button «Publicar cambios» of the CMS and the dates (schedule.ts): both publish all that is saved.
export const PUBLISH_EVENT = 'sveltia-cms-publish'
// A scheduled execution of an older deploy.yml only refreshes the mirror: it publishes nothing.
const publishes = (event?: string): boolean => event !== 'schedule'

// A publication takes 1 to 6 minutes. Past this, nothing is expected from it.
export const WAIT_MS = 10 * 60 * 1000

export interface Commit { sha: string, message: string, author: string, email: string, at: number }
export interface Execution { sha: string, status: string, conclusion: string | null, createdAt: number, updatedAt: number }
// Newest first.
export interface Evidence { commits: Commit[], executions: Execution[] }

export interface Status {
  // Result of the newest publication with something of the CMS in it; null without one on record.
  state: 'published' | 'failed' | null
  // There is a newer result on its way. Null: GitHub cannot be asked, so it is not known.
  pending: boolean | null
  sha?: string
  at?: number
  fault?: 'content' | 'system'
  // Published, but the Netlify mirror was not.
  mirror?: boolean
  issues: PublishIssue[]
  // Failure the CI could not tell: to be recorded and mailed, once.
  record?: Commit
}

interface GithubCommit { sha: string, commit: { message: string, author: { name?: string, email?: string } | null, committer: { date?: string } | null } }
interface GithubRuns { workflow_runs?: Array<{ head_sha: string, event?: string, status: string, conclusion: string | null, created_at: string, updated_at: string }> }

// Null when GitHub does not answer: the D1 is then the only source.
export async function evidence (manifest: Manifest, repo: string, credential: string, fetch: Fetch): Promise<Evidence | null> {
  const branch = encodeURIComponent(manifest.publish?.branch ?? 'main')
  const get = async <T>(path: string): Promise<T> => {
    const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      headers: { authorization: `Bearer ${credential}`, accept: 'application/vnd.github+json', 'user-agent': 'solea-publish', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(8000)
    })
    if (!response.ok) throw new Error(`github_${response.status}`)
    return response.json<T>()
  }
  try {
    const [commits, runs] = await Promise.all([
      get<GithubCommit[]>(`commits?sha=${branch}&per_page=40`),
      get<GithubRuns>(`actions/workflows/${WORKFLOW}/runs?branch=${branch}&per_page=20`)
    ])
    return {
      commits: commits.map(({ sha, commit }) => ({ sha, message: commit.message.split('\n')[0]!, author: commit.author?.name ?? '', email: commit.author?.email ?? '', at: Date.parse(commit.committer?.date ?? '') || 0 })),
      executions: (runs.workflow_runs ?? []).filter(run => publishes(run.event)).map(run => ({ sha: run.head_sha, status: run.status, conclusion: run.conclusion, createdAt: Date.parse(run.created_at) || 0, updatedAt: Date.parse(run.updated_at) || 0 }))
    }
  } catch (error) {
    console.warn('publish_github_unavailable', String((error as Error)?.message).slice(0, 100))
    return null
  }
}

export function parseIssues (text: string): PublishIssue[] {
  try {
    const list = JSON.parse(text) as unknown
    return Array.isArray(list) ? list as PublishIssue[] : []
  } catch {
    return []
  }
}

const fromRow = (row: RunRow | undefined, pending: boolean | null): Status => {
  if (!row || row.state === 'building') return { state: null, pending, issues: [] }
  const base = { pending, sha: row.sha, at: row.updated_at, issues: parseIssues(row.issues) }
  if (row.state === 'failed') return { ...base, state: 'failed', fault: row.fault ?? 'system' }
  return { ...base, state: 'published', ...(row.stage === 'mirror' ? { mirror: true } : {}) }
}

export function publishStatus (rows: RunRow[], found: Evidence | null, now: number): Status {
  if (!found?.commits.length) {
    // A developer's failure is in their CI; it is not something to tell in the CMS.
    const row = rows.find(item => item.state !== 'failed' || item.cms)
    return fromRow(row, row?.state === 'building' && now - row.started_at < WAIT_MS ? true : null)
  }
  const { commits } = found
  const byRow = new Map(rows.map(row => [row.sha, row]))
  const execution = (sha: string) => found.executions.filter(item => item.sha === sha).toSorted((a, b) => b.createdAt - a.createdAt)[0]
  // An execution that ends well without leaving its result also published.
  const live = (commit: Commit) => {
    const row = byRow.get(commit.sha)
    const run = execution(commit.sha)
    return row?.state === 'published' || (run?.conclusion === 'success' && run.updatedAt >= (row?.updated_at ?? 0))
  }
  const tried = (commit: Commit) => byRow.has(commit.sha) || Boolean(execution(commit.sha))
  const published = commits.findIndex(live)
  const after = published < 0 ? commits : commits.slice(0, published)
  const last = after.findIndex(tried)
  const pending = found.executions.some(run => run.status !== 'completed' && now - run.createdAt < 2 * WAIT_MS) ||
    // Asked for, and GitHub has not created its execution yet.
    (last < 0 ? after : after.slice(0, last)).some(commit => CMS.test(commit.message) && !SKIP.test(commit.message) && now - commit.at < WAIT_MS)

  if (last >= 0 && after.slice(last).some(commit => CMS.test(commit.message))) {
    const commit = after[last]!
    const row = byRow.get(commit.sha)
    const run = execution(commit.sha)
    if (row?.state === 'failed') return fromRow(row, pending)
    if (run?.status === 'completed') return { state: 'failed', fault: 'system', pending, sha: commit.sha, at: run.updatedAt, issues: [], record: commit }
  }
  if (published < 0) return { state: null, pending, issues: [] }
  const row = byRow.get(commits[published]!.sha)
  return row?.state === 'published' ? fromRow(row, pending) : { state: 'published', pending, sha: commits[published]!.sha, at: execution(commits[published]!.sha)?.updatedAt, issues: [] }
}

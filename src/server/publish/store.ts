// Result of each publication, in the site's D1 (migration 0012). The CI writes it through the
// Cloudflare API (`solea deploy`); the Worker reads it, and writes only what GitHub proves and the
// CI could not tell. SQL shared by both, so there is one definition of a run.

export type RunState = 'building' | 'published' | 'failed'
// `content`: the person who edits can fix it; `system`: they cannot.
export type Fault = 'content' | 'system'
export type NoticeState = 'pending' | 'sending' | 'sent' | 'failed'

// One thing to tell the person who edits, already in their words.
export interface PublishIssue {
  level: 'error' | 'warning'
  // Entry of the CMS: `#/collections/<collection>/entries/<id>`.
  collection?: string
  id?: string
  kind?: string
  entry?: string
  field?: string
  // Page of the site, when no entry explains it.
  page?: string
  text: string
  fix: string
  // It is in what this publication changes, not something that was already there.
  own?: boolean
  // A recommendation: it is shown without opening the notice.
  minor?: boolean
}

export interface RunRow {
  sha: string
  state: RunState
  fault: Fault | null
  // 1 when the last commit is an edit saved in the CMS.
  cms: number
  author: string
  email: string
  issues: string
  // Step that failed and end of its log: only for whoever maintains the site.
  stage: string
  detail: string
  started_at: number
  updated_at: number
  notice: NoticeState | null
  notice_fault: Fault | null
  notice_to: string
  notice_at: number | null
  notice_attempts: number
}

export type RunInput = Pick<RunRow, 'sha' | 'state' | 'fault' | 'cms' | 'author' | 'email' | 'issues' | 'stage' | 'detail' | 'updated_at'>
const COLUMNS = ['sha', 'state', 'fault', 'cms', 'author', 'email', 'issues', 'stage', 'detail', 'updated_at'] as const

// A save that fails asks for one notice per commit; a second one only if the reason moves from the
// site to the content or back, because it goes to someone else. A developer's push does not: they
// see the CI.
export const UPSERT_RUN = `INSERT INTO publish_runs (${COLUMNS.join(', ')}, started_at, notice)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, CASE WHEN ?2 = 'failed' AND CAST(?4 AS INTEGER) = 1 THEN 'pending' END)
  ON CONFLICT (sha) DO UPDATE SET
    notice = CASE
      WHEN excluded.state = 'failed' AND excluded.cms = 1 AND (notice IS NULL OR notice_fault IS NOT excluded.fault) THEN 'pending'
      WHEN excluded.state = 'published' OR (excluded.state = 'building' AND notice = 'pending') THEN NULL
      ELSE notice END,
    notice_attempts = CASE
      WHEN excluded.state = 'published' OR (excluded.state = 'failed' AND notice_fault IS NOT excluded.fault) THEN 0
      ELSE notice_attempts END,
    started_at = CASE WHEN excluded.state = 'building' THEN excluded.updated_at ELSE started_at END,
    state = excluded.state, fault = excluded.fault, cms = excluded.cms, author = excluded.author, email = excluded.email,
    issues = excluded.issues, stage = excluded.stage, detail = excluded.detail, updated_at = excluded.updated_at`

// Published, but a later step failed (Netlify mirror, copy in GitLab). The workflow ends well so that
// the CMS does not say the site failed: the mail is the only notice, whoever made the commit.
export const FLAG_RUN = `UPDATE publish_runs SET fault = 'system', stage = ?2, detail = ?3, updated_at = ?4,
  notice = CASE WHEN notice IS NULL THEN 'pending' ELSE notice END WHERE sha = ?1 AND state = 'published'`

// A new publication settles the failures before it: a mail still waiting would tell what is already solved.
export const SETTLE_RUNS = `UPDATE publish_runs SET notice = NULL WHERE notice = 'pending' AND state = 'failed'
  AND started_at < (SELECT started_at FROM publish_runs WHERE sha = ?1)`

// Enough to compare with the latest commits; the rest is history nobody reads.
export const PRUNE_RUNS = 'DELETE FROM publish_runs WHERE sha NOT IN (SELECT sha FROM publish_runs ORDER BY updated_at DESC LIMIT 50)'

export const runParams = (run: RunInput): Array<string | number | null> => COLUMNS.map(column => run[column])

// What the Worker finds out by itself never replaces what the CI said, except a start without an end.
export async function recordFound (db: D1Database, run: RunInput): Promise<void> {
  await db.prepare(`${UPSERT_RUN} WHERE publish_runs.state = 'building'`).bind(...runParams(run)).run()
}

export async function latestRuns (db: D1Database): Promise<RunRow[]> {
  return (await db.prepare('SELECT * FROM publish_runs ORDER BY started_at DESC, updated_at DESC LIMIT 50').all<RunRow>()).results
}

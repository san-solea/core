// Admin API of the forms module: the project panel (people, GitHub session of
// the CMS) and automations (Bearer FORMS_ADMIN_TOKEN) use the same routes.
import { finishGoogle } from '../access/google.ts'
import { SESSION, sessionPerson } from '../access/people.ts'
import { hasPushAccess } from '../edge/github-access.ts'
import { LABEL_ID, LABELS_SQL, labels, readAnnotation, saveAnnotation, saveLabel } from './annotations.ts'
import { STUCK_ATTEMPTS, closeCopy, findCopy, otherAccount, purgeFiles, retryByHand, warnExpiring } from './copies.ts'
import { WAIT_UNTIL_MS, dispatch } from './dispatch.ts'
import { FormsError, jsonResponse, jsonTextResponse, timingSafeEqual } from './http.ts'
import { connectRef, finishConnect, googleConfigured, listGrants, startConnect, stateKind } from './grants.ts'
import { safeFileName } from './intake.ts'
import { loadSubmission, queueResend, replaceReleasedJob, requireDatabase, resolveHeld } from './store.ts'
import { UNCONFIGURED, resolveRelease } from './delivery.ts'
import { resolveAccountId } from '../mail/accounts.ts'
import type { CopyState } from './copies.ts'
import type { Mailer } from '../mail/index.ts'
import type { DriveFileRow, Env, Fetch, FormJobAuthority, FormJobRow, FormSpec, Manifest, Now, StoredFile, SubmissionRow, WaitContext } from '../types.ts'

type CountRow = { n: number }
type PublicJobRow = Pick<FormJobRow, 'channel' | 'state' | 'last_error' | 'attempts' | 'updated_at'>
type JobViewRow = PublicJobRow & Pick<FormJobRow, 'submission_id'>
type JobDetailRow = PublicJobRow & Pick<FormJobRow, 'id' | 'authority' | 'provider_ref'> & {
  provider: string | null
  account: string | null
  via_fallback: number
  recipients: string | null
  files_mode: string | null
}
type SubmissionListRow = Pick<SubmissionRow, 'id' | 'form_key' | 'page' | 'status' | 'created_at'> & {
  files: number
  state: FormJobRow['state'] | 'review' | 'discarded' | null
  note: string | null
  labels: string
  preview: string | null
  copy: CopyState | null
  cells?: string | null
  g?: string | number | null
}
type DeliveryContext = { env: Env, manifest: Manifest, mailer: Mailer }
type AuthOptions = { manifest: Manifest, fetch: Fetch, now: Now }
type AdminOptions = AuthOptions & {
  request: Request
  env: Env
  ctx?: WaitContext | null
  path: string
  providers: Mailer
}

const DAY_MS = 24 * 3600 * 1000
const PAGE_SIZE = 50
const PAGE_MAX = 100
const CELL_MAX = 300
const DELETE_MAX = 50
// KV deletes per batch call (KV Free: 1,000 deletes a day per account); bytes
// beyond it expire with their 90-day TTL.
const KV_DELETE_MAX = 100
// Jobs that need a person: failures (except discards) and holds that are not
// the expected ones (review queue, delivery disabled on previews).
const ATTENTION = `(j.state = 'failed' AND IFNULL(j.last_error, '') <> 'discarded')
  OR (j.state = 'held' AND IFNULL(j.last_error, '') NOT IN ('review', 'delivery_disabled'))`
// Copies to Drive that keep failing, and files that expired without one.
const STUCK = `(c.state = 'lost' OR (c.state IN ('pending', 'leased') AND (c.attempts >= ${STUCK_ATTEMPTS} OR c.warned > 0)))`
const REVIEW = "j.state = 'held' AND j.last_error = 'review'"
// Views select submissions through their jobs (index on state).
const VIEWS: Record<string, string> = {
  all: '1 = 1',
  attention: `s.id IN (SELECT j.submission_id FROM forms_jobs j WHERE j.state IN ('failed', 'held') AND (${ATTENTION})
    UNION SELECT c.submission_id FROM forms_drive_copies c WHERE ${STUCK})`,
  review: `s.id IN (SELECT j.submission_id FROM forms_jobs j WHERE ${REVIEW})`
}
export function adminRepo (env: Env, manifest: Pick<Manifest, 'repo'>) {
  const repo = env.FORMS_ADMIN_REPO || manifest.repo || ''
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : ''
}

// 'token': automation. 'github': a person with push access to the site repository, the same
// permission the CMS needs to publish. 'editor' and 'forms': a person of the site's own list
// (server/access/), with everything or with only what the forms receive.
export type Actor = 'token' | 'github' | 'editor' | 'forms'

// Someone who may change the site: the CMS, the mail accounts and deleting data.
export const isEditor = (actor: Actor): boolean => actor === 'github' || actor === 'editor'

export async function authorize (request: Request, env: Env, { manifest, fetch, now }: AuthOptions): Promise<Actor> {
  const header = request.headers.get('authorization') || ''
  const [, scheme, credential] = header.match(/^(Bearer|GitHub)\s+(\S{20,400})$/i) || []
  if (!scheme) throw new FormsError('unauthorized', 401)
  if (scheme.toLowerCase() === 'bearer') {
    const token = env.FORMS_ADMIN_TOKEN
    if (typeof token === 'string' && token.length >= 32 && timingSafeEqual(credential, token)) return 'token'
    throw new FormsError('unauthorized', 401)
  }
  if (SESSION.test(credential)) {
    if (!manifest.access) throw new FormsError('unauthorized', 401)
    return (await sessionPerson(requireDatabase(env), credential, now())).role
  }
  const repo = adminRepo(env, manifest)
  if (!repo) throw new FormsError('admin_repo_unset', 503)
  let ok
  try {
    ok = await hasPushAccess(repo, credential, { fetch, now, userAgent: 'solea-forms' })
  } catch {
    throw new FormsError('github_unavailable', 503)
  }
  if (!ok) throw new FormsError('unauthorized', 401)
  return 'github'
}

const parse = <T>(text: string | null | undefined, fallback: T): T => {
  try {
    return JSON.parse(text!)
  } catch {
    return fallback
  }
}

const publicJob = (job: PublicJobRow) => ({
  channel: job.channel,
  state: job.state,
  reason: job.last_error || null,
  attempts: job.attempts,
  updatedAt: job.updated_at
})

// Counted from the jobs side: the state index reads only the jobs counted.
const attentionCount = (db: D1Database) => db.prepare(`SELECT COUNT(*) AS n FROM (
  SELECT j.submission_id FROM forms_jobs j WHERE j.state IN ('failed', 'held') AND (${ATTENTION})
  UNION SELECT c.submission_id FROM forms_drive_copies c WHERE ${STUCK})`)
const reviewCount = (db: D1Database) => db.prepare(`SELECT COUNT(DISTINCT j.submission_id) AS n FROM forms_jobs j WHERE ${REVIEW}`)

// One D1 per project (README): the first site to use it is recorded; another
// site's Worker bound to the same database is reported, not mixed in.
async function siteCheck (db: D1Database, site: string) {
  if (!site) return null
  try {
    const [, row] = await db.batch<{ value: string }>([
      db.prepare("INSERT INTO forms_meta (key, value) VALUES ('site', ?) ON CONFLICT DO NOTHING").bind(site),
      db.prepare("SELECT value FROM forms_meta WHERE key = 'site'")
    ])
    const stored = row.results[0]?.value
    return stored && stored !== site ? stored : null
  } catch {
    return null // migration 0003 not applied yet
  }
}

// Last time the backup account sent instead of the main one (cleared on reconnect).
async function fallbackUse (db: D1Database): Promise<unknown> {
  const row = await db.prepare("SELECT value FROM forms_meta WHERE key = 'gmail_fallback'").first<{ value: string }>()
  try {
    return row ? JSON.parse(row.value) : null
  } catch {
    return null
  }
}

async function summary (db: D1Database, env: Env, manifest: Manifest, now: Now) {
  const time = now()
  const [submissions, attention, review, queued, sent, drive, unconfigured, copies] = (await db.batch([
    db.prepare('SELECT COUNT(*) AS total, MIN(created_at) AS oldest FROM forms_submissions'),
    attentionCount(db),
    reviewCount(db),
    db.prepare("SELECT COUNT(*) AS n FROM forms_jobs WHERE state IN ('pending', 'leased')"),
    db.prepare(
      `SELECT json_extract(authority, '$.account') AS account, json_extract(authority, '$.provider') AS provider, COUNT(*) AS sent FROM forms_jobs
       WHERE state = 'sent' AND updated_at >= ? GROUP BY account, provider`
    ).bind(time - DAY_MS),
    db.prepare('SELECT COUNT(*) AS files, SUM(CASE WHEN verified_at IS NULL THEN 1 ELSE 0 END) AS pending FROM forms_drive_files'),
    db.prepare("SELECT COUNT(*) AS n FROM forms_jobs WHERE state = 'held' AND last_error = ?").bind(UNCONFIGURED),
    db.prepare("SELECT COUNT(*) AS n, MIN(expires_at) AS until FROM forms_drive_copies WHERE state IN ('pending', 'leased')")
  ])).map(result => result.results) as [
    { total: number, oldest: number | null }[],
    CountRow[],
    CountRow[],
    CountRow[],
    { account: string | null, provider: string | null, sent: number }[],
    { files: number, pending: number | null }[],
    CountRow[],
    (CountRow & { until: number | null })[]
  ]
  return {
    provider: env.FORMS_PROVIDER || null,
    submissions: submissions[0].total,
    oldest: submissions[0].oldest,
    attention: attention[0].n,
    review: review[0].n,
    queued: queued[0].n,
    sent24h: sent.map(row => ({ account: row.account || null, sent: row.sent, ...(row.provider === 'gmail' ? { gmail: true } : {}) })),
    labels: await labels(db),
    drive: { files: drive[0].files || 0, pending: drive[0].pending || 0 },
    // Submissions with files that Drive has not taken yet, and when the first ones expire.
    copies: { pending: copies[0].n, until: copies[0].until },
    // Owner notices waiting for a mail account (the «Correo» page releases them).
    unconfigured: unconfigured[0].n,
    // Account of the owner notices now (site mail): the Gmail banner only
    // insists while that account is the Gmail reference to connect.
    mailOwner: (await resolveAccountId(env, 'forms.owner'))?.id || null,
    retentionDays: retentionDays(env),
    siteMismatch: await siteCheck(db, manifest.site),
    google: { configured: googleConfigured(env), grants: await listGrants(env), default: connectRef(env), fallback: await fallbackUse(db) },
    quoteForms: quoteForms(manifest)
  }
}

// Cart quote request forms (enrich commerce_quote): the orders panel lists their
// submissions and prefills a proforma with the field names given here.
function quoteForms (manifest: Manifest) {
  return Object.entries(manifest.forms || {})
    .map(([form, ref]): [string, FormSpec] => [form, manifest.specs?.[ref]])
    .filter(([, spec]) => spec?.enrich?.type === 'commerce_quote')
    .map(([form, spec]) => ({ form, lang: spec.lang, cart: spec.enrich!.cart, fields: spec.enrich!.fields && typeof spec.enrich!.fields === 'object' ? spec.enrich!.fields : null }))
}

// Display state of a submission: its owner job (else the only one), with the
// review queue and discards told apart.
const STATE_SQL = `(SELECT CASE WHEN j.state = 'held' AND j.last_error = 'review' THEN 'review'
  WHEN j.state = 'failed' AND j.last_error = 'discarded' THEN 'discarded' ELSE j.state END
  FROM forms_jobs j WHERE j.submission_id = s.id ORDER BY j.channel DESC, j.id LIMIT 1)`
// Value of one field (repeated fields joined, as in the panel).
const FIELD_SQL = "(SELECT group_concat(json_extract(f.value, '$[1]'), ', ') FROM json_each(s.fields) f WHERE json_extract(f.value, '$[0]') = ?)"
const NOTE_SQL = '(SELECT note FROM forms_annotations WHERE submission_id = s.id)'
const LABEL_GROUP_SQL = `CASE json_array_length(${LABELS_SQL})
  WHEN 0 THEN '' WHEN 1 THEN json_extract(${LABELS_SQL}, '$[0]') ELSE ${LABELS_SQL} END`
const LABEL_NAME_SQL = `(SELECT group_concat(name, ', ') FROM (
  SELECT l.name FROM forms_submission_labels a JOIN forms_labels l ON l.id = a.label_id
  WHERE a.submission_id = s.id ORDER BY l.name COLLATE NOCASE, l.id
))`
const OPS = {
  text: ['contains', 'not_contains', 'is', 'is_not', 'empty', 'not_empty'],
  enum: ['is', 'is_not', 'empty', 'not_empty'],
  count: ['empty', 'not_empty'],
  date: ['after', 'before']
}

type SqlPart = { sql: string, params: (number | string)[] }
type Column = SqlPart & { type: keyof typeof OPS, orderSql?: string }

// Table columns: fixed ones and form fields ("f:<name>"). Field names travel
// as bound parameters; nothing from the query string is spliced into SQL.
function column (id: unknown): Column | null {
  if (typeof id !== 'string') return null
  if (id === 'created') return { sql: 's.created_at', params: [], type: 'date' }
  if (id === 'form') return { sql: 's.form_key', params: [], type: 'enum' }
  if (id === 'state') return { sql: STATE_SQL, params: [], type: 'enum' }
  if (id === 'files') return { sql: 'json_array_length(s.files)', params: [], type: 'count' }
  if (id === 'note') return { sql: NOTE_SQL, params: [], type: 'text' }
  if (id === 'label') return { sql: `NULLIF(${LABELS_SQL}, '[]')`, orderSql: LABEL_NAME_SQL, params: [], type: 'enum' }
  if (id.startsWith('f:') && id.length > 2 && id.length <= 202) return { sql: FIELD_SQL, params: [id.slice(2)], type: 'text' }
  return null
}

const likeArg = (value: string) => `%${value.replace(/[\\%_]/g, match => `\\${match}`)}%`

function condition ([id, op, value]: unknown[]): SqlPart {
  const col = column(id)
  if (!col || typeof op !== 'string' || !OPS[col.type].includes(op)) throw new FormsError('invalid_filter')
  const text = typeof value === 'string' ? value.slice(0, 200) : ''
  const expr = `IFNULL(${col.sql}, '')`
  if (id === 'label' && (op === 'is' || op === 'is_not')) {
    if (!LABEL_ID.test(text)) throw new FormsError('invalid_filter')
    return { sql: `${op === 'is_not' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM forms_submission_labels WHERE submission_id = s.id AND label_id = ?)`, params: [text] }
  }
  if (col.type === 'date') {
    if (!/^\d{1,15}$/.test(text)) throw new FormsError('invalid_filter')
    return { sql: `${col.sql} ${op === 'after' ? '>=' : '<'} ?`, params: [...col.params, Number(text)] }
  }
  if (col.type === 'count') return { sql: `${col.sql} ${op === 'empty' ? '=' : '>'} 0`, params: col.params }
  if (op === 'empty' || op === 'not_empty') return { sql: `${expr} ${op === 'empty' ? '=' : '<>'} ''`, params: col.params }
  if (op === 'contains' || op === 'not_contains') return { sql: `${expr} ${op === 'contains' ? '' : 'NOT '}LIKE ? ESCAPE '\\'`, params: [...col.params, likeArg(text)] }
  return { sql: `${expr} ${op === 'is' ? '=' : '<>'} ? COLLATE NOCASE`, params: [...col.params, text] }
}

function parseJson (text: string | null, fallback: unknown): unknown {
  try {
    return text ? JSON.parse(text) : fallback
  } catch {
    throw new FormsError('invalid_filter')
  }
}

// Filters, sort and groups run in D1 over every matching submission, so pages
// and counts are exact; the Worker only parses the page it returns.
function listQuery (url: URL) {
  const params = url.searchParams
  // Own keys only: an inherited name (constructor, toString…) is not a view.
  const view = Object.hasOwn(VIEWS, params.get('view') || '') ? params.get('view')! : 'all'
  const where: SqlPart[] = [{ sql: VIEWS[view], params: [] }]
  const form = (params.get('form') || '').slice(0, 300) || null
  if (form) where.push({ sql: 's.form_key = ?', params: [form] })
  const search = (params.get('q') || '').trim().slice(0, 200)
  if (search) where.push({ sql: "EXISTS (SELECT 1 FROM json_each(s.fields) f WHERE json_extract(f.value, '$[1]') LIKE ? ESCAPE '\\')", params: [likeArg(search)] })
  const filters = parseJson(params.get('filter'), [])
  if (!Array.isArray(filters) || filters.length > 10) throw new FormsError('invalid_filter')
  for (const filter of filters) where.push(condition(Array.isArray(filter) ? filter : []))

  // Old clients use "column:asc"; multiple priorities use JSON pairs.
  const rawSort = params.get('sort') || 'created:desc'
  const [, sortId, sortDir] = rawSort.match(/^(.+):(asc|desc)$/) || [null, rawSort, 'desc']
  const sortPairs = rawSort.startsWith('[') ? parseJson(rawSort, []) : [[sortId, sortDir]]
  if (!Array.isArray(sortPairs) || !sortPairs.length || sortPairs.length > 4) throw new FormsError('invalid_sort')
  const sort = sortPairs.map((pair: unknown) => {
    if (!Array.isArray(pair) || pair.length !== 2) throw new FormsError('invalid_sort')
    const [id, direction]: unknown[] = pair
    const col = id !== 'summary' && column(id)
    if (!col || (direction !== 'asc' && direction !== 'desc')) throw new FormsError('invalid_sort')
    return { ...col, id, dir: direction.toUpperCase() }
  })
  if (new Set(sort.map(col => col.id)).size !== sort.length) throw new FormsError('invalid_sort')
  const groupCol = params.get('group') ? column(params.get('group')) : null
  if (params.get('group') && !groupCol) throw new FormsError('invalid_group')
  let group: (SqlPart & { order: string }) | null = null
  if (groupCol) {
    // Dates group by local day (tz: minutes east of UTC, from the browser).
    const tz = Math.max(-900, Math.min(900, Math.trunc(Number(params.get('tz')) || 0)))
    group = groupCol.type === 'date'
      ? { sql: "date(s.created_at / 1000 + ?, 'unixepoch')", params: [tz * 60], order: 'g DESC' }
      : groupCol.type === 'text'
        ? { sql: `substr(IFNULL(${groupCol.sql}, ''), 1, 100)`, params: groupCol.params, order: "g = '', g COLLATE NOCASE, g" }
        : { sql: params.get('group') === 'label' ? LABEL_GROUP_SQL : `IFNULL(${groupCol.sql}, '')`, params: groupCol.params, order: "g = '', g" }
  }
  return {
    view,
    form,
    where: { sql: where.map(part => `(${part.sql})`).join(' AND '), params: where.flatMap(part => part.params) },
    sort,
    defaultOrder: sort.length === 1 && sort[0].id === 'created' && sort[0].dir === 'DESC',
    group
  }
}

// Previews and cells are cut in SQL: a page never parses whole submissions in
// the Worker (values can reach 20,000 characters each).
const PREVIEW_SQL = `(SELECT group_concat(v, ' · ') FROM (
  SELECT trim(substr(replace(replace(replace(json_extract(f.value, '$[1]'), char(10), ' '), char(13), ' '), char(9), ' '), 1, 60)) AS v
  FROM json_each(s.fields) f
  WHERE substr(json_extract(f.value, '$[0]'), 1, 1) <> '_' AND trim(IFNULL(json_extract(f.value, '$[1]'), '')) <> ''
  ORDER BY f.key LIMIT 3))`
const CELLS_SQL = `(SELECT json_group_array(json_array(json_extract(f.value, '$[0]'), substr(IFNULL(json_extract(f.value, '$[1]'), ''), 1, ${CELL_MAX})))
  FROM json_each(s.fields) f)`

async function list (db: D1Database, url: URL) {
  const query = listQuery(url)
  const params = url.searchParams
  const full = params.get('full') === '1'
  const size = Math.max(1, Math.min(PAGE_MAX, Math.trunc(Number(params.get('limit'))) || PAGE_SIZE))
  // Default order pages by keyset ("<time>|<id>", stable while new submissions
  // arrive); any other order or grouping by offset ("+<n>").
  const before = params.get('before') || ''
  const keyset = query.defaultOrder && !query.group
  const offset = !keyset && /^\+\d{1,7}$/.test(before) ? Number(before.slice(1)) : 0
  const [beforeTime, beforeId] = keyset ? before.split('|') : []
  const cursor = Number.isSafeInteger(Number(beforeTime)) && Number(beforeTime) > 0 && beforeId ? [Number(beforeTime), beforeId] : null
  const first = !cursor && !offset

  const where = cursor
    ? { sql: `${query.where.sql} AND s.created_at <= ? AND (s.created_at < ? OR s.id < ?)`, params: [...query.where.params, cursor[0], cursor[0], cursor[1]] }
    : query.where
  const withFields = Boolean(query.form) || full
  const columns = `s.id, s.form_key, s.page, s.status, s.created_at, json_array_length(s.files) AS files, ${STATE_SQL} AS state,
    ${full ? NOTE_SQL : `substr(${NOTE_SQL}, 1, ${CELL_MAX})`} AS note, ${LABELS_SQL} AS labels,
    (SELECT c.state FROM forms_drive_copies c WHERE c.submission_id = s.id) AS copy, ${PREVIEW_SQL} AS preview${withFields ? `, ${full ? 's.fields' : CELLS_SQL} AS cells` : ''}`
  const sortSelect = query.sort.map((col, index) => `${col.orderSql || col.sql} AS k${index}`).join(', ')
  const sortOrder = query.sort.map((col, index) => `k${index}${col.type === 'text' || col.orderSql ? ' COLLATE NOCASE' : ''} ${col.dir}`)
  // Default order: the created_at index stops after one page. Any other order
  // or grouping ranks every match by its keys alone and computes previews,
  // states and cells only for the page (each costs rows read in D1).
  const statements = [keyset
    ? db.prepare(`SELECT ${columns} FROM forms_submissions s WHERE ${where.sql} ORDER BY s.created_at DESC, s.id DESC LIMIT ${size + 1}`).bind(...where.params)
    : db.prepare(
      `WITH m AS (SELECT s.id AS pid, s.created_at AS c, ${query.group ? query.group.sql : 'NULL'} AS g, ${sortSelect}
         FROM forms_submissions s WHERE ${where.sql}),
       p AS (SELECT pid, g, row_number() OVER (ORDER BY ${[query.group?.order, ...sortOrder, 'c DESC', 'pid DESC'].filter(Boolean).join(', ')}) AS rn
         FROM m ORDER BY rn LIMIT ${size + 1} OFFSET ${offset})
       SELECT ${columns}, p.g AS g FROM p JOIN forms_submissions s ON s.id = p.pid ORDER BY p.rn`
    ).bind(...(query.group?.params || []), ...query.sort.flatMap(col => col.params), ...where.params)
  ]
  // Counts, groups and the columns of a form come with the first page only.
  if (first) {
    statements.push(db.prepare(`SELECT COUNT(*) AS n FROM forms_submissions s WHERE ${where.sql}`).bind(...where.params))
    if (query.group) {
      statements.push(db.prepare(`SELECT g, COUNT(*) AS n FROM (SELECT ${query.group.sql} AS g FROM forms_submissions s WHERE ${where.sql}) GROUP BY g ORDER BY ${query.group.order} LIMIT 200`)
        .bind(...query.group.params, ...where.params))
    }
    if (query.form) {
      statements.push(db.prepare(
        `SELECT json_extract(f.value, '$[0]') AS name, MAX(s.created_at) AS last, MIN(f.key) AS pos
         FROM forms_submissions s, json_each(s.fields) f WHERE s.form_key = ? GROUP BY name ORDER BY last DESC, pos LIMIT 100`
      ).bind(query.form))
    }
  }
  const results = (await db.batch(statements)).map(result => result.results)
  const rows = results[0] as SubmissionListRow[]
  const total = first ? (results[1][0] as CountRow).n : null
  const groups = first && query.group ? results[2] as { g: string | number | null, n: number }[] : null
  const formColumns = first && query.form ? results[query.group ? 3 : 2] as { name: string }[] : null
  const page = rows.slice(0, size)
  const jobs = page.length
    ? (await db.prepare('SELECT submission_id, channel, state, last_error, attempts, updated_at FROM forms_jobs WHERE submission_id IN (SELECT value FROM json_each(?)) ORDER BY channel DESC')
        .bind(JSON.stringify(page.map(row => row.id))).all<JobViewRow>()).results
    : []
  const last = page[page.length - 1]
  // Field values travel as the JSON D1 produced, spliced in unparsed.
  const items = page.map(row => {
    const selected = parse<string[]>(row.labels, [])
    const item = JSON.stringify({
      id: row.id,
      form: row.form_key,
      page: row.page,
      status: row.status,
      state: row.state || null,
      createdAt: row.created_at,
      preview: row.preview || '',
      note: row.note || '',
      label: selected[0] || null,
      labels: selected,
      ...(query.group ? { group: row.g ?? '' } : {}),
      files: row.files || 0,
      copy: row.copy,
      jobs: jobs.filter(job => job.submission_id === row.id).map(publicJob)
    })
    return withFields ? `${item.slice(0, -1)},"fields":${row.cells || '[]'}}` : item
  })
  const meta = JSON.stringify({
    view: query.view,
    items: null,
    next: rows.length > size ? (keyset ? `${last.created_at}|${last.id}` : `+${offset + size}`) : null,
    ...(first ? { total } : {}),
    ...(groups ? { groups: groups.map(row => ({ key: row.g ?? '', count: row.n })) } : {}),
    ...(formColumns ? { columns: formColumns.map(row => String(row.name)) } : {})
  })
  return meta.replace('"items":null', `"items":[${items.join(',')}]`)
}

async function detail (db: D1Database, id: string, delivery: DeliveryContext) {
  const submission = await loadSubmission(db, id)
  if (!submission) throw new FormsError('not_found', 404)
  const reasons = (await db.prepare('SELECT reasons FROM forms_submissions WHERE id = ?').bind(id).first<{ reasons: string }>())?.reasons
  const drive = new Map((await db.prepare('SELECT idx, link, verified_at FROM forms_drive_files WHERE submission_id = ?').bind(id).all<Pick<DriveFileRow, 'idx' | 'link' | 'verified_at'>>()).results.map(row => [row.idx, row]))
  const jobs = (await db.prepare(
    `SELECT id, channel, state, last_error, attempts, updated_at, provider_ref, authority,
       COALESCE(json_extract(sent_via, '$.provider'), json_extract(authority, '$.provider')) AS provider,
       COALESCE(json_extract(sent_via, '$.account'), json_extract(authority, '$.account')) AS account, sent_via IS NOT NULL AS via_fallback,
       json_extract(authority, '$.to') AS recipients, json_extract(authority, '$.files.mode') AS files_mode
     FROM forms_jobs WHERE submission_id = ? ORDER BY channel DESC, updated_at DESC, rowid DESC`
  ).bind(id).all<JobDetailRow>()).results
  const owner = jobs.filter(job => job.channel === 'owner')
  const previouslySent = owner.find(job => job.state === 'sent')
  const current = previouslySent && !owner.some(job => job.state !== 'sent' && job.last_error !== 'discarded') &&
    await resolveRelease({ ...delivery, channel: 'owner', stored: JSON.parse(previouslySent.authority) as FormJobAuthority, submission, resend: true })
  const copy = await findCopy(db, id)
  const other = copy && ['pending', 'closed'].includes(copy.state) ? await otherAccount({ env: delivery.env, db, providers: delivery.mailer }, id) : null
  return {
    id: submission.id,
    form: submission.form_key,
    page: submission.page,
    status: submission.status,
    reasons: parse<string[]>(reasons, []),
    createdAt: submission.created_at,
    fields: submission.fields,
    ...await readAnnotation(db, id),
    resend: current ? {
      job: previouslySent!.id,
      account: current.account,
      provider: current.provider,
      anchor: current.ref,
      missingFiles: Boolean(submission.files_purged_at && submission.files.some(file => !drive.get(file.index)?.verified_at))
    } : null,
    files: submission.files.map(file => ({
      index: file.index,
      field: file.field,
      name: safeFileName(file.name),
      type: file.type,
      size: file.size,
      stored: !submission.files_purged_at,
      drive: drive.has(file.index) ? { link: drive.get(file.index)!.link || null, verified: Boolean(drive.get(file.index)!.verified_at) } : null
    })),
    copy: copy && { state: copy.state, reason: copy.last_error, attempts: copy.attempts, nextAt: copy.next_attempt_at, until: copy.expires_at, other },
    jobs: jobs.map(job => ({
      ...publicJob(job),
      id: job.id,
      provider: job.provider,
      account: job.account || null,
      ...(job.via_fallback ? { fallback: true } : {}),
      recipients: job.channel === 'owner' ? parse<string[] | null>(job.recipients, []) : [],
      filesMode: job.files_mode || null,
      ref: job.provider_ref || null
    }))
  }
}

async function resendOwner ({ db, env, manifest, mailer, source, request, now }: DeliveryContext & { db: D1Database, source: string, request: Request, now: Now }) {
  if (env.FORMS_PROVIDER === 'hold') throw new FormsError('delivery_disabled', 409)
  if (Number(request.headers.get('content-length') || 0) > 1024) throw new FormsError('payload_too_large', 413)
  const input = await request.json<{ id?: unknown, anchor?: unknown, account?: unknown, provider?: unknown }>().catch(() => null)
  if (typeof input?.id !== 'string' || !LABEL_ID.test(input.id)) throw new FormsError('invalid_resend')
  const row = await db.prepare("SELECT submission_id, authority FROM forms_jobs WHERE id = ? AND channel = 'owner' AND state = 'sent'").bind(source).first<Pick<FormJobRow, 'submission_id' | 'authority'>>()
  if (!row) throw new FormsError('resend_unavailable', 409)
  const id = `${row.submission_id}:owner:${input.id}`
  if (await db.prepare('SELECT id FROM forms_jobs WHERE id = ?').bind(id).first<{ id: string }>()) return null
  const submission = await loadSubmission(db, row.submission_id)
  const authority = submission && await resolveRelease({ env, manifest, mailer, channel: 'owner', stored: JSON.parse(row.authority) as FormJobAuthority, submission, resend: true })
  if (!authority) throw new FormsError(UNCONFIGURED, 409)
  if (authority.ref !== input.anchor || authority.account !== input.account || authority.provider !== input.provider) throw new FormsError('resend_account_changed', 409)
  if (!await queueResend(db, { source, submissionId: row.submission_id, id, authority, now: now() })) {
    if (await db.prepare('SELECT id FROM forms_jobs WHERE id = ?').bind(id).first<{ id: string }>()) return null
    throw new FormsError('resend_unavailable', 409)
  }
  return row.submission_id
}

// RFC 6266/5987: an ASCII fallback plus the exact UTF-8 name ('()* encoded too).
function contentDisposition (name: string) {
  const clean = safeFileName(name)
  const ascii = clean.replace(/[^\x20-\x7e]|["%;\\]/g, '_')
  const exact = encodeURIComponent(clean).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`
}

async function download (db: D1Database, kv: KVNamespace | undefined, id: string, index: number) {
  const submission = await loadSubmission(db, id)
  const file = submission?.files.find(item => item.index === index)
  if (!file) throw new FormsError('not_found', 404)
  if (submission!.files_purged_at || !kv) throw new FormsError('file_purged', 410)
  const stream = await kv.get(file.key, 'stream')
  if (!stream) throw new FormsError('file_purged', 410)
  // Never rendered by the browser: always a download, sandboxed.
  return new Response(stream, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': contentDisposition(file.name),
      'content-length': String(file.size),
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff'
    }
  })
}

export function retentionDays (env: Env) {
  const days = Number(env.FORMS_RETENTION_DAYS)
  return Number.isInteger(days) && days > 0 ? days : null
}

// Deleting is final: jobs, Drive references and the submission go in one
// transaction, and only for submissions without a job queued or being sent
// (checked inside it, so a release at the same moment cannot slip through).
// KV bytes go afterwards; if that fails, their 90-day TTL removes them.
// Files already copied to Drive stay in the sender's Drive.
// A copy to Drive under way also keeps its submission; `copies`: states that keep it.
export async function deleteSubmissions (db: D1Database, kv: KVNamespace | undefined, ids: string[], copies: CopyState[] = ['leased']) {
  const list = JSON.stringify(ids)
  const inList = 'SELECT value FROM json_each(?1)'
  const busyList = `SELECT submission_id FROM forms_jobs WHERE state IN ('pending', 'leased') AND submission_id IN (${inList})
    UNION SELECT submission_id FROM forms_drive_copies WHERE state IN (${copies.map(state => `'${state}'`).join(', ')}) AND submission_id IN (${inList})`
  const [, , , removed, remaining] = await db.batch([
    db.prepare(`DELETE FROM forms_drive_copies WHERE submission_id IN (${inList})
      AND submission_id NOT IN (${busyList})`).bind(list),
    db.prepare(`DELETE FROM forms_jobs WHERE submission_id IN (${inList})
      AND submission_id NOT IN (${busyList})`).bind(list),
    db.prepare(`DELETE FROM forms_drive_files WHERE submission_id IN (${inList})
      AND NOT EXISTS (SELECT 1 FROM forms_jobs j WHERE j.submission_id = forms_drive_files.submission_id)`).bind(list),
    db.prepare(`DELETE FROM forms_submissions WHERE id IN (${inList})
      AND NOT EXISTS (SELECT 1 FROM forms_jobs j WHERE j.submission_id = forms_submissions.id) RETURNING id, files, files_purged_at`).bind(list),
    db.prepare(`SELECT id FROM forms_submissions WHERE id IN (${inList})`).bind(list)
  ]) as [
    D1Result<unknown>,
    D1Result<unknown>,
    D1Result<unknown>,
    D1Result<Pick<SubmissionRow, 'id' | 'files_purged_at'> & { files: string }>,
    D1Result<{ id: string }>
  ]
  const keys = removed.results.filter(row => !row.files_purged_at).flatMap(row => parse<StoredFile[]>(row.files, []).map(file => file.key))
  if (kv) await Promise.all(keys.slice(0, KV_DELETE_MAX).map(key => kv.delete(key).catch(() => {})))
  const deleted = removed.results.map(row => row.id)
  const busy = remaining.results.map(row => row.id)
  return { deleted, busy, missing: ids.filter(id => !deleted.includes(id) && !busy.includes(id)) }
}

// Retention (FORMS_RETENTION_DAYS): only submissions whose jobs are all
// closed are deleted: sent, or failed on purpose (discarded). Held and failed
// ones wait for a person, and so do files that Drive has not taken.
export async function pruneSubmissions (db: D1Database, kv: KVNamespace | undefined, env: Env, now: Now, limit = 20) {
  const days = retentionDays(env)
  if (!days) return 0
  const ids = (await db.prepare(
    `SELECT id FROM forms_submissions s WHERE created_at < ?
     AND NOT EXISTS (SELECT 1 FROM forms_jobs j WHERE j.submission_id = s.id AND (j.state IN ('pending', 'leased', 'held') OR ${ATTENTION}))
     AND NOT EXISTS (SELECT 1 FROM forms_drive_copies c WHERE c.submission_id = s.id AND c.state <> 'closed')
     ORDER BY created_at LIMIT ?`
  ).bind(now() - days * DAY_MS, limit).all<{ id: string }>()).results.map(row => row.id)
  // A job queued since the SELECT keeps its submission (busy), nothing else.
  return ids.length ? (await deleteSubmissions(db, kv, ids, ['pending', 'leased', 'lost'])).deleted.length : 0
}

// Only placeholders and jobs with a definitive provider rejection may use a
// new account at release. Unknown delivery outcomes retain their authority.
export async function releaseOrDiscard ({ db, env, mailer, manifest, id, action, now }: DeliveryContext & { db: D1Database, id: string, action: 'release' | 'discard', now: Now }) {
  if (action === 'release') {
    if (env.FORMS_PROVIDER === 'hold') throw new FormsError('delivery_disabled', 409)
    const row = await db.prepare("SELECT submission_id, channel, authority, last_error FROM forms_jobs WHERE id = ? AND state IN ('held', 'failed') AND IFNULL(last_error, '') <> 'discarded'").bind(id).first<Pick<FormJobRow, 'submission_id' | 'channel' | 'authority' | 'last_error'>>()
    if (!row) return false
    const stored: FormJobAuthority = JSON.parse(row.authority)
    if (stored.provider === 'pending' || stored.provider === 'hold' || (stored.provider === 'brevo' && row.last_error === 'brevo_rejected_400')) {
      const submission = await loadSubmission(db, row.submission_id)
      const authority = submission && await resolveRelease({ env, mailer, channel: row.channel, stored, submission, manifest, resend: stored.files?.mode === 'resend' })
      if (!authority) throw new FormsError(UNCONFIGURED, 409)
      return replaceReleasedJob(db, id, row, authority, now())
    }
  }
  return resolveHeld(db, id, action, now())
}

export async function admin ({ request, env, ctx, path, manifest, providers, fetch, now }: AdminOptions) {
  // Google redirects the browser here: the signed state is the credential.
  if (path === 'google/callback' && request.method === 'GET') return await (stateKind(request) === 'access' ? finishGoogle({ request, env, manifest, fetch, now }) : finishConnect({ request, env, fetch, now }))
  const actor = await authorize(request, env, { manifest, fetch, now })
  const db = requireDatabase(env)
  const kv = env.FORMS_FILES
  const method = request.method
  // The automation token drains and decides; reading or deleting data needs a person.
  if (actor === 'token' && !(method === 'POST' && (path === 'dispatch' || path === 'retention' || path.startsWith('jobs/')))) throw new FormsError('forbidden', 403)
  const url = new URL(request.url)
  if (path === 'google/connect' && method === 'POST') {
    if (!isEditor(actor)) throw new FormsError('forbidden', 403)
    return jsonResponse(await startConnect({ request, env, now, origins: manifest.origins }))
  }
  const submission = path.match(/^submissions\/([A-Za-z0-9-]{16,64})(?:\/(delete|annotation|copy\/retry|copy\/close|files\/(\d{1,2})))?$/)

  if (method === 'GET') {
    if (path === 'summary') {
      const data = await summary(db, env, manifest, now)
      // The accounts that send the mail are not for whoever only attends the forms.
      return jsonResponse({ ...data, ...(actor === 'forms' ? { google: null, mailOwner: null, sent24h: [] } : {}), actor })
    }
    // Who is asking, and the links that are not in the public help.
    if (path === 'panel') return jsonResponse({ actor, links: isEditor(actor) ? manifest.links ?? [] : [] })
    if (path === 'submissions') return jsonTextResponse(await list(db, url))
    if (path === 'forms') {
      const forms = (await db.prepare('SELECT form_key, page, COUNT(*) AS total, MAX(created_at) AS last FROM forms_submissions GROUP BY form_key, page ORDER BY last DESC LIMIT 100').all<Pick<SubmissionRow, 'form_key' | 'page'> & { total: number, last: number }>()).results
      return jsonResponse({ forms: forms.map(row => ({ form: row.form_key, page: row.page, total: row.total, last: row.last })) })
    }
    if (submission && !submission[2]) return jsonResponse(await detail(db, submission[1], { env, manifest, mailer: providers }))
    if (submission?.[3] !== undefined) return download(db, kv, submission[1], Number(submission[3]))
    throw new FormsError('not_found', 404)
  }
  if (method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' })
  // Whoever only attends the forms notes, labels and lets through what is under review. Nothing
  // that deletes: discarding a notice also deletes its files.
  if (actor === 'forms' && !(submission?.[2] === 'annotation' || path === 'labels' || path === 'dispatch' || submission?.[2] === 'copy/retry' || /^jobs\/[^/]+\/release$/.test(path))) throw new FormsError('forbidden', 403)

  if (submission?.[2] === 'annotation' || path === 'labels') {
    if (Number(request.headers.get('content-length') || 0) > 32768) throw new FormsError('payload_too_large', 413)
    const body = await request.json<Record<string, unknown>>().catch(() => null)
    if (path === 'labels') return jsonResponse({ id: await saveLabel(db, body) })
    await saveAnnotation(db, submission![1], body)
    return jsonResponse({ ok: true })
  }
  const label = path.match(/^labels\/([^/]+)\/delete$/)?.[1]
  if (label && LABEL_ID.test(label)) {
    const deleted = await db.prepare('DELETE FROM forms_labels WHERE id = ?').bind(label).run()
    if (!deleted.meta.changes) throw new FormsError('not_found', 404)
    return jsonResponse({ ok: true })
  }

  if (path === 'dispatch') {
    const result = await dispatch({ env, db, kv, providers, now, limit: 3 })
    const pruned = await pruneSubmissions(db, kv, env, now, 5)
    await warnExpiring({ env, db, providers, now, site: env.FORMS_SITE || manifest.site })
    const counts = await attentionCount(db).first<CountRow>()
    return jsonResponse({ ...result, pruned, attention: counts!.n })
  }
  if (path === 'retention') return jsonResponse({ deleted: await pruneSubmissions(db, kv, env, now), retentionDays: retentionDays(env) })
  if (submission?.[2] === 'copy/close') {
    if (!await closeCopy(db, submission[1], now())) throw new FormsError('copy_not_waiting', 409)
    return jsonResponse({ ok: true })
  }
  if (submission?.[2] === 'copy/retry') {
    if (env.FORMS_PROVIDER === 'hold') throw new FormsError('delivery_disabled', 409)
    // Without an account, the copy goes on to the one it was meant for.
    const account = (await request.json<{ account?: unknown } | null>().catch(() => null))?.account
    if (account !== undefined && typeof account !== 'string') throw new FormsError('invalid_account', 400)
    // Sending old files to another account is a change of the site.
    if (account && !isEditor(actor)) throw new FormsError('forbidden', 403)
    const started = await retryByHand({ env, db, kv, providers, now }, submission[1], { account, timeoutMs: 25000 })
    if (!started) throw new FormsError('copy_not_waiting', 409)
    const work = started.work.catch((error: { name?: unknown, message?: unknown } | null | undefined) => console.error('forms_drive_copy_error', error?.name, String(error?.message).slice(0, 200)))
    if (ctx?.waitUntil) ctx.waitUntil(work)
    else await work
    return jsonResponse({ ok: true })
  }
  if (submission?.[2] === 'delete') {
    const result = await deleteSubmissions(db, kv, [submission[1]])
    if (result.busy.length) throw new FormsError('submission_busy', 409)
    if (!result.deleted.length) throw new FormsError('not_found', 404)
    return jsonResponse({ ok: true })
  }
  // Several at once: { ids: [...] }, up to DELETE_MAX, result per id.
  if (path === 'submissions/delete') {
    if (Number(request.headers.get('content-length') || 0) > 8192) throw new FormsError('payload_too_large', 413)
    const body = await request.json<Record<string, unknown>>().catch(() => null)
    const ids = Array.isArray(body?.ids) ? [...new Set<unknown>(body.ids)] : null
    if (!ids?.length || ids.length > DELETE_MAX || !ids.every((id): id is string => typeof id === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(id))) throw new FormsError('invalid_ids')
    return jsonResponse(await deleteSubmissions(db, kv, ids))
  }
  const job = path.match(/^jobs\/([A-Za-z0-9-]{16,64}:(owner|confirmation)(?::[a-f0-9-]{36})?)\/(release|discard|resend)$/)
  if (job) {
    const [, id, channel, action] = job
    let submissionId: string | null = id.split(':')[0]
    if (action === 'resend') {
      if (!isEditor(actor)) throw new FormsError('forbidden', 403)
      submissionId = await resendOwner({ db, env, manifest, mailer: providers, source: id, request, now })
    } else {
      if (!await releaseOrDiscard({ db, env, mailer: providers, manifest, id, action: action as 'release' | 'discard', now })) throw new FormsError('job_not_held', 409)
      if (action === 'discard' && channel === 'owner' && id === `${submissionId}:owner`) {
        // The submission may have been deleted meanwhile: its files went with it.
        const row = await loadSubmission(db, submissionId)
        if (row) await purgeFiles(db, kv, row, now)
      }
    }
    if (submissionId && action !== 'discard') {
      // Send right away; the scheduled drain picks up whatever does not finish.
      const work = dispatch({ env, db, kv, providers, now, submissionId, limit: 2, deadline: now() + WAIT_UNTIL_MS })
        .catch((error: { name?: unknown, message?: unknown } | null | undefined) => console.error('forms_dispatch_error', error?.name, String(error?.message).slice(0, 200)))
      if (ctx?.waitUntil) ctx.waitUntil(work)
      else await work
    }
    return jsonResponse({ ok: true })
  }
  throw new FormsError('not_found', 404)
}

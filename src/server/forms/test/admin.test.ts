import assert from 'node:assert/strict'
import { afterAll as after, beforeAll as before, beforeEach, describe, test } from 'vitest'
import { createFormsWorker } from '../worker.ts'
import { ADMIN_TOKEN, createBindings, createFakeGoogle, credentials, manifest, submitRequest, uploadRequest, withLength } from './helpers.ts'
import type { Env, Fetch, FormJobRow, FormSpec, ParsedSubmission, StoredFile } from '../../types.ts'
import type { SubmitOptions, TestField } from './helpers.ts'

const REPO = 'acme/web'
const PUSH = 'gho_pushAccessToken0000000000000000000'
const READ = 'gho_readOnlyToken000000000000000000000'
const OTHER_APP = 'gho_otherAppReadUserToken0000000000000'
// People's tokens of a GitHub App: the one of the CMS, one that only reads and one of another owner.
const APP_TOKENS: Record<string, { id?: number, account: { login: string }, permissions: Record<string, string>, suspended_at: string | null }> = {
  ghu_appThatWrites0000000000000000000000: { id: 7, account: { login: 'Acme' }, permissions: { contents: 'write' }, suspended_at: null },
  ghu_appInOtherRepository000000000000000: { id: 8, account: { login: 'acme' }, permissions: { contents: 'write' }, suspended_at: null },
  ghu_appThatOnlyReads0000000000000000000: { account: { login: 'acme' }, permissions: { contents: 'read' }, suspended_at: null },
  ghu_appOfAnotherOwner000000000000000000: { account: { login: 'other' }, permissions: { contents: 'write' }, suspended_at: null },
  ghu_appThatIsSuspended00000000000000000: { account: { login: 'acme' }, permissions: { contents: 'write' }, suspended_at: '2026-01-01T00:00:00Z' }
}

let bindings: Awaited<ReturnType<typeof createBindings>>
let google: ReturnType<typeof createFakeGoogle>
let github: { calls: string[], down: boolean }
let clock: number
let worker: ReturnType<typeof createFormsWorker>
let env: Env

const now = () => clock
const footer = { page: '/es/', form: 'form-footer' }
const cv = { page: '/es/empleo/', form: 'form-cv' }

// GitHub REST: repository permissions per token; counts calls.
function fakeFetch (url: Parameters<Fetch>[0], init: RequestInit = {}) {
  const href = String(url)
  if (!href.startsWith('https://api.github.com/')) return google.fetch(url, init)
  github.calls.push(href)
  if (github.down) return Promise.reject(new TypeError('fetch failed'))
  const token = String((init.headers as Record<string, string> | undefined)?.authorization).replace('Bearer ', '')
  if (APP_TOKENS[token]) {
    if (href.includes('/repositories?')) return Promise.resolve(Response.json({ repositories: [{ full_name: href.includes('/installations/7/') ? 'Acme/Web' : 'acme/other' }] }))
    return Promise.resolve(href.endsWith('/user/installations?per_page=100')
      ? Response.json({ total_count: 1, installations: [APP_TOKENS[token]] })
      : Response.json({ full_name: REPO, permissions: { push: true } }, { headers: { 'x-oauth-scopes': '' } }))
  }
  const permissions = ({ [PUSH]: { pull: true, push: true }, [READ]: { pull: true, push: false }, [OTHER_APP]: { pull: true, push: true } } as Record<string, { pull: boolean, push: boolean }>)[token]
  if (!permissions) return Promise.resolve(new Response('{"message":"Bad credentials"}', { status: 401 }))
  if (href !== `https://api.github.com/repos/${REPO}`) return Promise.resolve(new Response('{}', { status: 404 }))
  // OAuth tokens list their scopes; another app's token of a maintainer has push in permissions, not repo scope.
  return Promise.resolve(Response.json({ full_name: REPO, permissions }, { headers: { 'x-oauth-scopes': token === OTHER_APP ? 'read:user, user:email' : 'repo, user:email' } }))
}

async function send (fields: TestField[], options: SubmitOptions = {}) {
  const submissionId = crypto.randomUUID()
  const plain: TestField[] = []
  let index = 0
  for (const [name, value, fileName] of fields) {
    if (!(value instanceof Blob)) {
      plain.push([name, value])
      continue
    }
    await worker.fetch(await uploadRequest(value, { ...options, id: submissionId, field: name, index, fileName }), env, null)
    plain.push([name, String(index++)])
  }
  const { request } = submitRequest(plain, { ...options, id: submissionId, ip: `198.51.100.${Math.floor(Math.random() * 250)}` })
  const response = await worker.fetch(await withLength(request), env, null)
  assert.equal(response.status, 200)
  return submissionId
}

interface AdminCallOptions {
  method?: string
  auth?: string | null
  json?: Record<string, unknown>
}

interface AdminSummary {
  actor: string
  submissions: number
  attention: number
  review: number
  sent24h: { account: string, sent: number, gmail: boolean }[]
  retentionDays: number | null
  siteMismatch: string | null
  labels: { id: string, name: string, color: string }[]
  quoteForms: { form: string, lang: string, cart: string, fields: Record<string, string> }[]
}

interface SubmissionList {
  items: {
    id: string
    preview: string
    fields?: ParsedSubmission['fields']
    state: string
    note: string
    label: string | null
    group?: string
  }[]
  next: string | null
  total: number
  columns?: string[]
  groups?: { key: string, count: number }[]
}

interface SubmissionDetail {
  fields: ParsedSubmission['fields']
  jobs: { channel: string, state: string, reason: string | null, recipients: string[] }[]
  files: { name: string, size: number, stored: boolean }[]
  note: string
  label: string | null
  labels: string[]
}

const call = async <Body = unknown>(path: string, { method = 'GET', auth = `GitHub ${PUSH}`, json }: AdminCallOptions = {}) => {
  const headers = { ...(auth ? { authorization: auth } : {}), ...(json ? { 'content-type': 'application/json' } : {}) }
  const response = await worker.fetch(new Request(`https://example.test/api/forms/admin/${path}`, { method, headers, body: json ? JSON.stringify(json) : undefined }), env, null)
  return { status: response.status, headers: response.headers, body: (response.headers.get('content-type')?.startsWith('application/json') ? await response.json<Body>() : await response.arrayBuffer()) as Body }
}
const jobState = async (id: string, channel = 'owner') => (await bindings.db.prepare('SELECT state, last_error FROM forms_jobs WHERE id = ?').bind(`${id}:${channel}`).first<Pick<FormJobRow, 'state' | 'last_error'>>())!

before(async () => { bindings = await createBindings() })
after(async () => { await bindings.dispose() })
beforeEach(async () => {
  for (const table of ['forms_drive_copies', 'forms_drive_files', 'forms_drive_folders', 'forms_uploads', 'forms_jobs', 'forms_submissions', 'forms_labels', 'forms_rate']) await bindings.db.prepare(`DELETE FROM ${table}`).run()
  google = createFakeGoogle()
  github = { calls: [], down: false }
  clock += 3_600_000 // a new hour per test: the GitHub cache never leaks between tests
  worker = createFormsWorker({ ...manifest, repo: REPO }, { fetch: fakeFetch, now })
  env = {
    FORMS_DB: bindings.db,
    FORMS_FILES: bindings.kv,
    FORMS_PROVIDER: 'gmail',
    FORMS_GMAIL_CREDENTIALS: JSON.stringify(credentials),
    FORMS_GMAIL_DEFAULT: 'main',
    FORMS_ADMIN_TOKEN: ADMIN_TOKEN
  }
})
clock = 1_800_000_000_000

describe('panel auth', () => {
  test('GitHub push access or the admin token; nothing else', async () => {
    assert.equal((await call('summary', { auth: null })).status, 401)
    assert.equal((await call('summary', { auth: `GitHub ${READ}` })).status, 401)
    assert.equal((await call('summary', { auth: 'GitHub gho_unknownToken0000000000000000000000' })).status, 401)
    assert.equal((await call('summary', { auth: `Bearer ${PUSH}` })).status, 401)
    assert.equal((await call('summary', { auth: `GitHub ${OTHER_APP}` })).status, 401)
    const [writes, ...others] = Object.keys(APP_TOKENS)
    assert.equal((await call('summary', { auth: `GitHub ${writes}` })).status, 200)
    for (const token of others) assert.equal((await call('summary', { auth: `GitHub ${token}` })).status, 401, token)
    const person = await call<AdminSummary>('summary')
    assert.equal(person.status, 200)
    assert.equal(person.body.actor, 'github')
    assert.equal(person.headers.get('cache-control'), 'private, no-store')
    // The automation token drains and decides; it cannot read or delete data.
    assert.equal((await call('summary', { auth: `Bearer ${ADMIN_TOKEN}` })).status, 403)
    assert.equal((await call('dispatch', { method: 'POST', auth: `Bearer ${ADMIN_TOKEN}` })).status, 200)
  })

  test('a positive check is cached for minutes; GitHub down is 503, not access', async () => {
    await call('summary')
    await call('submissions')
    assert.equal(github.calls.length, 1)
    clock += 6 * 60 * 1000
    github.down = true
    assert.equal((await call('summary')).status, 503)
    assert.equal((await call('dispatch', { method: 'POST', auth: `Bearer ${ADMIN_TOKEN}` })).status, 200)
  })

  test('denials are cached for a minute; malformed tokens never reach GitHub', async () => {
    const unknown = 'GitHub gho_unknownToken0000000000000000000000'
    assert.equal((await call('summary', { auth: unknown })).status, 401)
    assert.equal((await call('summary', { auth: unknown })).status, 401)
    assert.equal(github.calls.length, 1)
    assert.equal((await call('summary', { auth: 'GitHub not-a-github-token-at-all-000' })).status, 401)
    assert.equal(github.calls.length, 1)
    clock += 61 * 1000
    assert.equal((await call('summary', { auth: unknown })).status, 401)
    assert.equal(github.calls.length, 2)
  })

  test('the repository comes from the manifest or FORMS_ADMIN_REPO', async () => {
    env.FORMS_ADMIN_REPO = 'acme/other'
    assert.equal((await call('summary')).status, 401)
    delete env.FORMS_ADMIN_REPO
    worker = createFormsWorker(manifest, { fetch: fakeFetch, now })
    assert.equal((await call('summary')).status, 503)
    assert.equal((await call<{ error: string }>('summary')).body.error, 'admin_repo_unset')
  })
})

describe('panel data', () => {
  test('summary, views and detail show what needs a person', async () => {
    const ok = await send([['Email', 'a@example.org']], footer)
    const spam = await send([['Email', 'b@example.org'], ['Mensaje', 'casino']], { page: '/es/contacto/', form: 'form-contacto' })
    google.state.sendMode = '503'
    const ambiguous = await send([['Email', 'c@example.org']], footer)
    assert.equal((await jobState(ambiguous)).state, 'held')

    const summary = (await call<AdminSummary>('summary')).body
    assert.equal(summary.submissions, 3)
    assert.equal(summary.attention, 1)
    assert.equal(summary.review, 1)
    assert.deepEqual(summary.sent24h, [{ account: 'sender@example.test', sent: 1, gmail: true }])
    assert.equal(summary.retentionDays, null)

    const all = (await call<SubmissionList>('submissions')).body
    assert.deepEqual(all.items.map(item => item.id).sort(), [ok, spam, ambiguous].sort())
    assert.equal(all.next, null)
    assert.deepEqual((await call<SubmissionList>('submissions?view=attention')).body.items.map(item => item.id), [ambiguous])
    assert.deepEqual((await call<SubmissionList>('submissions?view=review')).body.items.map(item => item.id), [spam])
    assert.equal((await call<SubmissionList>('submissions?view=review')).body.items[0].preview, 'b@example.org · casino')
    // An inherited property name is not a view: it falls back to all.
    assert.equal((await call<SubmissionList>('submissions?view=constructor')).body.items.length, 3)

    const detail = (await call<SubmissionDetail>(`submissions/${spam}`)).body
    assert.deepEqual(detail.fields, [['Email', 'b@example.org'], ['Mensaje', 'casino']])
    assert.deepEqual(detail.jobs.map(job => [job.channel, job.state, job.reason]), [['owner', 'held', 'review']])
    assert.deepEqual(detail.jobs[0].recipients, ['owner@example.test'])
    assert.equal((await call('submissions/00000000-0000-4000-8000-000000000000')).status, 404)
  })

  test('pages of 50 with a stable cursor', async () => {
    env.FORMS_PROVIDER = 'hold'
    for (let index = 0; index < 52; index++) {
      clock += 1
      await send([['Email', `p${index}@example.org`]], footer)
    }
    const first = (await call<SubmissionList>('submissions')).body
    assert.equal(first.items.length, 50)
    const second = (await call<SubmissionList>(`submissions?before=${encodeURIComponent(first.next!)}`)).body
    assert.equal(second.items.length, 2)
    assert.equal(second.next, null)
    assert.equal(second.items[1].preview, 'p0@example.org')
  })

  test('attachments download while stored, as a sandboxed attachment', async () => {
    env.FORMS_PROVIDER = 'hold'
    const id = await send([['Nombre', 'Ana'], ['CV', new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }), 'cv <1>.pdf']], cv)
    const detail = (await call<SubmissionDetail>(`submissions/${id}`)).body
    assert.deepEqual(detail.files.map(file => [file.name, file.size, file.stored]), [['cv <1>.pdf', 3, true]])
    const file = await call<ArrayBuffer>(`submissions/${id}/files/0`)
    assert.equal(file.status, 200)
    assert.deepEqual([...new Uint8Array(file.body)], [1, 2, 3])
    assert.equal(file.headers.get('content-type'), 'application/octet-stream')
    assert.equal(file.headers.get('content-disposition'), 'attachment; filename="cv <1>.pdf"; filename*=UTF-8\'\'cv%20%3C1%3E.pdf')
    assert.match(file.headers.get('content-security-policy')!, /sandbox/)
    assert.equal((await call(`submissions/${id}/files/1`)).status, 404)
    assert.equal((await call(`jobs/${id}:owner/discard`, { method: 'POST' })).status, 200)
    assert.equal((await call(`submissions/${id}/files/0`)).status, 410)
  })
})

describe('panel actions', () => {
  test('release sends at once; discard closes; neither reopens a sent job', async () => {
    const spam = await send([['Email', 'b@example.org'], ['Mensaje', 'casino']], { page: '/es/contacto/', form: 'form-contacto' })
    assert.equal((await call(`jobs/${spam}:owner/release`, { method: 'POST' })).status, 200)
    assert.equal((await jobState(spam)).state, 'sent')
    assert.equal(google.state.sent.length, 1)
    assert.equal((await call(`jobs/${spam}:owner/release`, { method: 'POST' })).status, 409)
    assert.equal((await call(`jobs/${spam}:owner/discard`, { method: 'POST' })).status, 409)
    assert.equal((await call(`jobs/${spam}:owner/release`, { auth: `GitHub ${READ}`, method: 'POST' })).status, 401)
  })

  test('delete removes the record and its bytes, never while a job is in flight', async () => {
    env.FORMS_PROVIDER = 'hold'
    const id = await send([['Nombre', 'Ana'], ['CV', new Blob([new Uint8Array([7])], { type: 'application/pdf' }), 'a.pdf']], cv)
    const key = (JSON.parse((await bindings.db.prepare('SELECT files FROM forms_submissions WHERE id = ?').bind(id).first<{ files: string }>())!.files) as StoredFile[])[0].key
    await bindings.db.prepare("UPDATE forms_jobs SET state = 'pending' WHERE id = ?").bind(`${id}:owner`).run()
    assert.equal((await call(`submissions/${id}/delete`, { method: 'POST' })).status, 409)
    await bindings.db.prepare("UPDATE forms_jobs SET state = 'held' WHERE id = ?").bind(`${id}:owner`).run()
    assert.equal((await call(`submissions/${id}/delete`, { method: 'POST' })).status, 200)
    assert.equal(await bindings.kv.get(key), null)
    assert.equal(await bindings.db.prepare('SELECT 1 FROM forms_submissions WHERE id = ?').bind(id).first(), null)
    assert.equal(await bindings.db.prepare('SELECT 1 FROM forms_jobs WHERE submission_id = ?').bind(id).first(), null)
    assert.equal((await call(`submissions/${id}/delete`, { method: 'POST' })).status, 404)
  })

  test('retention deletes old closed submissions only, also from the drain', async () => {
    const old = await send([['Email', 'old@example.org']], footer)
    google.state.sendMode = '503'
    const oldHeld = await send([['Email', 'held@example.org']], footer)
    google.state.sendMode = 'ok'
    clock += 31 * 24 * 3600 * 1000
    const recent = await send([['Email', 'new@example.org']], footer)

    assert.deepEqual((await call('retention', { method: 'POST' })).body, { deleted: 0, retentionDays: null })
    env.FORMS_RETENTION_DAYS = '30'
    const drain = await call<{ pruned: number, attention: number }>('dispatch', { method: 'POST', auth: `Bearer ${ADMIN_TOKEN}` })
    assert.equal(drain.body.pruned, 1)
    assert.equal(drain.body.attention, 1)
    const left = (await bindings.db.prepare('SELECT id FROM forms_submissions').all<{ id: string }>()).results.map(row => row.id).sort()
    assert.deepEqual(left, [oldHeld, recent].sort())
    assert.equal(left.includes(old), false)
  })

  test('retention keeps submissions whose delivery failed until a person decides', async () => {
    const failed = await send([['Email', 'failed@example.org']], footer)
    await bindings.db.prepare("UPDATE forms_jobs SET state = 'failed', last_error = 'network_error' WHERE submission_id = ?").bind(failed).run()
    clock += 31 * 24 * 3600 * 1000
    env.FORMS_RETENTION_DAYS = '30'
    assert.equal((await call<{ deleted: number }>('retention', { method: 'POST' })).body.deleted, 0)
    assert.ok(await bindings.db.prepare('SELECT 1 FROM forms_submissions WHERE id = ?').bind(failed).first())
    await bindings.db.prepare("UPDATE forms_jobs SET last_error = 'discarded' WHERE submission_id = ?").bind(failed).run()
    assert.equal((await call<{ deleted: number }>('retention', { method: 'POST' })).body.deleted, 1)
  })

  test('table view: forms with counts, and one form\'s submissions with their fields', async () => {
    const first = await send([['Nombre', 'Ana'], ['Email', 'ana@example.org']], footer)
    clock += 1000
    const second = await send([['Nombre', 'Luis'], ['Teléfono', '600'], ['Mensaje', 'x'.repeat(500)]], footer)
    clock += 1000
    await send([['Email', 'otro@example.org']], { page: '/es/contacto/', form: 'form-contacto' })
    const forms = (await call<{ forms: { form: string, total: number }[] }>('forms')).body.forms
    assert.equal(forms.length, 2)
    assert.equal(forms[0].form, '/es/contacto/#form-contacto')
    assert.equal(forms.find(entry => entry.form === '/es/#form-footer')!.total, 2)
    const rows = (await call<SubmissionList>(`submissions?view=all&form=${encodeURIComponent('/es/#form-footer')}`)).body.items
    assert.deepEqual(rows.map(row => row.id), [second, first])
    assert.deepEqual(rows[1].fields, [['Nombre', 'Ana'], ['Email', 'ana@example.org']])
    assert.equal(rows[0].fields!.find(([name]) => name === 'Mensaje')![1].length, 300)
    assert.equal((await call<SubmissionList>('submissions?view=all')).body.items.every(row => row.fields === undefined), true)
    assert.equal((await call('forms', { auth: `Bearer ${ADMIN_TOKEN}` })).status, 403)
  })

  test('several deletions at once: result per id, busy ones kept', async () => {
    env.FORMS_PROVIDER = 'hold'
    const a = await send([['Nombre', 'A'], ['CV', new Blob([new Uint8Array([1])], { type: 'application/pdf' }), 'a.pdf']], cv)
    const b = await send([['Email', 'b@example.org']], footer)
    const c = await send([['Email', 'c@example.org']], footer)
    const key = (JSON.parse((await bindings.db.prepare('SELECT files FROM forms_submissions WHERE id = ?').bind(a).first<{ files: string }>())!.files) as StoredFile[])[0].key
    await bindings.db.prepare("UPDATE forms_jobs SET state = 'leased' WHERE submission_id = ?").bind(c).run()
    const missing = '00000000-0000-4000-8000-000000000000'
    const result = (await call<{ deleted: string[], busy: string[], missing: string[] }>('submissions/delete', { method: 'POST', json: { ids: [a, b, c, missing] } })).body
    assert.deepEqual(result.deleted.sort(), [a, b].sort())
    assert.deepEqual(result.busy, [c])
    assert.deepEqual(result.missing, [missing])
    assert.equal(await bindings.kv.get(key), null)
    assert.equal((await bindings.db.prepare('SELECT COUNT(*) AS n FROM forms_jobs WHERE submission_id = ?').bind(c).first<{ n: number }>())!.n, 1)
    assert.equal((await call('submissions/delete', { method: 'POST', json: { ids: [] } })).status, 400)
    assert.equal((await call('submissions/delete', { method: 'POST', json: { ids: Array.from({ length: 51 }, () => crypto.randomUUID()) } })).status, 400)
    assert.equal((await call('submissions/delete', { method: 'POST', json: { ids: ["x' OR 1=1 --"] } })).status, 400)
    assert.equal((await call('submissions/delete', { method: 'POST', auth: `Bearer ${ADMIN_TOKEN}`, json: { ids: [c] } })).status, 403)
  })

  test('a discarded job cannot be released again', async () => {
    const spam = await send([['Email', 'b@example.org'], ['Mensaje', 'casino']], { page: '/es/contacto/', form: 'form-contacto' })
    assert.equal((await call(`jobs/${spam}:owner/discard`, { method: 'POST' })).status, 200)
    assert.equal((await call(`jobs/${spam}:owner/release`, { method: 'POST' })).status, 409)
    assert.equal(google.state.sent.length, 0)
  })

  test('bidi and invisible characters never reach a file name', async () => {
    env.FORMS_PROVIDER = 'hold'
    const id = await send([['Nombre', 'Ana'], ['CV', new Blob([new Uint8Array([1])], { type: 'application/pdf' }), 'cv\u202Efdp.exe\u200B(1).pdf']], cv)
    const detail = (await call<SubmissionDetail>(`submissions/${id}`)).body
    assert.equal(detail.files[0].name, 'cvfdp.exe(1).pdf')
    assert.match((await call(`submissions/${id}/files/0`)).headers.get('content-disposition')!, /filename\*=UTF-8''cvfdp\.exe%281%29\.pdf$/)
  })

  test('summary warns when the database already belongs to another site', async () => {
    assert.equal((await call<AdminSummary>('summary')).body.siteMismatch, null)
    worker = createFormsWorker({ ...manifest, site: 'other.test', repo: REPO }, { fetch: fakeFetch, now })
    assert.equal((await call<AdminSummary>('summary')).body.siteMismatch, 'example.test')
    await bindings.db.prepare('DELETE FROM forms_meta').run()
  })
})

describe('panel tables', () => {
  async function fixture () {
    env.FORMS_PROVIDER = 'hold'
    const ids: Record<string, string> = {}
    clock += 1000
    ids.ana = await send([['Nombre', 'Ana'], ['Email', 'ana@example.org'], ['Mensaje', 'Hola 100%']], { page: '/es/contacto/', form: 'form-contacto' })
    clock += 1000
    ids.luis = await send([['Nombre', 'luis'], ['Email', 'luis@example.org'], ['Intereses', 'a'], ['Intereses', 'b']], { page: '/es/contacto/', form: 'form-contacto' })
    clock += 1000
    ids.bea = await send([['Nombre', 'Bea'], ['Email', 'bea@example.org']], { page: '/es/contacto/', form: 'form-contacto' })
    clock += 1000
    ids.foot = await send([['Email', 'f@example.org']], footer)
    return ids
  }
  const q = (params: Record<string, string>) => call<SubmissionList>(`submissions?${new URLSearchParams(params)}`).then(response => response.body)

  test('sort by any column, in D1, with exact totals', async () => {
    const ids = await fixture()
    const byName = await q({ form: '/es/contacto/#form-contacto', sort: 'f:Nombre:asc' })
    assert.deepEqual(byName.items.map(item => item.id), [ids.ana, ids.bea, ids.luis])
    assert.equal(byName.total, 3)
    assert.deepEqual(byName.columns!.slice(0, 2), ['Nombre', 'Email'])
    assert.ok(byName.columns!.includes('Mensaje') && byName.columns!.includes('Intereses'))
    const byDate = await q({ sort: 'created:asc' })
    assert.deepEqual(byDate.items.map(item => item.id), [ids.ana, ids.luis, ids.bea, ids.foot])
    assert.equal(byDate.items[0].state, 'held')
    assert.equal(byDate.items[0].fields, undefined)
  })

  test('notes and labels stay editable and can filter, group and break sort ties', async () => {
    const ids = await fixture()
    const post = (path: string, json: Record<string, unknown>, auth?: string) => call<{ id: string }>(path, { method: 'POST', json, auth })
    assert.equal((await post('labels', { name: 'New', color: '#224466' }, `Bearer ${ADMIN_TOKEN}`)).status, 403)
    assert.equal((await post('labels', { name: 'New', color: 'red' })).status, 400)
    const created = await post('labels', { name: 'New', color: '#224466' })
    assert.equal(created.status, 200)
    const id = created.body.id
    for (const [submission, note] of [[ids.ana, 'Follow up'], [ids.luis, 'Follow up'], [ids.bea, 'Later']]) {
      assert.equal((await post(`submissions/${submission}/annotation`, { note, label: id })).status, 200)
    }
    assert.equal((await post('labels', { id, name: 'Reviewed', color: '#664422' })).status, 200)
    const summary = await call<AdminSummary>('summary')
    assert.deepEqual(summary.body.labels, [{ id, name: 'Reviewed', color: '#664422' }])
    const filtered = await q({ filter: JSON.stringify([['label', 'is', id], ['note', 'contains', 'Follow']]), sort: JSON.stringify([['note', 'asc'], ['created', 'asc']]), group: 'label', limit: '1' })
    assert.deepEqual(filtered.groups, [{ key: id, count: 2 }])
    assert.deepEqual(filtered.items.map(item => [item.id, item.note, item.label]), [[ids.ana, 'Follow up', id]])
    const rest = await q({ filter: JSON.stringify([['label', 'is', id], ['note', 'contains', 'Follow']]), sort: JSON.stringify([['note', 'asc'], ['created', 'asc']]), group: 'label', limit: '1', before: filtered.next! })
    assert.deepEqual(rest.items.map(item => item.id), [ids.luis])
    assert.deepEqual((await q({ group: 'note', filter: JSON.stringify([['label', 'is', id]]) })).groups!.map(group => group.key), ['Follow up', 'Later'])
    assert.equal((await call<SubmissionDetail>(`submissions/${ids.ana}`)).body.label, id)
    const other = (await post('labels', { name: 'Important', color: '#113355' })).body.id
    assert.equal((await post(`submissions/${ids.ana}/annotation`, { note: 'Follow up', labels: [id, other, id] })).status, 200)
    assert.deepEqual((await call<SubmissionDetail>(`submissions/${ids.ana}`)).body.labels, [id, other].sort())
    const byBoth = await q({ filter: JSON.stringify([['label', 'is', id], ['label', 'is', other]]), group: 'label' })
    assert.deepEqual(byBoth.items.map(row => row.id), [ids.ana])
    assert.deepEqual(byBoth.groups, [{ key: JSON.stringify([id, other].sort()), count: 1 }])
    assert.equal((await post(`submissions/${ids.ana}/annotation`, { note: 'Discarded edit', labels: [crypto.randomUUID()] })).status, 400)
    assert.deepEqual((await call<SubmissionDetail>(`submissions/${ids.ana}`)).body.labels, [id, other].sort())
    assert.equal((await post(`labels/${id}/delete`, {})).status, 200)
    const detail = (await call<SubmissionDetail>(`submissions/${ids.ana}`)).body
    assert.deepEqual([detail.note, detail.label, detail.labels], ['Follow up', other, [other]])
  })

  test('filters: text operators, repeated fields, dates, files and search', async () => {
    const ids = await fixture()
    const ids$ = (body: SubmissionList) => body.items.map(item => item.id).sort()
    assert.deepEqual(ids$(await q({ form: '/es/contacto/#form-contacto', filter: JSON.stringify([['f:Nombre', 'contains', 'LU']]) })), [ids.luis])
    assert.deepEqual(ids$(await q({ form: '/es/contacto/#form-contacto', filter: JSON.stringify([['f:Intereses', 'is', 'a, b']]) })), [ids.luis])
    assert.deepEqual(ids$(await q({ form: '/es/contacto/#form-contacto', filter: JSON.stringify([['f:Mensaje', 'empty']]) })), [ids.luis, ids.bea].sort())
    assert.deepEqual(ids$(await q({ filter: JSON.stringify([['f:Mensaje', 'contains', '%']]) })), [ids.ana])
    assert.deepEqual(ids$(await q({ filter: JSON.stringify([['form', 'is_not', '/es/contacto/#form-contacto']]) })), [ids.foot])
    assert.deepEqual(ids$(await q({ filter: JSON.stringify([['created', 'after', String(clock - 1500)]]) })), [ids.foot, ids.bea].sort())
    assert.deepEqual(ids$(await q({ filter: JSON.stringify([['files', 'not_empty']]) })), [])
    assert.deepEqual(ids$(await q({ filter: JSON.stringify([['state', 'is', 'held']]) })).length, 4)
    assert.deepEqual(ids$(await q({ q: 'bea@' })), [ids.bea])
    // Search looks at values, not field names.
    assert.deepEqual(ids$(await q({ q: 'Email' })), [])
    assert.equal((await call(`submissions?filter=${encodeURIComponent(JSON.stringify([['f:x', 'drop table']]))}`)).status, 400)
    assert.equal((await call(`submissions?filter=${encodeURIComponent(JSON.stringify([['s.id; --', 'is', 'x']]))}`)).status, 400)
    assert.equal((await call('submissions?sort=1;drop:asc')).status, 400)
  })

  test('groups: counts for every group, rows in group order, offset pages', async () => {
    const ids = await fixture()
    const grouped = await q({ group: 'form' })
    assert.deepEqual(grouped.groups, [{ key: '/es/#form-footer', count: 1 }, { key: '/es/contacto/#form-contacto', count: 3 }])
    assert.equal(grouped.total, 4)
    assert.deepEqual(grouped.items.map(item => item.group), ['/es/#form-footer', '/es/contacto/#form-contacto', '/es/contacto/#form-contacto', '/es/contacto/#form-contacto'])
    const byField = await q({ form: '/es/contacto/#form-contacto', group: 'f:Mensaje' })
    assert.deepEqual(byField.groups!.map(group => group.key), ['Hola 100%', ''])
    // Keys that differ only in case stay apart and contiguous.
    const byName = await q({ form: '/es/contacto/#form-contacto', group: 'f:Nombre' })
    assert.deepEqual(byName.groups!.map(group => group.key), ['Ana', 'Bea', 'luis'])
    assert.deepEqual(byName.items.map(item => item.group), ['Ana', 'Bea', 'luis'])
    const paged = await q({ group: 'form', limit: '3' })
    assert.equal(paged.next, '+3')
    const rest = await q({ group: 'form', limit: '3', before: paged.next! })
    assert.deepEqual(rest.items.map(item => item.id), [ids.ana])
    assert.equal(rest.groups, undefined)
    const days = await q({ group: 'created', tz: '60' })
    assert.equal(days.groups!.length, 1)
    assert.match(days.groups![0].key, /^\d{4}-\d{2}-\d{2}$/)
  })

  test('full export pages carry untruncated fields', async () => {
    await fixture()
    const long = await send([['Nombre', 'Largo'], ['Email', 'l@example.org'], ['Mensaje', 'y'.repeat(900)]], { page: '/es/contacto/', form: 'form-contacto' })
    const page = await q({ full: '1', limit: '100' })
    assert.equal(page.items.find(item => item.id === long)!.fields!.find(([name]) => name === 'Mensaje')![1].length, 900)
    const listed = (await q({})).items.find(item => item.id === long)
    assert.equal(listed!.fields, undefined)
    assert.equal(listed!.preview, `Largo · l@example.org · ${'y'.repeat(60)}`)
  })
})

describe('quote forms in the summary', () => {
  test('lists commerce_quote forms with their field names for the orders panel', async () => {
    const spec: FormSpec & { enrich: { type: string, cart: string, fields: Record<string, string> } } = {
      id: 'form-presupuesto',
      lang: 'es',
      subject: 'Presupuesto',
      to: ['owner@example.test'],
      account: '',
      confirm: null,
      enrich: { type: 'commerce_quote', cart: 'Carrito', fields: { name: 'Nombre', email: 'Email' } },
      fields: [{ name: 'Nombre', type: 'text' }, { name: 'Email', type: 'email' }, { name: 'Carrito', type: 'hidden' }]
    }
    worker = createFormsWorker({ ...manifest, repo: REPO, forms: { ...manifest.forms, '/carrito/#form-presupuesto': 'quote' }, specs: { ...manifest.specs, quote: spec } }, { fetch: fakeFetch, now })
    const { status, body } = await call<AdminSummary>('summary')
    assert.equal(status, 200)
    assert.deepEqual(body.quoteForms, [{ form: '/carrito/#form-presupuesto', lang: 'es', cart: 'Carrito', fields: { name: 'Nombre', email: 'Email' } }])
  })
})

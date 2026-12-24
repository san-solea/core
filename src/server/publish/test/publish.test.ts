import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'vitest'
import { createFormsWorker } from '../../forms/worker.ts'
import { validateManifest } from '../../forms/manifest.ts'
import { ADMIN_TOKEN, createBindings, manifest as base } from '../../forms/test/helpers.ts'
import { noticeMessage, recipients } from '../notice.ts'
import { WAIT_MS, publishStatus } from '../status.ts'
import { FLAG_RUN, SETTLE_RUNS, UPSERT_RUN, latestRuns, runParams } from '../store.ts'
import type { Env, Manifest } from '../../types.ts'
import type { Commit, Evidence, Execution } from '../status.ts'
import type { PublishIssue, RunInput, RunRow } from '../store.ts'

const REPO = 'acme/web'
const NOW = 1_800_000_000_000
const sha = (char: string) => char.repeat(40)
const ISSUE: PublishIssue = { level: 'error', collection: 'blog', id: 'fiesta', kind: 'Entrada', entry: 'Fiesta <b>', field: 'Fecha', text: 'Está vacío y es obligatorio.', fix: 'Rellénalo.' }
const input = (values: Partial<RunInput> = {}): RunInput => ({ sha: sha('a'), state: 'failed', fault: 'content', cms: 1, author: 'Ana', email: 'ana@example.org', issues: JSON.stringify([ISSUE]), stage: 'build', detail: 'log', updated_at: NOW, ...values })
const row = (values: Partial<RunRow> = {}): RunRow => ({ ...input(), started_at: NOW, notice: null, notice_fault: null, notice_to: '', notice_at: null, notice_attempts: 0, ...values })
const commit = (char: string, message: string, at = NOW - 60_000): Commit => ({ sha: sha(char), message, author: 'Ana', email: 'ana@example.org', at })
const run = (char: string, conclusion: string | null, at = NOW - 30_000): Execution => ({ sha: sha(char), status: conclusion ? 'completed' : 'in_progress', conclusion, createdAt: at, updatedAt: at })
const SAVE = 'Update Entrada “fiesta” [cms]'
const status = (rows: RunRow[], found: Evidence | null, now = NOW) => { const { state, pending, fault, record } = publishStatus(rows, found, now); return [state, pending, fault, record?.sha[0]] }

describe('what there is to explain', () => {
  test('with GitHub: the newest publication that has a save in it', () => {
    const published = row({ sha: sha('p'), state: 'published', fault: null })
    const base = commit('p', 'Cambia la plantilla')
    const is = (rows: RunRow[], commits: Commit[], executions: Execution[]) => status([...rows, published], { commits: [...commits, base], executions })
    assert.deepEqual(is([], [], []), ['published', false, undefined, undefined])
    // Saved without publishing: nothing new to say, whatever the time.
    assert.deepEqual(is([], [commit('a', `[skip ci] ${SAVE} +1`, 0)], []), ['published', false, undefined, undefined])
    // Asked for, without an execution yet; then running.
    assert.deepEqual(is([], [commit('a', SAVE)], []), ['published', true, undefined, undefined])
    assert.deepEqual(is([row({ state: 'building' })], [commit('a', SAVE)], [run('a', null)]), ['published', true, undefined, undefined])
    assert.deepEqual(is([], [commit('a', SAVE, NOW - WAIT_MS - 1)], []), ['published', false, undefined, undefined])
    assert.deepEqual(is([row()], [commit('a', SAVE)], [run('a', 'failure')]), ['failed', false, 'content', undefined])
    // A failure is still there after saving something else without publishing.
    assert.deepEqual(is([row()], [commit('b', `[skip ci] ${SAVE}`), commit('a', SAVE)], [run('a', 'failure')]), ['failed', false, 'content', undefined])
    // Correcting it: the old reason stays behind until the new result.
    assert.deepEqual(is([row()], [commit('b', SAVE), commit('a', SAVE)], [run('a', 'failure')]), ['failed', true, 'content', undefined])
    assert.deepEqual(is([row(), row({ sha: sha('b'), state: 'published', fault: null })], [commit('b', SAVE), commit('a', SAVE)], [run('b', 'success'), run('a', 'failure')]), ['published', false, undefined, undefined])
  })

  test('an execution that never got to say why it failed is recorded, once', () => {
    const found = { commits: [commit('a', SAVE)], executions: [run('a', 'startup_failure')] }
    assert.deepEqual(status([], found), ['failed', false, 'system', 'a'])
    assert.deepEqual(status([row({ state: 'building' })], found), ['failed', false, 'system', 'a'])
    assert.deepEqual(status([row({ fault: 'system', stage: 'execution' })], found), ['failed', false, 'system', undefined])
    // Ends well without leaving its result; a developer's failure is in their CI.
    assert.deepEqual(status([row({ state: 'building', updated_at: NOW - 60_000 })], { ...found, executions: [run('a', 'success')] }), ['published', false, undefined, undefined])
    assert.deepEqual(status([], { commits: [commit('a', 'Cambia la plantilla')], executions: [run('a', 'failure')] }), [null, false, undefined, undefined])
  })

  test('without GitHub: what the CI left', () => {
    assert.deepEqual(status([], null), [null, null, undefined, undefined])
    assert.deepEqual(status([row()], null), ['failed', null, 'content', undefined])
    assert.deepEqual(status([row({ state: 'building' })], null), [null, true, undefined, undefined])
    assert.deepEqual(status([row({ state: 'building', started_at: NOW - WAIT_MS })], null), [null, null, undefined, undefined])
    assert.deepEqual(status([row({ cms: 0 }), row({ sha: sha('p'), state: 'published', fault: null })], null), ['published', null, undefined, undefined])
  })
})

describe('mail', () => {
  const manifest: Manifest = { ...base, publish: { notify: ['web@example.test'], maintenance: ['dev@example.test'] } }

  test('to whoever saved, unless nobody reads that address; what they cannot fix, to maintenance', () => {
    const to = (fault: RunRow['fault'], email: string, from = manifest) => recipients(from, { fault, email }).join()
    assert.equal(to('content', 'Ana@Example.org'), 'ana@example.org')
    for (const email of ['12+ana@users.noreply.github.com', 'noreply@github.com', 'no-reply@x.test', 'x[bot]@x.test', '', 'ana@mac.local']) assert.equal(to('content', email), 'web@example.test', email)
    assert.equal(to('system', 'ana@example.org'), 'dev@example.test')
    // Without configuration, whoever gets the forms.
    assert.equal(to('system', '', base), 'owner@example.test')
    assert.throws(() => validateManifest({ ...base, publish: { notify: ['x'] } }), /invalid_publish/)
  })

  test('says entry, field and what to do; the technical one, where it failed', () => {
    const own = noticeMessage('example.test', REPO, row())
    assert.equal(own.subject, 'Tu cambio en example.test no se ha publicado')
    assert.match(own.text, /1\. Entrada «Fiesta <b>», campo «Fecha»\n {3}Está vacío y es obligatorio\. Rellénalo\.\n {3}https:\/\/example\.test\/admin\/#\/collections\/blog\/entries\/fiesta/)
    assert.match(own.html, /<ol><li><strong>Entrada «Fiesta &lt;b&gt;», campo «Fecha»/)
    assert.doesNotMatch(own.text, /\nlog|registro/)
    // The site's own address may not be the person who saved it.
    const other = noticeMessage('example.test', REPO, row({ email: '1+ana@users.noreply.github.com' }))
    assert.equal(other.subject, 'Un cambio en example.test no se ha publicado')
    assert.match(other.text, /^Se ha guardado un cambio en el panel de example\.test/)
    const technical = noticeMessage('example.test', REPO, row({ fault: 'system', stage: 'deploy', detail: 'cf <error>' }))
    assert.match(technical.text, /no es por lo que ha escrito[\s\S]*Falló: despliegue en Cloudflare[\s\S]*github\.com\/acme\/web\/actions/)
    assert.match(technical.html, /<pre>cf &lt;error&gt;<\/pre>/)
    assert.match(noticeMessage('example.test', REPO, row({ state: 'published', fault: 'system', stage: 'mirror' })).subject, /^Publicado con un fallo: espejo de Netlify/)
  })
})

describe('/api/publish', () => {
  const PUSH = 'gho_pushAccessToken0000000000000000000'
  const manifest: Manifest = { ...base, repo: REPO, publish: { branch: 'main', maintenance: ['dev@example.test'] } }
  let env: Env
  let db: D1Database
  let sent: Array<{ to: string[], subject: string, text?: string }>
  let fail: string | null
  let accepts: string
  let clock: number
  let github: { commits: Commit[], executions: Array<Execution & { event?: string }> } | null
  const fetch = (async (url: unknown) => {
    const path = String(url).replace(`https://api.github.com/repos/${REPO}`, '')
    if (path === '') return Response.json({ permissions: { push: true } })
    if (!github) return new Response('{}', { status: 403 })
    if (path.startsWith('/commits?sha=main')) return Response.json(github.commits.map(item => ({ sha: item.sha, commit: { message: `${item.message}\n\ncuerpo`, author: { name: item.author, email: item.email }, committer: { date: new Date(item.at).toISOString() } } })))
    if (path.startsWith('/actions/workflows/deploy.yml/runs?branch=main')) return Response.json({ workflow_runs: github.executions.map(item => ({ head_sha: item.sha, event: item.event ?? 'push', status: item.status, conclusion: item.conclusion, created_at: new Date(item.createdAt).toISOString(), updated_at: new Date(item.updatedAt).toISOString() })) })
    return new Response('{}', { status: 404 })
  }) as typeof globalThis.fetch
  const worker = createFormsWorker(manifest, { fetch, now: () => clock })
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://example.test/api/publish/${path}`, init), env)
  const read = async () => (await call('admin/status', { headers: { authorization: `GitHub ${PUSH}` } })).json<Record<string, unknown>>()
  const save = (values: Partial<RunInput> = {}) => db.prepare(UPSERT_RUN).bind(...runParams(input(values))).run()

  beforeEach(async () => {
    sent = []; fail = null; accepts = ''; clock = NOW; github = null
    const binding = { async send (message: { to: string[], subject: string }) { if (fail && !message.to.includes(accepts)) throw Object.assign(new Error(fail), { code: fail }); sent.push(message); return { messageId: 'x@example.test' } } }
    db = (await createBindings()).db
    env = { FORMS_DB: db, MAIL_SEND: binding as unknown as SendEmail, MAIL_CLOUDFLARE: 'forms@example.test', FORMS_ADMIN_TOKEN: ADMIN_TOKEN }
    await db.prepare('DELETE FROM publish_runs').run()
  })

  test('the status asks for the session of the other panels and never says the address of who saved', async () => {
    await save()
    assert.equal((await call('admin/status')).status, 401)
    assert.equal((await call('admin/status', { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } })).status, 403)
    assert.equal((await call('admin/status', { method: 'POST', headers: { authorization: `GitHub ${PUSH}` } })).status, 405)
    assert.equal((await call('otra')).status, 404)
    const data = await read()
    assert.deepEqual([data.state, data.fault, (data.issues as PublishIssue[])[0]!.field], ['failed', 'content', 'Fecha'])
    assert.doesNotMatch(JSON.stringify(data), /ana@|"log"/)
  })

  test('one mail per commit, however many times it is asked', async () => {
    await save()
    const answers = await Promise.all([call('notify', { method: 'POST' }), call('notify', { method: 'POST' })])
    assert.deepEqual(await Promise.all(answers.map(answer => answer.text())), ['{"ok":true}', '{"ok":true}'])
    await save({ state: 'building', fault: null })
    await save()
    await call('notify', { method: 'POST' })
    assert.deepEqual(sent.map(mail => [mail.to, mail.subject]), [[['ana@example.org'], 'Tu cambio en example.test no se ha publicado']])
    // Executing it again and failing for another reason concerns someone else.
    await save({ fault: 'system', stage: 'deploy' })
    await call('notify', { method: 'POST' })
    assert.deepEqual(sent.at(-1)!.to, ['dev@example.test'])
    assert.equal((await call('notify')).status, 405)
  })

  test('no mail for a developer, for what is published, nor for what got published before sending it', async () => {
    await save({ cms: 0 })
    await save({ sha: sha('b'), state: 'published', fault: null })
    await save({ sha: sha('c') })
    await save({ sha: sha('c'), state: 'published', fault: null })
    await call('notify', { method: 'POST' })
    assert.equal(sent.length, 0)
    // A step after publishing: only the mail tells it, also to a developer.
    await db.prepare(FLAG_RUN).bind(sha('b'), 'mirror', '', NOW).run()
    await call('notify', { method: 'POST' })
    assert.deepEqual(sent.map(mail => mail.to), [['dev@example.test']])
  })

  test('a mail that surely did not go out is tried again, more and more apart', async () => {
    await save()
    fail = 'E_RATE_LIMIT_EXCEEDED'
    // Ringing without pause wastes no attempt.
    for (let index = 0; index < 7; index++) await call('notify', { method: 'POST' })
    const state = async () => { const [stored] = await latestRuns(db); return [stored!.notice, stored!.notice_attempts, sent.length] }
    assert.deepEqual(await state(), ['pending', 1, 0])
    for (let hours = 0; hours <= 40; hours += 0.5) { clock = NOW + hours * 3600_000; await call('notify', { method: 'POST' }) }
    assert.deepEqual(await state(), ['failed', 7, 0])
  })

  test('one cut while sending is not sent again; a mirror that fails after a repeated execution is told', async () => {
    await save({ fault: 'system', stage: 'migrate' })
    await call('notify', { method: 'POST' })
    await save({ state: 'published', fault: null })
    await db.prepare(FLAG_RUN).bind(sha('a'), 'mirror', '', NOW).run()
    await call('notify', { method: 'POST' })
    assert.equal(sent.length, 2)
    await db.prepare("UPDATE publish_runs SET notice = 'sending'").run()
    clock = NOW + 11 * 60_000
    await call('notify', { method: 'POST' })
    assert.deepEqual([(await latestRuns(db))[0]!.notice, sent.length], ['failed', 2])
  })

  test('an address the account cannot write to: the notice goes to the one of the site', async () => {
    const own = Object.values(manifest.specs)[0]!.to[0]!
    await save()
    fail = 'E_RECIPIENT_NOT_ALLOWED'; accepts = own
    await call('notify', { method: 'POST' })
    const [stored] = await latestRuns(db)
    assert.deepEqual([stored!.notice, stored!.notice_to, sent.map(mail => mail.subject)], ['sent', own, ['Un cambio en example.test no se ha publicado']])
  })

  test('the end of the log goes to maintenance and to nobody else', async () => {
    await save({ fault: 'system', stage: 'migrate', detail: 'SQLITE_ERROR' })
    await call('notify', { method: 'POST' })
    assert.match(sent[0]!.text!, /SQLITE_ERROR/)
    await save({ sha: sha('b'), fault: 'system', stage: 'migrate', detail: 'SQLITE_ERROR' })
    await createFormsWorker({ ...manifest, publish: {} }, { fetch, now: () => clock }).fetch(new Request('https://example.test/api/publish/notify', { method: 'POST' }), env)
    assert.equal(sent.length, 2)
    assert.doesNotMatch(sent[1]!.text!, /SQLITE_ERROR/)
  })

  test('a mail still waiting is dropped once a later change is published', async () => {
    await save()
    await save({ sha: sha('b'), state: 'published', fault: null, updated_at: NOW + 1 })
    await save({ sha: sha('c'), updated_at: NOW + 2 })
    await db.prepare(SETTLE_RUNS).bind(sha('b')).run()
    await call('notify', { method: 'POST' })
    assert.deepEqual((await latestRuns(db)).map(item => item.notice), ['sent', null, null])
    assert.equal(sent.length, 1)
  })

  test('a scheduled execution of an older workflow does not hide a failure', async () => {
    await save()
    github = { commits: [commit('a', SAVE)], executions: [{ ...run('a', 'success', NOW + 60_000), event: 'schedule' }, run('a', 'failure')] }
    assert.equal((await read()).state, 'failed')
  })

  test('an execution without a result is told, recorded and mailed to maintenance', async () => {
    github = { commits: [commit('a', SAVE)], executions: [run('a', 'startup_failure')] }
    const first = await read()
    assert.deepEqual([first.state, first.fault, first.notified, first.maintenance], ['failed', 'system', null, ['dev@example.test']])
    const second = await read()
    assert.deepEqual([second.notified, sent.map(mail => mail.to)], ['dev@example.test', [['dev@example.test']]])
    // What the CI says later is worth more.
    await save()
    assert.equal((await read()).fault, 'content')
  })
})

import assert from 'node:assert/strict'
import { beforeAll as before, beforeEach, describe, test } from 'vitest'
import { createFormsWorker } from '../worker.ts'
import { ADMIN_TOKEN, createBindings, createFakeGoogle, credentials, decodeMime, manifest, submitRequest, uploadRequest, withLength } from './helpers.ts'
import type { Env, StoredFile } from '../../types.ts'

const DAY = 24 * 3600 * 1000
const START = 1_800_000_000_000
const PERSON = 'gho_personWithPush000000000000000000000'
const PANEL = 'https://example.test/admin/#/pages/forms'

let bindings: Awaited<ReturnType<typeof createBindings>>
let google: ReturnType<typeof createFakeGoogle>
let clock: number
let worker: ReturnType<typeof createFormsWorker>
let env: Env
let secrets: Record<string, typeof credentials.main>

const restart = () => {
  worker = createFormsWorker(manifest, {
    now: () => clock,
    fetch: async (url, init) => String(url).startsWith('https://api.github.com/')
      ? new Response(JSON.stringify({ full_name: 'example/site', permissions: { push: true } }), { headers: { 'content-type': 'application/json', 'x-oauth-scopes': 'repo' } })
      : await google.fetch(url, init)
  })
  env.FORMS_GMAIL_CREDENTIALS = JSON.stringify(secrets)
}

before(async () => { bindings = await createBindings() })
beforeEach(async () => {
  for (const table of ['forms_drive_copies', 'forms_drive_files', 'forms_drive_folders', 'forms_uploads', 'forms_jobs', 'forms_submissions', 'forms_rate', 'mail_routes']) await bindings.db.prepare(`DELETE FROM ${table}`).run()
  google = createFakeGoogle()
  clock = START
  secrets = structuredClone(credentials)
  env = { FORMS_DB: bindings.db, FORMS_FILES: bindings.kv, FORMS_PROVIDER: 'gmail', FORMS_GMAIL_DEFAULT: 'main', FORMS_ADMIN_TOKEN: ADMIN_TOKEN, FORMS_ADMIN_REPO: 'example/site' } as Env
  restart()
})

const bytesOf = (size: number) => new Uint8Array(size).fill(7)
async function send (size = 1.5 * 1024 * 1024, sha256?: string) {
  const id = crypto.randomUUID()
  const page = { page: '/es/empleo/', form: 'form-cv', ip: `203.0.113.${Math.floor(Math.random() * 250)}` }
  const upload = await worker.fetch(await uploadRequest(new Blob([bytesOf(size)], { type: 'application/pdf' }), { ...page, id, field: 'CV', index: 0, fileName: 'cv.pdf', sha256 }), env, null)
  assert.equal(upload.status, 200)
  const { request } = submitRequest([['Nombre', 'Ana'], ['CV', '0']], { ...page, id })
  assert.equal((await worker.fetch(await withLength(request), env, null)).status, 200)
  return id
}
const call = async (path: string, method = 'GET', body?: object) => {
  const response = await worker.fetch(new Request(`https://example.test/api/forms/admin/${path}`, { method, headers: { authorization: `GitHub ${PERSON}` }, body: body && JSON.stringify(body) }), env, null)
  return { status: response.status, body: await response.json<any>() }
}
// The cron: everything it starts has ended when this returns.
const cron = async (after = 0) => {
  clock += after
  const work: Promise<unknown>[] = []
  await worker.scheduled(null, env, { waitUntil: (promise: Promise<unknown>) => { work.push(promise) } })
  await Promise.all(work)
}
const copy = (id: string) => bindings.db.prepare('SELECT * FROM forms_drive_copies WHERE submission_id = ?').bind(id).first<any>()
const owner = (id: string) => bindings.db.prepare("SELECT state, last_error FROM forms_jobs WHERE id = ? || ':owner'").bind(id).first<{ state: string, last_error: string | null }>()
const stored = async (id: string) => {
  const row = await bindings.db.prepare('SELECT files FROM forms_submissions WHERE id = ?').bind(id).first<{ files: string }>()
  return Boolean(await bindings.kv.get((JSON.parse(row!.files) as StoredFile[])[0].key, 'arrayBuffer'))
}
const inDrive = () => [...google.state.drive.values()].filter(file => !file.folder && file.bytes.length)
const mailText = (index: number) => decodeMime(google.state.sent[index].mime).parts.map(part => part.body.toString()).join('\n')
const attachments = (index: number) => decodeMime(google.state.sent[index].mime).parts.filter(part => /Content-Disposition: attachment/.test(part.head)).length
const driveRoute = (account: string) => bindings.db.prepare("INSERT INTO mail_routes (kind, account, updated_at) VALUES ('drive', ?, 0) ON CONFLICT (kind) DO UPDATE SET account = excluded.account").bind(account).run()

describe('a notice never waits for Drive', () => {
  test('Drive down: the notice goes out at once, the copy ends later, one mail in all', async () => {
    google.state.uploadMode = 'down'
    const id = await send()
    assert.equal((await owner(id))!.state, 'sent')
    assert.equal(google.state.sent.length, 1)
    assert.ok(mailText(0).includes(PANEL))
    // 90 days minus the 12 h an upload may wait for its submission.
    assert.ok(mailText(0).includes(new Date(START + 89.5 * DAY).toISOString().slice(0, 10)))
    assert.equal((await copy(id)).last_error, 'drive_upload_unreachable')
    assert.ok(await stored(id))

    await cron(6 * 60000)
    assert.equal((await copy(id)).attempts, 1)
    google.state.uploadMode = 'ok'
    await cron(31 * 60000)
    assert.equal(await copy(id), null)
    assert.equal(inDrive().length, 1)
    assert.equal(inDrive()[0].bytes.length, 1.5 * 1024 * 1024)
    assert.equal(await stored(id), false)
    // Every try used the same reserved ID.
    assert.equal(google.state.driveCalls.filter(item => item === 'GET /drive/v3/files/generateIds').length, 1)
    const detail = (await call(`submissions/${id}`)).body
    assert.equal(detail.copy, null)
    assert.match(detail.files[0].drive.link, /drive\.google\.com/)
    await cron(DAY)
    assert.equal(google.state.sent.length, 1)
  })

  test('permission withdrawn: files wait, and reconnecting the account is enough', async () => {
    await driveRoute('second')
    google.state.revoked.add('rt-second')
    const first = await send()
    const second = await send()
    assert.deepEqual([(await owner(first))!.state, (await owner(second))!.state], ['sent', 'sent'])
    assert.equal((await copy(first)).last_error, 'gmail_grant_invalid')
    for (let index = 0; index < 12; index++) await cron(12 * 3600 * 1000)
    assert.ok((await copy(first)).attempts >= 3)

    google.state.revoked.clear()
    await cron(12 * 3600 * 1000)
    // The first one that works wakes up the other.
    await cron()
    assert.deepEqual([await copy(first), await copy(second)], [null, null])
    assert.equal(inDrive().length, 2)
    assert.ok(inDrive().every(file => file.owner === credentials.second.account))
    assert.equal(google.state.sent.length, 2)
  })

  test('no permission for Drive, or a checksum it does not confirm: notice sent, copy waiting', async () => {
    google.state.driveScope = false
    const scope = await send()
    assert.deepEqual([(await owner(scope))!.state, (await copy(scope)).last_error], ['sent', 'drive_scope_missing'])
    google.state.driveScope = true
    restart()
    const checksum = await send(undefined, 'a'.repeat(64))
    assert.deepEqual([(await owner(checksum))!.state, (await copy(checksum)).last_error], ['sent', 'drive_checksum_mismatch'])
    assert.ok(await stored(checksum))
  })

  test('small files travel attached and keep their bytes until the copy is done', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'quota'
    const id = await send(1000)
    assert.equal((await owner(id))!.state, 'sent')
    assert.equal(attachments(0), 1)
    assert.ok(mailText(0).includes(PANEL))
    assert.equal((await copy(id)).last_error, 'drive_storage_full')
    assert.ok(await stored(id))
    google.state.uploadMode = 'ok'
    await cron(6 * 60000)
    assert.equal(await copy(id), null)
    assert.equal(await stored(id), false)
  })

  test('a copy that ends before the notice is sent leaves the bytes for the notice', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'down'
    google.state.sendMode = '429'
    const id = await send(1000)
    assert.equal((await owner(id))!.state, 'pending')
    google.state.uploadMode = 'ok'
    assert.equal((await call(`submissions/${id}/copy/retry`, 'POST')).status, 200)
    assert.equal(await copy(id), null)
    assert.ok(await stored(id))
    google.state.sendMode = 'ok'
    await cron(2 * 60000)
    assert.equal((await owner(id))!.state, 'sent')
    assert.equal(attachments(0), 1)
    assert.equal(await stored(id), false)
  })

  test('Drive cuts the Worker short: the next pass sends the notice without trying again', async () => {
    google.state.uploadMode = 'down'
    const id = await send()
    google.state.sent.length = 0
    // As the cut would leave it: notice leased and not sent, copy noted down.
    await bindings.db.batch([
      bindings.db.prepare("UPDATE forms_jobs SET state = 'leased', lease_token = 'x', lease_until = ?, sending_at = NULL").bind(clock + 90000),
      bindings.db.prepare("UPDATE forms_drive_copies SET state = 'leased', lease_token = 'x', lease_until = ?").bind(clock + 90000)
    ])
    await cron(91000)
    await bindings.db.prepare("UPDATE forms_drive_copies SET lease_token = 'x', state = 'leased', lease_until = ?").bind(clock + 90000).run()
    const calls = google.state.driveCalls.length
    await cron(61000)
    assert.equal((await owner(id))!.state, 'sent')
    assert.equal(google.state.sent.length, 1)
    assert.equal(google.state.driveCalls.length, calls)
  })

  test('mail that never ends does not leave the copies without a turn', async () => {
    google.state.uploadMode = 'down'
    const id = await send()
    google.state.uploadMode = 'ok'
    google.state.sendMode = '429'
    await send(1000)
    await cron(6 * 60000)
    assert.ok(await copy(id))
    await bindings.db.prepare("UPDATE forms_jobs SET next_attempt_at = 0, attempts = 0 WHERE state = 'pending'").run()
    await cron(6 * 3600 * 1000)
    assert.equal(await copy(id), null)
  })

  test('new notices with files do not take the turn of an old copy', async () => {
    google.state.uploadMode = 'down'
    const old = await send()
    google.state.sendMode = '429'
    const fresh = await send()
    google.state.uploadMode = 'ok'
    google.state.sendMode = 'ok'
    // The notice is still to be sent and its copy has not been noted down.
    await bindings.db.batch([
      bindings.db.prepare('DELETE FROM forms_drive_copies WHERE submission_id = ?').bind(fresh),
      bindings.db.prepare("UPDATE forms_jobs SET next_attempt_at = 0, attempts = 0 WHERE state = 'pending'")
    ])
    await cron(7 * 3600 * 1000)
    assert.equal(await copy(old), null)
    assert.equal(((await owner(fresh))!).state, 'sent')
    await cron(60000)
    assert.equal(await copy(fresh), null)
  })

  test('a try cut halfway is taken up again', async () => {
    google.state.uploadMode = 'down'
    const id = await send()
    await bindings.db.prepare("UPDATE forms_drive_copies SET state = 'leased', lease_token = 'x', lease_until = ?").bind(clock + 90000).run()
    google.state.uploadMode = 'ok'
    await cron(60000)
    assert.equal((await copy(id)).state, 'leased')
    await cron(60000)
    assert.equal(await copy(id), null)
  })
})

describe('which account receives old files', () => {
  test('the same account through another OAuth client goes on by itself', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'down'
    const id = await send()
    const before = (await bindings.db.prepare('SELECT drive_id FROM forms_drive_files WHERE submission_id = ?').bind(id).first<{ drive_id: string }>())!.drive_id
    google.state.uploadMode = 'ok'
    secrets.second = { ...credentials.second, client_id: 'cid-own' }
    restart()
    await cron(6 * 60000)
    assert.equal(await copy(id), null)
    assert.notEqual(inDrive()[0].id, before)
  })

  test('another account only when a person asks', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'down'
    const id = await send()
    google.state.uploadMode = 'ok'
    secrets.second = credentials.main
    restart()
    await cron(6 * 60000)
    assert.equal((await copy(id)).last_error, 'drive_account_changed')
    assert.equal(inDrive().length, 0)
    // Without naming it, the files stay where they are.
    await call(`submissions/${id}/copy/retry`, 'POST')
    assert.equal(inDrive().length, 0)
    const { other } = (await call(`submissions/${id}`)).body.copy
    assert.equal(other, credentials.main.account)
    assert.equal((await call(`submissions/${id}/copy/retry`, 'POST', { account: other })).status, 200)
    assert.equal(await copy(id), null)
    assert.equal(inDrive()[0].owner, credentials.main.account)
  })

  test('trying again keeps the account of the form although the site uses another one', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'down'
    const id = await send()
    await driveRoute('main')
    google.state.uploadMode = 'ok'
    assert.equal((await call(`submissions/${id}`)).body.copy.other, credentials.main.account)
    assert.equal((await call(`submissions/${id}/copy/retry`, 'POST')).status, 200)
    assert.equal(inDrive()[0]!.owner, credentials.second.account)
  })

  test('changing the account takes every file there, also the ones already copied', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'down'
    const id = await send()
    // As if a first try had already copied it to the old account.
    await bindings.db.prepare("UPDATE forms_drive_files SET verified_at = 1, link = 'https://drive.google.com/old'").run()
    await driveRoute('main')
    google.state.uploadMode = 'ok'
    assert.equal((await call(`submissions/${id}/copy/retry`, 'POST', { account: credentials.main.account })).status, 200)
    assert.equal(await copy(id), null)
    assert.equal(inDrive()[0]!.owner, credentials.main.account)
  })

  test('while a try is still under way, closing does not let another one in', async () => {
    google.state.uploadMode = 'down'
    const id = await send()
    await bindings.db.prepare("UPDATE forms_drive_copies SET state = 'leased', lease_token = 'x', lease_until = ?").bind(clock + 90000).run()
    google.state.uploadMode = 'ok'
    assert.equal((await call(`submissions/${id}/copy/close`, 'POST')).status, 200)
    assert.equal((await call(`submissions/${id}/copy/retry`, 'POST')).status, 409)
    clock += 91000
    assert.equal((await call(`submissions/${id}/copy/retry`, 'POST')).status, 200)
    assert.equal(await copy(id), null)
  })

  test('a cut after changing the account goes on with the new one', async () => {
    await driveRoute('second')
    google.state.uploadMode = 'down'
    const id = await send()
    await driveRoute('main')
    await call(`submissions/${id}/copy/retry`, 'POST', { account: credentials.main.account })
    const row = (await copy(id))!
    assert.equal(JSON.parse(row.authority).account, credentials.main.account)
    // As the cut would leave it: still leased, IDs reserved in the new account.
    await bindings.db.prepare("UPDATE forms_drive_copies SET state = 'leased', lease_token = 'x', lease_until = ?").bind(clock + 90000).run()
    google.state.uploadMode = 'ok'
    await cron(2 * 60000)
    assert.equal(await copy(id), null)
    assert.equal(inDrive()[0]!.owner, credentials.main.account)
  })
})

describe('files that Drive never takes', () => {
  test('the panel shows them, two warnings before they expire, and then they are lost', async () => {
    google.state.uploadMode = 'quota'
    const first = await send()
    const second = await send()
    assert.equal(google.state.sent.length, 2)
    let summary = (await call('summary')).body
    assert.deepEqual([summary.attention, summary.copies.pending, summary.copies.until], [0, 2, START + 89.5 * DAY])
    for (let index = 0; index < 8; index++) await cron(12 * 3600 * 1000)
    summary = (await call('summary')).body
    assert.equal(summary.attention, 2)
    const list = (await call('submissions?view=attention')).body
    assert.deepEqual([list.total, list.items[0].copy, list.items[0].state], [2, 'pending', 'sent'])
    const detail = (await call(`submissions/${first}`)).body
    assert.deepEqual([detail.copy.state, detail.copy.reason, detail.files[0].stored], ['pending', 'drive_storage_full', true])

    clock = START + 75 * DAY
    await cron()
    assert.equal(google.state.sent.length, 2)
    await cron(DAY)
    await cron(DAY)
    // One mail for both, to whoever receives the form.
    assert.equal(google.state.sent.length, 3)
    assert.match(google.state.sent[2].mime, /^To: rrhh@example\.test/m)
    assert.ok(mailText(2).includes(PANEL))
    assert.ok(!mailText(2).includes('Ana'))
    clock = START + 87 * DAY
    await cron()
    await cron(3600 * 1000)
    assert.equal(google.state.sent.length, 4)

    clock = START + 90 * DAY
    await cron()
    assert.equal((await copy(second)).state, 'lost')
    const lost = (await call(`submissions/${second}`)).body
    assert.deepEqual([lost.copy.state, lost.files[0].stored], ['lost', false])
    assert.equal((await call('summary')).body.attention, 2)
    assert.equal((await call(`submissions/${second}/copy/retry`, 'POST')).status, 409)
    assert.equal((await call(`submissions/${second}/copy/close`, 'POST')).status, 200)
    assert.equal((await call('summary')).body.attention, 1)
    assert.equal(google.state.sent.length, 4)
  })

  test('a warning that surely did not go out is tried again; a doubtful one is not', async () => {
    google.state.uploadMode = 'quota'
    await send()
    clock = START + 77 * DAY
    google.state.sendMode = '429'
    await cron()
    google.state.sendMode = 'ok'
    await cron(3600 * 1000)
    assert.equal(google.state.sent.length, 1)
    await cron(6 * 3600 * 1000)
    assert.equal(google.state.sent.length, 2)

    clock = START + 87 * DAY
    google.state.sendMode = 'network'
    await cron()
    google.state.sendMode = 'ok'
    await cron(7 * 3600 * 1000)
    assert.equal(google.state.sent.length, 2)
  })

  test('the mail account of the form warns when the site has no other', async () => {
    google.state.uploadMode = 'quota'
    await send()
    delete env.FORMS_GMAIL_DEFAULT
    clock = START + 77 * DAY
    await cron()
    assert.equal(google.state.sent.length, 2)
  })

  test('the account of the site withdrawn: any form of the group that can send, warns', async () => {
    google.state.uploadMode = 'quota'
    const first = await send()
    const second = await send()
    await bindings.db.prepare('UPDATE forms_drive_copies SET expires_at = expires_at - 1 WHERE submission_id = ?').bind(first).run()
    // Stored authorities never change: the job is replaced to look like one of another account.
    const row = (await bindings.db.prepare('SELECT * FROM forms_jobs WHERE submission_id = ?').bind(second).first<Record<string, unknown>>())!
    row.authority = JSON.stringify({ ...JSON.parse(String(row.authority)), ref: 'second' })
    await bindings.db.prepare('DELETE FROM forms_jobs WHERE submission_id = ?').bind(second).run()
    await bindings.db.prepare(`INSERT INTO forms_jobs (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)).run()
    google.state.revoked.add('rt-main')
    restart()
    clock = START + 77 * DAY
    await cron()
    assert.equal(google.state.sent.length, 3)
  })

  test('a warning whose account cannot even start is tried again', async () => {
    google.state.uploadMode = 'quota'
    await send()
    clock = START + 77 * DAY
    google.state.revoked.add('rt-main')
    env.FORMS_GMAIL_FALLBACK = 'gone'
    restart()
    await cron()
    assert.equal(google.state.sent.length, 1)
    google.state.revoked.clear()
    restart()
    await cron(7 * 3600 * 1000)
    assert.equal(google.state.sent.length, 2)
  })

  test('a rejected warning whose backup account is gone is tried again', async () => {
    google.state.uploadMode = 'quota'
    await send()
    clock = START + 77 * DAY
    google.state.sendMode = '429'
    env.FORMS_GMAIL_FALLBACK = 'gone'
    await cron()
    google.state.sendMode = 'ok'
    await cron(7 * 3600 * 1000)
    assert.equal(google.state.sent.length, 2)
  })

  test('two passes at once send one warning', async () => {
    google.state.uploadMode = 'quota'
    await send()
    clock = START + 77 * DAY
    await Promise.all([cron(), cron()])
    assert.equal(google.state.sent.length, 2)
  })

  test('closing ends tries and warnings and deletes nothing; deleting and retention', async () => {
    env.FORMS_RETENTION_DAYS = '30'
    google.state.uploadMode = 'quota'
    const id = await send()
    // Retention does not delete files that are nowhere else.
    await cron(40 * DAY)
    assert.ok(await stored(id))
    assert.equal((await call(`submissions/${id}/copy/close`, 'POST')).status, 200)
    assert.ok(await stored(id))
    assert.equal((await call('summary')).body.attention, 0)
    await cron()
    assert.equal((await call(`submissions/${id}`)).status, 404)

    delete env.FORMS_RETENTION_DAYS
    const other = await send()
    await bindings.db.prepare("UPDATE forms_drive_copies SET state = 'leased' WHERE submission_id = ?").bind(other).run()
    assert.equal((await call(`submissions/${other}/delete`, 'POST')).status, 409)
    await bindings.db.prepare("UPDATE forms_drive_copies SET state = 'pending' WHERE submission_id = ?").bind(other).run()
    assert.equal((await call(`submissions/${other}/delete`, 'POST')).status, 200)
    assert.equal(await copy(other), null)
  })
})

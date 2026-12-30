import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'vitest'
import { createFormsWorker } from '../../forms/worker.ts'
import { createBindings, manifest as base } from '../../forms/test/helpers.ts'
import { UPSERT_RUN, runParams } from '../store.ts'
import type { Env, Manifest, SchedulePlan } from '../../types.ts'

const MINUTE = 60_000
const TEN = Date.parse('2027-01-05T09:00Z')
const plan: SchedulePlan = {
  built: TEN - 24 * 60 * MINUTE,
  timeZone: 'Europe/Madrid',
  changes: [TEN, TEN + 120 * MINUTE],
  items: [
    { collection: 'blog', id: 'rebajas', title: 'Rebajas <b>', kind: 'Entrada', publish: TEN, retire: TEN + 120 * MINUTE },
    { collection: 'blog', id: 'verano', title: 'Verano', publish: TEN + 900 * MINUTE }
  ]
}
const PUSH = 'gho_pushAccessToken0000000000000000000'

describe('publishing by date', () => {
  const manifest: Manifest = { ...base, repo: 'acme/web', publish: { maintenance: ['dev@example.test'] }, schedule: plan }
  let env: Env
  let db: D1Database
  let clock: number
  let answer: number
  let asked: Array<{ at: number, body: any, token: string | null }>
  let sent: Array<{ to: string[], subject: string, text: string, html: string }>
  const fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url) === 'https://api.github.com/repos/acme/web/dispatches') {
      asked.push({ at: clock, body: JSON.parse(String(init!.body)), token: new Headers(init!.headers).get('authorization') })
      return new Response(answer === 204 ? null : '{}', { status: answer })
    }
    if (String(url) === 'https://api.github.com/repos/acme/web') return Response.json({ permissions: { push: true } })
    return new Response('{}', { status: 403 })
  }) as typeof globalThis.fetch
  const cron = async (at: number, site = manifest) => {
    clock = at
    const work: Array<Promise<unknown>> = []
    await createFormsWorker(site, { fetch, now: () => clock }).scheduled({}, env, { waitUntil: (promise: Promise<unknown>) => { work.push(promise) } } as never)
    await Promise.all(work)
  }
  // The cron of a site with dates, every five minutes.
  const every5 = async (from: number, to: number, site = manifest) => { for (let at = from; at <= to; at += 5 * MINUTE) await cron(at, site) }
  const minutes = () => asked.map(({ at }) => (at - TEN) / MINUTE)

  beforeEach(async () => {
    asked = []; sent = []; answer = 204
    db = (await createBindings()).db
    const binding = { async send (message: never) { sent.push(message); return { messageId: 'x@example.test' } } }
    env = { FORMS_DB: db, MAIL_SEND: binding as unknown as SendEmail, MAIL_CLOUDFLARE: 'forms@example.test', CMS_GITHUB_TOKEN: 'site-token' }
    await db.batch(['publish_schedule', 'publish_runs'].map(table => db.prepare(`DELETE FROM ${table}`)))
  })

  test('asks for it when the time comes, once, and not before', async () => {
    await every5(TEN - 30 * MINUTE, TEN + 10 * MINUTE)
    assert.deepEqual(minutes(), [0])
    assert.deepEqual(asked[0], { at: TEN, token: 'Bearer site-token', body: { event_type: 'sveltia-cms-publish', client_payload: { scheduled: '2027-01-05T09:00:00.000Z' } } })
    // The version that comes out of it no longer has that date ahead.
    await cron(TEN + 15 * MINUTE, { ...manifest, schedule: { ...plan, built: TEN + MINUTE, changes: plan.changes.slice(1) } })
    assert.equal(asked.length, 1)
    assert.equal(sent.length, 0)
  })

  test('two crons at once ask once; a site without dates never asks', async () => {
    await Promise.all([cron(TEN), cron(TEN)])
    assert.equal(asked.length, 1)
    await cron(TEN + 10_000 * MINUTE, { ...base, repo: 'acme/web' })
    assert.equal(asked.length, 1)
  })

  test('while it does not come out it is asked again, more and more apart, and told once', async () => {
    const site = { ...manifest, schedule: { ...plan, changes: [TEN] } }
    for (let at = 0; at <= 3 * 1440; at += at < 60 ? 15 : 60) await cron(TEN + at * MINUTE, site)
    assert.deepEqual(minutes(), [0, 15, 60, 240, 960, 2400, 3840])
    assert.deepEqual(sent.map(({ to, subject }) => [to, subject]), [[['dev@example.test'], 'No ha salido a su hora una publicación programada en example.test']])
    assert.match(sent[0]!.text, /- Entrada «Rebajas <b>»: tenía que publicarse el 5 de enero de 2027 a las 10:00/)
    assert.match(sent[0]!.text, /agotado sus minutos[\s\S]*github\.com\/acme\/web\/actions/)
    assert.match(sent[0]!.html, /Rebajas &lt;b&gt;/)
    assert.doesNotMatch(sent[0]!.text, /Verano/)
  })

  test('GitHub says no: told at the second one, with the reason; passing, nobody is told', async () => {
    answer = 404
    await cron(TEN)
    assert.equal(sent.length, 0)
    await cron(TEN + 15 * MINUTE)
    assert.match(sent[0]!.text, /el permiso no alcanza este repositorio \(github_404\)/)
    await cron(TEN + 60 * MINUTE)
    assert.equal(sent.length, 1)
  })

  test('without permission to ask, it is told too', async () => {
    delete env.CMS_GITHUB_TOKEN
    await cron(TEN)
    await cron(TEN + 15 * MINUTE)
    assert.equal(asked.length, 0)
    assert.match(sent[0]!.text, /cms_token_missing/)
  })

  test('a failed build keeps the old Worker running and maintenance gets its own notice', async () => {
    await cron(TEN)
    await db.prepare(UPSERT_RUN).bind(...runParams({ sha: 'a'.repeat(40), state: 'failed', fault: 'content', cms: 1, author: 'Ana', email: 'ana@example.org', issues: '[]', stage: 'build', detail: '', updated_at: TEN + 2 * MINUTE })).run()
    await every5(TEN + 5 * MINUTE, TEN + 65 * MINUTE)
    assert.deepEqual(minutes(), [0, 15, 60])
    assert.deepEqual(sent.map(({ subject }) => subject), ['Tu cambio en example.test no se ha publicado', 'No ha salido a su hora una publicación programada en example.test'])
  })

  test('the next date does not wait for the previous one', async () => {
    await every5(TEN, TEN + 125 * MINUTE)
    assert.deepEqual(minutes(), [0, 15, 60, 120])
    assert.equal(asked.at(-1)!.body.client_payload.scheduled, '2027-01-05T11:00:00.000Z')
  })

  test('the notice mentions only the dates due when the attempt was claimed', async () => {
    const later = TEN + 61 * MINUTE
    const site = { ...manifest, schedule: { ...plan, changes: [TEN, later], items: [{ ...plan.items[0]!, retire: later }] } }
    await every5(TEN, TEN + 60 * MINUTE, site)
    await every5(TEN + 65 * MINUTE, TEN + 130 * MINUTE, site)
    assert.equal(sent.length, 2)
    assert.doesNotMatch(sent[0]!.text, /tenía que retirarse/)
    assert.doesNotMatch(sent[1]!.text, /tenía que publicarse/)
  })

  test('a date long gone is not asked for every five minutes, and is told', async () => {
    const late = TEN + 200 * 1440 * MINUTE
    const site = { ...manifest, schedule: { ...plan, changes: [TEN] } }
    await every5(late, late + 10 * MINUTE, site)
    assert.equal(asked.length, 1)
    await cron(late + 15 * MINUTE, site)
    await cron(late + 60 * MINUTE, site)
    assert.deepEqual([asked.length, sent.length], [3, 1])
  })

  test('a push that fails told nobody: the date is told. The next one does not repeat the first', async () => {
    await cron(TEN)
    await db.prepare(UPSERT_RUN).bind(...runParams({ sha: 'b'.repeat(40), state: 'failed', fault: 'system', cms: 0, author: 'Dev', email: '', issues: '[]', stage: 'build', detail: '', updated_at: TEN + 2 * MINUTE })).run()
    await every5(TEN + 5 * MINUTE, TEN + 185 * MINUTE)
    assert.equal(sent.length, 2)
    assert.match(sent[0]!.text, /tenía que publicarse/)
    assert.doesNotMatch(sent[1]!.text, /tenía que publicarse/)
    assert.match(sent[1]!.text, /tenía que retirarse el 5 de enero de 2027 a las 12:00/)
  })

  test('the panel gets the dates with a session, and without it nobody does', async () => {
    clock = TEN - MINUTE
    const worker = createFormsWorker(manifest, { fetch, now: () => clock })
    const ask = (headers = {}) => worker.fetch(new Request('https://example.test/api/publish/admin/status', { headers }), env)
    const closed = await ask()
    assert.equal(closed.status, 401)
    assert.doesNotMatch(await closed.text(), /Rebajas/)
    assert.deepEqual((await (await ask({ authorization: `GitHub ${PUSH}` })).json<any>()).schedule, { built: plan.built, timeZone: 'Europe/Madrid', items: plan.items })
  })
})

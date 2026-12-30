import assert from 'node:assert/strict'
import { beforeAll as before, beforeEach, describe, test } from 'vitest'
import { createFormsWorker } from '../../forms/worker.ts'
import { createBindings, credentials, manifest } from '../../forms/test/helpers.ts'
import { sendNotices } from '../../publish/notice.ts'
import { createMailer } from '../../mail/index.ts'
import { createBroker, siteKey } from '../broker.ts'
import { pack, sealPass, unpack } from '../pass.ts'
import { operationOf } from '../graphql.ts'
import { writable } from '../paths.ts'
import type { Env, Manifest } from '../../types.ts'

const SITE = 'https://example.test'
const REPO = 'acme/web'
const HEAD = 'a'.repeat(40)
const SAVED = 'b'.repeat(40)
const site: Manifest = { ...manifest, repo: REPO, access: { branch: 'main', paths: ['.sveltia/media/', 'public/uploads/', 'src/content/blog/', 'src/data/site.yml'], extensions: ['md'] } }

let env: Env
let clock = 1_900_000_000_000
let mails: { to: string[], text: string }[]
let calls: { method: string, url: string, body: any, auth: string | null }[]
let google: { status: number, claims: Record<string, unknown> }
let exchanged: URLSearchParams
let githubStatus: number
const codes = new Map<string, { address: URL }>()
let count = 0
let ip = 0
let db: D1Database
const now = () => clock

const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input)
  if (url === 'https://oauth2.googleapis.com/token') {
    exchanged = init.body as URLSearchParams
    const issued = codes.get(exchanged.get('code')!)
    if (!issued && exchanged.get('code')!.startsWith('issued-')) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    if (issued) {
      // Like Google: one use, and only with the client and the return address it was asked with.
      codes.delete(exchanged.get('code')!)
      if (['client_id', 'redirect_uri'].some(name => issued.address.searchParams.get(name) !== exchanged.get(name)) || issued.address.searchParams.has('code_challenge') !== exchanged.has('code_verifier')) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ id_token: `x.${encode({ aud: exchanged.get('client_id'), iss: 'https://accounts.google.com', exp: clock / 1000 + 60, nonce: issued.address.searchParams.get('nonce'), email: 'ana@example.test', email_verified: true, hd: 'example.test' })}.x` })
    }
    return Response.json({ id_token: `x.${encode(google.claims)}.x` }, { status: google.status })
  }
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
  calls.push({ method: init.method ?? 'GET', url, body, auth: new Headers(init.headers).get('authorization') })
  if (githubStatus !== 200) return Response.json({ message: 'x' }, { status: githubStatus })
  if (url === `https://api.github.com/repos/${REPO}`) return Response.json({ name: 'web', full_name: REPO, private: true, owner: { login: 'acme', type: 'Organization' }, temp_clone_token: 'SECRET', permissions: { push: false } })
  if (url.endsWith('/graphql') && body.query.startsWith('mutation')) return Response.json({ data: { createCommitOnBranch: { commit: { oid: SAVED, committedDate: 'x' } } } })
  return Response.json({ ok: true })
}) as typeof fetch

const worker = (value: Manifest = site) => createFormsWorker(value, { fetch: fakeFetch, now })
const call = async (path: string, { method = 'POST', body, headers = {}, on = site }: { method?: string, body?: unknown, headers?: Record<string, string>, on?: Manifest } = {}) => {
  const response = await worker(on).fetch(new Request(`${SITE}/api/${path}`, { method, redirect: 'manual', headers: { ...(method === 'POST' ? { origin: SITE } : {}), 'cf-connecting-ip': `10.0.0.${ip}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env, null)
  const text = await response.text()
  return { status: response.status, headers: response.headers, body: (response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : text) as any }
}
const add = (email: string, role: string) => db.prepare('INSERT INTO admin_people (email, name, role, created_at) VALUES (?, ?, ?, 0)').bind(email, '', role).run()
const codeOf = (mail: { text: string }) => /(\d{4} \d{4})/.exec(mail.text)![1]!
const signIn = async (email: string) => {
  const { body } = await call('access/code', { body: { email } })
  return (await call('access/verify', { body: { id: body.id, code: codeOf(mails.at(-1)!) } })).body as { token: string, role: string }
}

before(async () => { db = (await createBindings()).db })
beforeEach(async () => {
  for (const table of ['admin_people', 'admin_sessions', 'admin_codes', 'admin_commits', 'forms_rate', 'publish_runs']) await db.prepare(`DELETE FROM ${table}`).run()
  clock += 3_600_000
  ip++
  mails = []
  calls = []
  githubStatus = 200
  env = {
    FORMS_DB: db,
    MAIL_CLOUDFLARE: 'web@example.test',
    MAIL_SEND: { send: async (message: any) => { mails.push({ to: [message.to].flat(), text: message.text ?? '' }); return { messageId: 'm' } } } as unknown as SendEmail,
    CMS_GITHUB_TOKEN: 'site-token',
    FORMS_GRANT_KEY: btoa('k'.repeat(32)),
    FORMS_GOOGLE_CLIENT_ID: 'client',
    FORMS_GOOGLE_CLIENT_SECRET: 'secret',
    FORMS_GMAIL_CREDENTIALS: JSON.stringify(credentials)
  }
  await add('ana@example.test', 'editor')
  await add('luis@example.test', 'forms')
})

describe('code by mail', () => {
  test('someone on the list gets in; the code works once and only where it was asked for', async () => {
    const asked = await call('access/code', { body: { email: ' Ana@Example.test ' } })
    assert.equal(asked.status, 200)
    assert.deepEqual(mails[0]!.to, ['ana@example.test'])
    const code = codeOf(mails[0]!)
    assert.equal((await call('access/verify', { body: { id: 'x'.repeat(22), code } })).status, 400)
    const entered = await call('access/verify', { body: { id: asked.body.id, code } })
    assert.match(entered.body.token, /^solea_/)
    assert.equal(entered.body.role, 'editor')
    assert.equal((await call('access/verify', { body: { id: asked.body.id, code } })).body.error, 'code_invalid')
    // Neither the code nor the session is stored as it is.
    const stored = JSON.stringify([(await db.prepare('SELECT * FROM admin_sessions').all()).results, (await db.prepare('SELECT * FROM admin_codes').all()).results])
    assert.ok(!stored.includes(entered.body.token))
  })

  test('someone who is not on it: same answer, no mail and no way in', async () => {
    const asked = await call('access/code', { body: { email: 'eva@example.test' } })
    assert.equal(asked.status, 200)
    assert.deepEqual(Object.keys(asked.body), ['id'])
    assert.equal(mails.length, 0)
    assert.equal((await call('access/verify', { body: { id: asked.body.id, code: '12345678' } })).body.error, 'code_invalid')
  })

  test('five attempts, ten minutes, and limits per address for anyone', async () => {
    const { body: { id } } = await call('access/code', { body: { email: 'ana@example.test' } })
    const code = codeOf(mails[0]!)
    const wrong = code === '1111 1111' ? '22222222' : '11111111'
    for (let index = 0; index < 5; index++) assert.equal((await call('access/verify', { body: { id, code: wrong } })).status, 400)
    assert.equal((await call('access/verify', { body: { id, code } })).status, 400)
    const late = await call('access/code', { body: { email: 'ana@example.test' } })
    clock += 11 * 60_000
    assert.equal((await call('access/verify', { body: { id: late.body.id, code: codeOf(mails[1]!) } })).status, 400)
    const ask = async (email: string, times: number) => {
      let status = 200
      for (let index = 0; index < times; index++) status = (await call('access/code', { body: { email } })).status
      return status
    }
    for (const email of ['ana@example.test', 'eva@example.test']) {
      assert.equal(await ask(email, 6), 429, email)
      // Whoever asks from somewhere else still gets theirs, up to a limit for the address.
      ip++
      assert.equal(await ask(email, 1), 200, email)
      for (let index = 0; index < 4; index++) { ip++; await ask(email, 5) }
      ip++
      assert.equal(await ask(email, 1), 429, email)
    }
  })

  test('another origin, another method, or a site without `access`: nothing', async () => {
    assert.equal((await call('access/code', { body: { email: 'ana@example.test' }, headers: { origin: 'https://evil.test' } })).status, 403)
    assert.equal((await call('access/code', { method: 'GET' })).status, 405)
    const { access: _, ...without } = site
    assert.equal((await call('access/code', { body: { email: 'ana@example.test' }, on: without })).status, 404)
    const { token } = await signIn('ana@example.test')
    assert.equal((await call('forms/admin/summary', { method: 'GET', headers: { authorization: `GitHub ${token}` }, on: without })).status, 401)
  })
})

describe('Google', () => {
  const start = async () => {
    const response = await call('access/google')
    const url = new URL(response.body.url)
    const nonce = url.searchParams.get('nonce')!
    google = { status: 200, claims: { aud: 'client', iss: 'https://accounts.google.com', exp: clock / 1000 + 60, nonce, email: 'Ana@example.test', email_verified: true, hd: 'example.test' } }
    return { state: url.searchParams.get('state')!, cookie: response.headers.get('set-cookie')!.split(';')[0]!, url }
  }
  const back = ({ state, cookie }: { state: string, cookie: string }, extra = '&code=c') => call(`forms/admin/google/callback?state=${state}${extra}`, { method: 'GET', headers: { cookie } })

  test('a verified address of the list comes back with a session no address shows', async () => {
    const flow = await start()
    assert.equal(flow.url.searchParams.get('redirect_uri'), `${SITE}/api/forms/admin/google/callback`)
    assert.equal(flow.url.searchParams.get('scope'), 'openid email')
    const answer = await back(flow)
    assert.equal(answer.headers.get('location'), '/admin/login/#google')
    const cookie = answer.headers.getSetCookie().find(item => item.startsWith('solea_session='))!
    assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/)
    const session = await call('access/session', { headers: { cookie: cookie.split(';')[0]! } })
    assert.equal(session.body.email, 'ana@example.test')
    assert.match(session.headers.get('set-cookie')!, /Max-Age=0/)
    assert.equal((await call('access/session')).status, 401)
  })

  test('refused: not on the list, unverified, other audience, other nonce, other browser, cancelled, expired', async () => {
    const result = async (claims: Record<string, unknown>, change: Partial<{ state: string, cookie: string }> = {}, extra?: string) => {
      const flow = await start()
      Object.assign(google.claims, claims)
      const answer = await back({ ...flow, ...change }, extra)
      assert.ok(!answer.headers.getSetCookie().some(item => /^solea_session=./.test(item)))
      return answer.headers.get('location')
    }
    assert.equal(await result({ email: 'eva@example.test' }), '/admin/login/#denied')
    assert.equal(await result({ email_verified: false }), '/admin/login/#denied')
    assert.equal(await result({ hd: undefined }), '/admin/login/#external')
    assert.equal(await result({ hd: undefined, email: 'eva@gmail.com' }), '/admin/login/#denied')
    assert.equal(await result({ aud: 'other' }), '/admin/login/#failed')
    assert.equal(await result({ nonce: 'other' }), '/admin/login/#failed')
    assert.equal(await result({ iss: 'https://evil.test' }), '/admin/login/#failed')
    assert.equal(await result({ exp: 1 }), '/admin/login/#failed')
    assert.equal(await result({}, { cookie: '' }), '/admin/login/#expired')
    assert.equal(await result({}, {}, '&error=access_denied'), '/admin/login/#cancelled')
    const flow = await start()
    clock += 11 * 60_000
    assert.equal((await back(flow)).headers.get('location'), '/admin/login/#expired')
  })

  test('its own client, without touching the one of Gmail', async () => {
    Object.assign(env, { ACCESS_GOOGLE_CLIENT_ID: 'entering', ACCESS_GOOGLE_CLIENT_SECRET: 'entering-secret' })
    const flow = await start()
    assert.equal(flow.url.searchParams.get('client_id'), 'entering')
    google.claims.aud = 'entering'
    assert.equal((await back(flow)).headers.get('location'), '/admin/login/#google')
    assert.deepEqual([exchanged.get('client_id'), exchanged.get('client_secret'), exchanged.get('redirect_uri')], ['entering', 'entering-secret', `${SITE}/api/forms/admin/google/callback`])
    assert.equal(env.FORMS_GOOGLE_CLIENT_ID, 'client')
    // A token for the Gmail client is not one for entering.
    const other = await start()
    assert.equal((await back(other)).headers.get('location'), '/admin/login/#failed')
    // Half configured: no Google, instead of the other client.
    env.ACCESS_GOOGLE_CLIENT_SECRET = ''
    assert.equal((await call('access/options', { method: 'GET' })).body.google, false)
  })

  describe('through the agency’s Worker', () => {
    const RELAY = 'https://acceso.example.test/api/access/google/relay'
    const FORWARDS = 'https://acceso.example.test/api/forms/google/relay'
    const CALLBACK = '/api/forms/admin/google/callback'
    const MASTER = 'm'.repeat(40)
    const agency = { SITE_KEYS_SECRET: MASTER, GOOGLE_CLIENT_ID: 'entering', GOOGLE_CLIENT_SECRET: 'only-here', FORMS_OAUTH_RELAY_HOSTS: 'example.test,hostile.test' }
    const broker = createBroker({ fetch: fakeFetch, now })
    // What Google does: back to the return address of the request, with a code tied to it and the state as it came.
    const visit = async (address: URL | string) => {
      const response = await broker.fetch(new Request(address), agency)
      return response.status === 302 ? new URL(response.headers.get('location')!) : null
    }
    const relay = async (address: URL, more = '') => {
      const code = `issued-${++count}`
      codes.set(code, { address })
      return await visit(`${address.searchParams.get('redirect_uri')}?state=${encodeURIComponent(address.searchParams.get('state')!)}${more || `&code=${code}`}`)
    }
    const finish = (query: string, cookie: string) => call(`forms/admin/google/callback${query}`, { method: 'GET', headers: { cookie } })
    const begin = async () => {
      Object.assign(env, { CMS_TOKEN_KEY: await siteKey(MASTER, REPO), ACCESS_GOOGLE_CLIENT_ID: 'entering', ACCESS_GOOGLE_REDIRECT: RELAY })
      return await start()
    }

    test('someone on the list gets in, and the site never has the code nor the client’s secret', async () => {
      const flow = await begin()
      assert.equal((await call('access/options', { method: 'GET' })).body.google, true)
      assert.equal(flow.url.searchParams.get('redirect_uri'), RELAY)
      const target = await relay(flow.url)
      assert.equal(target!.origin + target!.pathname, SITE + CALLBACK)
      assert.equal(target!.searchParams.get('code'), null)
      assert.deepEqual([exchanged.get('client_secret'), exchanged.get('redirect_uri')], ['only-here', RELAY])
      const answer = await finish(target!.search, flow.cookie)
      assert.equal(answer.headers.get('location'), '/admin/login/#google')
      // A code already used gives no other pass.
      const spent = await visit(`${RELAY}?state=${flow.state}&code=issued-${count}`)
      assert.deepEqual([spent!.searchParams.get('pass'), spent!.searchParams.get('error')], [null, 'exchange'])
      assert.match(answer.headers.get('set-cookie')!, /solea_session=solea_/)
    })

    test('a site of the list cannot collect a sign-in started at another', async () => {
      const flow = await begin()
      const hostile = `https://hostile.test${CALLBACK}`
      const [body, signature] = flow.url.searchParams.get('state')!.split('.')
      const original = `?state=${body}.${signature}`
      // Changing the return address of the state changes nothing: the pass goes where the nonce says.
      const forged = new URL(flow.url)
      forged.searchParams.set('state', `${pack({ ...unpack<object>(body), s: hostile })}.${signature}`)
      const target = await relay(forged)
      assert.equal(target!.hostname, 'example.test')
      // And there, the browser of whoever opened the address did not start anything.
      assert.equal((await finish(`${original}&pass=${target!.searchParams.get('pass')}`, '')).headers.get('location'), '/admin/login/#expired')
      // By the return address that forwards codes («Conectar Gmail»), with whatever state: the code does reach the
      // hostile site, but neither this site nor the agency's Worker takes it.
      for (const redirect of new Set([FORWARDS, RELAY])) {
        const old = new URL(flow.url)
        old.searchParams.set('redirect_uri', redirect)
        old.searchParams.set('state', `${pack({ s: hostile })}.x`)
        const loose = await relay(old)
        const code = loose?.searchParams.get('code')
        if (redirect === FORWARDS) assert.ok(code)
        if (!code) continue
        assert.equal((await finish(`${original}&code=${code}`, flow.cookie)).headers.get('location'), '/admin/login/#failed')
        for (const door of [FORWARDS, RELAY]) {
          const redeemed = await visit(`${door}${original}&code=${code}`)
          assert.equal(redeemed?.searchParams.get('pass') ?? null, null, door)
        }
      }
      // Changing the nonce too: the pass that reaches the hostile site says it is for it, or is signed with its key.
      const { n } = unpack<{ n: string }>(flow.url.searchParams.get('nonce'))
      for (const p of [REPO, 'hostile/web']) {
        const other = new URL(forged)
        other.searchParams.set('nonce', pack({ n, s: hostile, p }))
        const stolen = await relay(other)
        assert.equal(stolen!.hostname, 'hostile.test')
        assert.equal((await finish(`${original}&pass=${stolen!.searchParams.get('pass')}`, flow.cookie)).headers.get('location'), '/admin/login/#failed', p)
      }
      assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM admin_sessions').first<{ n: number }>())!.n, 0)
    })

    test('a pass is for one minute, one browser and one key; a refusal is told', async () => {
      const flow = await begin()
      const good = (await relay(flow.url))!
      clock += 61_000
      assert.equal((await finish(good.search, flow.cookie)).headers.get('location'), '/admin/login/#failed')
      const again = await begin()
      const { n } = unpack<{ n: string }>(again.url.searchParams.get('nonce'))
      const pass = { n: n!, s: SITE + CALLBACK, p: REPO, e: clock + 60_000, email: 'ana@example.test', verified: true, hd: 'example.test' }
      assert.equal((await finish(`?state=${again.state}&pass=${await sealPass('site_other', pass)}`, again.cookie)).headers.get('location'), '/admin/login/#failed')
      const refused = (await relay(again.url, '&error=access_denied'))!
      assert.equal((await finish(refused.search, again.cookie)).headers.get('location'), '/admin/login/#cancelled')
      const strange = new URL(again.url)
      strange.searchParams.set('state', `${pack({ s: 'https://not-listed.test' + CALLBACK, p: REPO })}.x`)
      assert.equal(await relay(strange), null)
      // The return address of before, which forwards the code, is not used to sign in.
      env.ACCESS_GOOGLE_REDIRECT = FORWARDS
      assert.equal((await call('access/options', { method: 'GET' })).body.google, false)
    })

    test('without the key of the site, Google is not offered', async () => {
      await begin()
      delete env.CMS_TOKEN_KEY
      assert.equal((await call('access/options', { method: 'GET' })).body.google, false)
      // Nor with the shared return address of «Conectar Gmail».
      for (const name of ['ACCESS_GOOGLE_CLIENT_ID', 'ACCESS_GOOGLE_REDIRECT'] as const) delete env[name]
      env.FORMS_GOOGLE_REDIRECT = FORWARDS
      assert.equal((await call('access/options', { method: 'GET' })).body.google, false)
    })
  })

  test('the state of a visitor never connects a Gmail account', async () => {
    const { state, cookie } = await start()
    // Same signature, but presented as if it were for connecting: the payload is signed too.
    const [body, signature] = state.split('.')
    const payload = JSON.parse(atob(body!.replace(/-/g, '+').replace(/_/g, '/')))
    delete payload.k
    const nonce = cookie.split('=')[1]
    const answer = await call(`forms/admin/google/callback?state=${encode(payload)}.${signature}&code=c`, { method: 'GET', headers: { cookie: `forms_oauth=${nonce}` } })
    assert.equal(answer.status, 400)
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM forms_grants').first<{ n: number }>())!.n, 0)
  })
})

describe('roles and sessions', () => {
  const get = (path: string, token: string) => call(path, { method: 'GET', headers: { authorization: `GitHub ${token}` } })
  const post = (path: string, token: string) => call(path, { headers: { authorization: `GitHub ${token}` }, body: {} })

  test('`forms` reads the forms and nothing else', async () => {
    const { token, role } = await signIn('luis@example.test')
    assert.equal(role, 'forms')
    const { body } = await get('forms/admin/summary', token)
    assert.equal(body.actor, 'forms')
    assert.equal(body.google, null)
    assert.ok(!JSON.stringify(body).includes(credentials.main.account))
    assert.equal((await get('forms/admin/submissions', token)).status, 200)
    const id = '0'.repeat(20)
    for (const path of [`submissions/${id}/delete`, 'submissions/delete', 'retention', 'google/connect', `labels/${id}/delete`, `jobs/${id}:owner/discard`, `jobs/${id}:owner/resend`]) assert.equal((await post(`forms/admin/${path}`, token)).status, 403, path)
    assert.equal((await get('mail/admin/summary', token)).status, 403)
    assert.equal((await get('publish/admin/status', token)).status, 403)
    assert.equal((await call('cms/api/v3/user', { method: 'GET', headers: { authorization: `token ${token}` } })).status, 403)
    assert.equal(calls.length, 0)
  })

  test('`editor` has every panel; GitHub is asked with the token of the site', async () => {
    const { token } = await signIn('ana@example.test')
    assert.equal((await get('mail/admin/summary', token)).status, 200)
    assert.equal((await get('publish/admin/status', token)).status, 200)
    assert.ok(calls.length && calls.every(item => item.auth === 'Bearer site-token'))
  })

  test('the links of the project are only for whoever has the whole panel', async () => {
    const links = [{ label: 'Hoja', url: 'https://hoja.example/1' }]
    const on = { ...site, links }
    const ask = async (token?: string) => call('forms/admin/panel', { method: 'GET', on, headers: token ? { authorization: `GitHub ${token}` } : {} })
    assert.deepEqual((await ask((await signIn('ana@example.test')).token)).body, { actor: 'editor', links })
    assert.deepEqual((await ask((await signIn('luis@example.test')).token)).body, { actor: 'forms', links: [] })
    assert.equal((await ask()).status, 401)
    assert.doesNotMatch(JSON.stringify((await call('access/options', { method: 'GET', on })).body), /hoja/)
  })

  test('a site without content to edit: people get in and the repository stays closed', async () => {
    const on: Manifest = { ...site, access: { branch: 'main', paths: [], extensions: [] } }
    const { token } = await signIn('ana@example.test')
    assert.equal((await call('forms/admin/summary', { method: 'GET', on, headers: { authorization: `GitHub ${token}` } })).status, 200)
    calls = []
    for (const path of ['user', `repos/${REPO}`, `repos/${REPO}/contents/package.json`]) assert.equal((await call(`cms/api/v3/${path}`, { method: 'GET', on, headers: { authorization: `token ${token}` } })).status, 404)
    assert.equal((await call(`cms/api/v3/repos/${REPO}/dispatches`, { on, body: {}, headers: { authorization: `token ${token}` } })).status, 404)
    assert.equal(calls.length, 0)
  })

  test('a session ends by signing out, by time, by changing the role and by removing the person', async () => {
    const one = await signIn('ana@example.test')
    await call('access/logout', { body: { token: one.token } })
    assert.equal((await get('forms/admin/summary', one.token)).body.error, 'session_expired')
    const two = await signIn('ana@example.test')
    await db.prepare("UPDATE admin_people SET role = 'forms' WHERE email = 'ana@example.test'").run()
    assert.equal((await get('mail/admin/summary', two.token)).status, 403)
    await db.prepare("DELETE FROM admin_people WHERE email = 'ana@example.test'").run()
    assert.equal((await get('forms/admin/summary', two.token)).status, 401)
    const three = await signIn('luis@example.test')
    clock += 31 * 24 * 3_600_000
    assert.equal((await get('forms/admin/summary', three.token)).status, 401)
  })
})

const QUERY = 'query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { defaultBranchRef { name } } }'
const COMMIT = 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid committedDate file_0: file(path: "a") { oid } } } }'
const input = (change: Record<string, unknown> = {}, files: Record<string, unknown> = {}) => ({
  branch: { repositoryNameWithOwner: REPO, branchName: 'main' },
  expectedHeadOid: HEAD,
  message: { headline: 'Update [cms]' },
  fileChanges: { additions: [{ path: 'src/content/blog/a.md', contents: 'eA==' }], deletions: [], ...files },
  ...change
})

describe('GitHub through the Worker', () => {
  let token: string
  beforeEach(async () => { token = (await signIn('ana@example.test')).token; calls = [] })
  const cms = (path: string, options: { method?: string, body?: unknown } = {}) => call(`cms/api/${path}`, { method: 'GET', ...options, headers: { authorization: `token ${token}` } })
  const save = (values: unknown, query = COMMIT) => cms('graphql', { method: 'POST', body: { query, variables: { owner: 'acme', repo: 'web', input: values } } })

  test('who they are and the repository, without anything secret', async () => {
    assert.equal((await cms('v3/user')).body.email, 'ana@example.test')
    const { body } = await cms(`v3/repos/${REPO}`)
    assert.deepEqual(body.permissions, { pull: true, push: true, admin: false })
    assert.ok(!JSON.stringify(body).includes('SECRET'))
  })

  test('only reading, and only that repository', async () => {
    assert.equal((await cms(`v3/repos/${REPO}/git/trees/${HEAD}?recursive=1`)).status, 200)
    assert.equal(calls.at(-1)!.url, `https://api.github.com/repos/${REPO}/git/trees/${HEAD}?recursive=1`)
    for (const path of ['v3/repos/acme/other', `v3/repos/${REPO}-2`, 'v3/user/repos', `v3/repos/${REPO}/actions/secrets`, `v3/repos/${REPO}/keys`, `v3/repos/${REPO}/contents/%2e%2e/%2e%2e/other`, 'v3/orgs/acme']) {
      assert.ok([403, 404].includes((await cms(path)).status), path)
    }
    for (const method of ['PUT', 'PATCH', 'DELETE', 'POST']) assert.equal((await cms(`v3/repos/${REPO}/contents/a.md`, { method, body: {} })).status, 403)
    assert.equal(calls.length, 1)
  })

  test('a GitHub token is not a session of the bridge, nor the other way round', async () => {
    assert.equal((await call('cms/api/v3/user', { method: 'GET', headers: { authorization: `token gho_${'x'.repeat(36)}` } })).status, 401)
    assert.equal((await call('cms/api/v3/user', { method: 'GET' })).status, 401)
  })

  test('saving: content yes, and who did it is written down; code, workflows and configuration no', async () => {
    const saved = await save(input())
    assert.equal(saved.body.data.createCommitOnBranch.commit.oid, SAVED)
    assert.deepEqual(calls[0]!.body.variables.input.branch, { repositoryNameWithOwner: REPO, branchName: 'main' })
    assert.equal((await db.prepare('SELECT email FROM admin_commits WHERE sha = ?').bind(SAVED).first<{ email: string }>())!.email, 'ana@example.test')
    for (const path of ['.github/workflows/x.yml', 'src/pages/index.astro', 'src/content/blog/x.ts', 'public/admin/config.yml', 'package.json', 'src/content/blog/../../x.md', 'src/content/blogs/x.md', 'public/uploads/x.html', 'public/uploads/logo.svg']) {
      assert.equal((await save(input({}, { additions: [{ path, contents: '' }] }))).body.error, 'cms_path_forbidden', path)
      assert.equal((await save(input({}, { deletions: [{ path }] }))).status, 403, path)
    }
    assert.equal((await save(input({ branch: { repositoryNameWithOwner: REPO, branchName: 'other' } }))).status, 403)
    assert.equal((await save(input({ branch: { repositoryNameWithOwner: 'acme/other', branchName: 'main' } }))).status, 403)
    assert.equal((await save(input({ branch: { id: 'X' } }))).status, 403)
    assert.equal(calls.length, 1)
  })

  test('queries of another repository are refused', async () => {
    assert.equal((await cms('graphql', { method: 'POST', body: { query: QUERY, variables: { owner: 'acme', repo: 'web' } } })).status, 200)
    assert.equal((await cms('graphql', { method: 'POST', body: { query: QUERY, variables: { owner: 'acme', repo: 'other' } } })).status, 403)
  })

  test('«Publicar cambios», with its own event only', async () => {
    await cms(`v3/repos/${REPO}/dispatches`, { method: 'POST', body: { event_type: 'other', client_payload: { x: 1 } } })
    assert.deepEqual(calls[0]!.body, { event_type: 'sveltia-cms-publish', client_payload: { branch: 'main' } })
  })

  test('if the token of the site stops working the person is not signed out', async () => {
    githubStatus = 401
    assert.equal((await cms(`v3/repos/${REPO}`)).status, 503)
    delete env.CMS_GITHUB_TOKEN
    assert.equal((await cms(`v3/repos/${REPO}`)).body.error, 'cms_token_missing')
  })

  test('the notice of a change that was not published goes to who saved it', async () => {
    await save(input())
    mails = []
    await db.prepare("INSERT INTO publish_runs (sha, state, fault, cms, author, email, issues, stage, detail, started_at, updated_at, notice, notice_to, notice_attempts) VALUES (?, 'failed', 'content', 1, 'app[bot]', '1+app[bot]@users.noreply.github.com', '[]', 'build', '', ?, ?, 'pending', '', 0)").bind(SAVED, clock, clock).run()
    await sendNotices({ env, db, manifest: site, mailer: createMailer({ fetch: fakeFetch }), now })
    assert.deepEqual(mails[0]!.to, ['ana@example.test'])
  })
})

test('GraphQL: what gets out of the repository or does something else is refused', () => {
  assert.equal(operationOf(QUERY), 'query')
  assert.equal(operationOf(COMMIT), 'commit')
  assert.equal(operationOf('query($owner: String!, $repo: String!, $branch: String!) { repository(owner: $owner, name: $repo) { ref(qualifiedName: $branch) { target { ... on Commit { history(first: 1) { nodes { oid author { name email user { id: databaseId login } } } } } } } } }'), 'query')
  assert.equal(operationOf('query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { a: object(expression: "main:owner } {.md") { oid } } }'), 'query')
  const inside = (text: string) => `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${text} } }`
  for (const text of [
    '{ viewer { login } }',
    'query { viewer { login } }',
    'query { repository(owner: "acme", name: "other") { id } }',
    inside('id } other: repository(owner: "a", name: "b") { id'),
    inside('owner { login }'),
    inside('tempCloneToken'),
    inside('x: tempCloneToken'),
    inside('x: owner { repositories(first: 9) { nodes { name } } }'),
    inside('ref(qualifiedName: "x") { target { ... on Commit { author { user { repositories { nodes { name } } } } } } }'),
    inside('...F') + ' fragment F on Repository { owner { login } }',
    QUERY + ' ' + COMMIT,
    'mutation($input: X!) { deleteRef(input: $input) { clientMutationId } }',
    'mutation($input: X!) { createCommitOnBranch(input: $input) { commit { oid } } deleteRef(input: {refId: "x"}) { clientMutationId } }',
    'mutation($input: X!) { createCommitOnBranch(input: {branch: {}}) { commit { oid } } }',
    'mutation($input: X!) { createCommitOnBranch(input: $input) { commit { repository { owner { login } } } } }',
    'subscription { x }',
    inside('"'),
    ''
  ]) assert.equal(operationOf(text), null, text)
})

test('paths: hidden names, controls and code', () => {
  const spec = { paths: ['src/content/', 'src/data/site.yml'], extensions: ['yml'] }
  for (const path of ['src/content/a.md', 'src/content/a/b.jpg', 'src/content/a.yml', 'src/data/site.yml']) assert.ok(writable(spec, path), path)
  for (const path of ['src/content/', 'src/content//a.md', '/src/content/a.md', 'src/content/./a.md', 'src\\content\\a.md', 'src/content/a\n.md', 'src/content/a.MJS', 'src/content/a.SVG', 'src/content/a.toml', 'src/content/a.mdx', 'src/data/other.yml', 'src/content/.git/config', null, 3]) assert.ok(!writable(spec, path), String(path))
})

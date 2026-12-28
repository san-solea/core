import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'vitest'
import { createBroker } from '../broker.ts'
import type { BrokerEnv } from '../broker.ts'
import type { Fetch } from '../../types.ts'

const HERE = 'https://acceso.example.test'
let env: BrokerEnv
let calls: { url: string, body: any }[]
let reply: () => Response
const broker = createBroker({ fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  calls.push({ url: String(input), body: JSON.parse(String(init.body)) })
  return reply()
}) as Fetch })
const ask = (path: string, init?: RequestInit) => broker.fetch(new Request(HERE + path, { redirect: 'manual', ...init }), env)
const begin = async (site: string, more = '') => {
  const response = await ask(`/auth?provider=github&site_id=${site}${more}`)
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!
  return { response, cookie, state: new URL(response.headers.get('location') ?? 'https://none.test').searchParams.get('state') }
}

beforeEach(() => {
  calls = []
  reply = () => Response.json({ access_token: 'ghu_person', refresh_token: 'ghr_person', token_type: 'bearer' })
  env = { GITHUB_APP_CLIENT_ID: 'Iv1.x', GITHUB_APP_CLIENT_SECRET: 'app-secret', FORMS_OAUTH_RELAY_HOSTS: 'web.test, *.acme.workers.dev' }
})

describe('signing in to the CMS with GitHub', () => {
  test('a listed site goes to GitHub and the token comes back only for its origin', async () => {
    const { response, cookie, state } = await begin('web.test', '&scope=repo,user')
    assert.equal(response.status, 302)
    const to = new URL(response.headers.get('location')!)
    assert.equal(to.origin + to.pathname, 'https://github.com/login/oauth/authorize')
    assert.deepEqual(Object.fromEntries(to.searchParams), { client_id: 'Iv1.x', redirect_uri: `${HERE}/callback`, state })
    assert.match(response.headers.get('set-cookie')!, /^__Host-github-login=.+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/)

    const back = await ask(`/callback?code=c0de&state=${state}`, { headers: { cookie: `other=1; ${cookie}` } })
    assert.deepEqual(calls, [{ url: 'https://github.com/login/oauth/access_token', body: { code: 'c0de', redirect_uri: `${HERE}/callback`, client_id: 'Iv1.x', client_secret: 'app-secret' } }])
    const html = await back.text()
    assert.match(html, /const only = "https:\/\/web\.test"/)
    assert.ok(html.includes(JSON.stringify('authorization:github:success:' + JSON.stringify({ provider: 'github', token: 'ghu_person', refreshToken: 'ghr_person' }))))
    assert.equal(html.includes('app-secret'), false)
    assert.equal(back.headers.get('cache-control'), 'no-store')
    assert.match(back.headers.get('set-cookie')!, /Max-Age=0/)
  })

  test('a site that is not listed gets nothing, not even with an empty list', async () => {
    for (const site of ['evil.test', 'web.test.evil.test', 'acme.workers.dev', 'x.other.workers.dev', 'web.test%2F.evil.test', 'evil.test%23.acme.workers.dev', '%22%3Cscript%3E.acme.workers.dev', '']) {
      const response = await ask(`/auth?provider=github&site_id=${site}`)
      assert.equal(response.status, 200, site)
      assert.match(await response.text(), /UNSUPPORTED_DOMAIN/)
    }
    env.FORMS_OAUTH_RELAY_HOSTS = ''
    assert.match(await (await ask('/auth?provider=github&site_id=web.test')).text(), /UNSUPPORTED_DOMAIN/)
    env.FORMS_OAUTH_RELAY_HOSTS = 'web.test, *.acme.workers.dev'
    assert.equal((await begin('solea.acme.workers.dev')).response.status, 302)
  })

  test('the return needs the cookie of the same window and a site that is still listed', async () => {
    const { cookie, state } = await begin('web.test')
    const back = async (query: string, given = cookie) => (await ask(`/callback?${query}`, { headers: { cookie: given } })).text()
    assert.match(await back(`code=c&state=${state}`, ''), /CSRF_DETECTED/)
    assert.match(await back(`code=c&state=${crypto.randomUUID()}`), /CSRF_DETECTED/)
    assert.match(await back(`error=access_denied&state=${state}`), /AUTH_CODE_REQUEST_FAILED/)
    assert.match(await back(`code=c&state=${state}`, cookie.replace('web.test', 'evil.test')), /UNSUPPORTED_DOMAIN/)
    env.FORMS_OAUTH_RELAY_HOSTS = 'other.test'
    assert.match(await back(`code=c&state=${state}`), /UNSUPPORTED_DOMAIN/)
    assert.equal(calls.length, 0)
  })

  test('what GitHub answers badly is an error, never a token', async () => {
    const { cookie, state } = await begin('web.test')
    const back = async () => (await ask(`/callback?code=c&state=${state}`, { headers: { cookie } })).text()
    for (const [answer, code] of [
      [() => Response.json({ error: 'bad_verification_code' }), 'AUTH_CODE_REQUEST_FAILED'],
      [() => Response.json({}), 'MALFORMED_RESPONSE'],
      [() => new Response('<html>', { status: 200 }), 'TOKEN_REQUEST_FAILED'],
      [() => new Response('', { status: 503 }), 'TOKEN_REQUEST_FAILED'],
      [() => { throw new Error('down') }, 'TOKEN_REQUEST_FAILED']
    ] as const) {
      reply = answer
      const html = await back()
      assert.match(html, new RegExp(code))
      assert.equal(html.includes('success'), false)
    }
    delete env.GITHUB_APP_CLIENT_SECRET
    assert.match(await (await ask('/auth?provider=github&site_id=web.test')).text(), /MISCONFIGURED_CLIENT/)
    assert.match(await (await ask('/auth?provider=gitlab&site_id=web.test')).text(), /authorization:gitlab:error/)
  })

  test('a token of 8 hours is renewed for a listed site', async () => {
    const renew = (origin: string, body: unknown, method = 'POST') => ask('/auth', { method, headers: { origin, 'content-type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined })
    const good = { grant_type: 'refresh_token', client_id: '', refresh_token: `ghr_${'a'.repeat(40)}` }
    const preflight = await renew('https://web.test', null, 'OPTIONS')
    assert.deepEqual([preflight.status, preflight.headers.get('access-control-allow-origin')], [204, 'https://web.test'])
    const response = await renew('https://web.test', good)
    assert.deepEqual([response.status, response.headers.get('access-control-allow-origin'), (await response.json<any>()).access_token], [200, 'https://web.test', 'ghu_person'])
    assert.deepEqual(calls[0]!.body, { grant_type: 'refresh_token', refresh_token: good.refresh_token, client_id: 'Iv1.x', client_secret: 'app-secret' })
    for (const origin of ['https://evil.test', 'http://web.test', 'null', '']) assert.equal((await renew(origin, good)).status, 403, origin)
    for (const body of [{}, { ...good, grant_type: 'authorization_code' }, { ...good, refresh_token: 'x' }]) assert.equal((await renew('https://web.test', body)).status, 400)
    assert.equal(calls.length, 1)
  })
})

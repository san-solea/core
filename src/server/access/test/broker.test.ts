import assert from 'node:assert/strict'
import { beforeAll as before, beforeEach, describe, test } from 'vitest'
import { PERMISSIONS, createBroker, siteKey } from '../broker.ts'
import { cmsToken, forgetToken } from '../token.ts'
import type { BrokerEnv } from '../broker.ts'
import type { Env, Fetch } from '../../types.ts'

const BROKER = 'https://broker.example.test'
const SECRET = 's'.repeat(40)
const REPO = 'acme/web'

let env: BrokerEnv
let verifyKey: CryptoKey
let calls: { url: string, body: any, auth: string }[]
let clock = 1_900_000_000_000
let installed = true
const now = () => clock

const unb64 = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
const github = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  calls.push({ url: String(input), body: init.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init.headers).get('authorization') ?? '' })
  if (String(input).endsWith('/installation')) return installed ? Response.json({ id: 7 }) : Response.json({}, { status: 404 })
  return Response.json({ token: `ghs_${calls.length}`, expires_at: new Date(clock + 3_600_000).toISOString(), permissions: PERMISSIONS }, { status: 201 })
}) as Fetch
const broker = createBroker({ fetch: github, now })
const ask = async (repo: string, key: string) => {
  const response = await broker.fetch(new Request(`${BROKER}/token?repo=${encodeURIComponent(repo)}`, { method: 'POST', headers: { authorization: `Bearer ${key}` } }), env)
  return { status: response.status, body: await response.json<any>() }
}

before(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  verifyKey = pair.publicKey
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer)
  env = { GITHUB_APP_ID: '42', SITE_KEYS_SECRET: SECRET, GITHUB_APP_KEY: `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).replace(/.{64}/g, '$&\n')}\n-----END PRIVATE KEY-----\n` }
})
beforeEach(() => { calls = []; installed = true; delete env.KEY_VERSIONS; delete env.FORMS_OAUTH_RELAY_HOSTS; clock += 7_200_000 })

describe('broker', () => {
  test('a site gets a token of its repository only, signed by the App', async () => {
    const { status, body } = await ask(REPO, await siteKey(SECRET, REPO))
    assert.equal(status, 200)
    assert.deepEqual(Object.keys(body), ['token', 'expires_at'])
    assert.deepEqual(calls.map(call => call.url), ['https://api.github.com/repos/acme/web/installation', 'https://api.github.com/app/installations/7/access_tokens'])
    assert.deepEqual(calls[1]!.body, { repositories: ['web'], permissions: PERMISSIONS })
    const [head, claims, signature] = calls[0]!.auth.replace('Bearer ', '').split('.') as [string, string, string]
    assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', verifyKey, unb64(signature), new TextEncoder().encode(`${head}.${claims}`)))
    assert.equal(JSON.parse(new TextDecoder().decode(unb64(claims))).iss, '42')
  })

  test('the key of a site is worth nothing for another, and GitHub is not even asked', async () => {
    const key = await siteKey(SECRET, REPO)
    for (const [repo, given] of [['acme/other', key], [REPO, ''], [REPO, 'site_x'], ['acme/../web', key], ['acme/web/../../x', key], ['acme/web?x', key], ['', key]] as const) {
      assert.equal((await ask(repo, given)).status, 403, repo)
    }
    assert.equal(calls.length, 0)
  })

  test('raising the number of a site leaves its old key out', async () => {
    env.KEY_VERSIONS = '{"Acme/Web": 2}'
    assert.equal((await ask(REPO, await siteKey(SECRET, REPO))).status, 403)
    assert.equal((await ask(REPO, await siteKey(SECRET, REPO, 2))).status, 200)
  })

  test('without the App in the repository, or without its secrets, there is no token', async () => {
    installed = false
    assert.deepEqual(await ask(REPO, await siteKey(SECRET, REPO)), { status: 502, body: { error: 'app_not_installed' } })
    const response = await broker.fetch(new Request(`${BROKER}/token`, { method: 'POST' }), { SITE_KEYS_SECRET: 'short' })
    assert.equal(response.status, 503)
  })

  test('it is also the return address of Google, only for the listed sites', async () => {
    const state = btoa(JSON.stringify({ s: 'https://web.acme.workers.dev/api/forms/admin/google/callback' })).replace(/=+$/, '')
    const back = () => broker.fetch(new Request(`${BROKER}/api/forms/google/relay?code=c&state=${state}.x`), env)
    assert.equal((await back()).status, 404)
    env.FORMS_OAUTH_RELAY_HOSTS = '*.acme.workers.dev'
    assert.equal(new URL((await back()).headers.get('location')!).hostname, 'web.acme.workers.dev')
    env.FORMS_OAUTH_RELAY_HOSTS = 'other.test'
    assert.equal((await back()).status, 400)
  })
})

describe('the site asks for its token', () => {
  const through = ((input: RequestInfo | URL, init?: RequestInit) => broker.fetch(new Request(input, init), env)) as Fetch
  const siteEnv = async (repo = REPO) => ({ CMS_TOKEN_URL: `${BROKER}/token`, CMS_TOKEN_KEY: await siteKey(SECRET, repo), CMS_GITHUB_TOKEN: 'fixed' }) as Env

  test('once, until it is about to expire or GitHub refuses it', async () => {
    const site = await siteEnv()
    const first = await cmsToken(site, REPO, through, now)
    assert.match(first, /^ghs_/)
    assert.equal(await cmsToken(site, REPO, through, now), first)
    assert.equal(calls.length, 2)
    clock += 51 * 60_000
    const second = await cmsToken(site, REPO, through, now)
    assert.notEqual(second, first)
    forgetToken(second)
    assert.notEqual(await cmsToken(site, REPO, through, now), second)
  })

  test('with the broker down, what is left of the token is used up', async () => {
    const site = await siteEnv()
    const down = (async () => { throw new Error('down') }) as Fetch
    const token = await cmsToken(site, REPO, through, now)
    clock += 55 * 60_000
    assert.equal(await cmsToken(site, REPO, down, now), token)
    clock += 6 * 60_000
    await assert.rejects(cmsToken(site, REPO, down, now), /cms_token_unavailable/)
  })

  test('if the broker refuses it does not fall back to another token', async () => {
    await assert.rejects(cmsToken(await siteEnv('acme/other'), REPO, through, now), /cms_token_unavailable/)
    await assert.rejects(cmsToken(await siteEnv(), REPO, (async () => { throw new Error('down') }) as Fetch, () => clock + 9e9), /cms_token_unavailable/)
    const { CMS_TOKEN_URL, CMS_GITHUB_TOKEN } = await siteEnv()
    await assert.rejects(cmsToken({ CMS_TOKEN_URL, CMS_GITHUB_TOKEN } as Env, REPO, through, now), /cms_token_missing/)
    await assert.rejects(cmsToken({} as Env, REPO, through, now), /cms_token_missing/)
  })
})

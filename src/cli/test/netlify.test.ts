import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { SECRET_NAME, TEAM_DEPLOYS, askedByDate, assetsDir, deployDecision, findSite, listDeploys, listTeamDeploys, otherRunsActive, parseRedirects, renderNetlifyToml, rollback, rollbackTarget, stageNetlifyAssets, syncSecret, teamUsesCredits, validateNetlify, workerDeploymentMessage } from '../netlify.ts'
import type { NetlifyDeploy, NetlifySite } from '../netlify.ts'
import { mergeSettings } from '../provision.ts'
import { planUpdate } from '../template.ts'
import { mirrorOf } from '../../astro/integration.ts'

// Fakes of the HTTP APIs: plain functions typed as fetch.
const asFetch = (fn: (url: string, init?: any) => Promise<Response>) => fn as unknown as typeof globalThis.fetch
const asSite = (site: object) => site as NetlifySite
const temp = mkdtempSync(join(tmpdir(), 'solea-netlify-'))
after(() => rmSync(temp, { recursive: true, force: true }))
const now = Date.parse('2026-11-20T12:00:00Z')
const deploy = (minutesAgo: number, extra: Record<string, unknown> = {}): Record<string, any> => ({ context: 'production', state: 'ready', title: 'sansolea old', created_at: new Date(now - minutesAgo * 60000).toISOString(), ...extra })

test('netlify.toml proxies /api/* to the Worker with a signed rewrite', () => {
  const toml = renderNetlifyToml({ worker: 'demo', subdomain: 'acme' })
  assert.match(toml, /^from = "\/api\/\*"$/m)
  assert.match(toml, /^to = "https:\/\/demo\.acme\.workers\.dev\/api\/:splat"$/m)
  assert.match(toml, /^status = 200$/m)
  assert.match(toml, /^force = true$/m)
  assert.match(toml, new RegExp(`^signed = "${SECRET_NAME}"$`, 'm'))
  assert.throws(() => renderNetlifyToml({ worker: 'demo', subdomain: '' }), /subdominio workers\.dev/)
})

test('_redirects rules move into netlify.toml after the /api/* proxy', () => {
  const redirects = '# comment\n/index.php / 301\n\nhttps://es.example.com/* /es/:splat 200\n/old /new 302!\n/media/* /m/:splat\n'
  assert.deepEqual(parseRedirects(redirects).map(rule => [rule.from, rule.to, rule.status, rule.force]), [
    ['/index.php', '/', 301, false], ['https://es.example.com/*', '/es/:splat', 200, false], ['/old', '/new', 302, true], ['/media/*', '/m/:splat', 301, false]
  ])
  const toml = renderNetlifyToml({ worker: 'demo', subdomain: 'acme', redirects })
  assert.ok(toml.indexOf('from = "/api/*"') < toml.indexOf('from = "https://es.example.com/*"'))
  assert.match(toml, /from = "\/old"\nto = "\/new"\nstatus = 302\nforce = true/)
  assert.throws(() => parseRedirects('/a /b 301 Country=es\n'), /línea 1/)
})

test('Netlify staging strips absolute header blocks and preserves the Cloudflare output', () => {
  const source = join(temp, 'cloudflare-assets')
  const destination = join(temp, 'netlify-assets')
  mkdirSync(join(source, 'u'), { recursive: true })
  writeFileSync(join(source, 'u', 'guide.pdf'), 'PDF fixture')
  const headersFile = join(source, '_headers')
  const redirectsFile = join(source, '_redirects')
  const redirects = '/old /new 301\n'
  writeFileSync(redirectsFile, redirects)
  const assetHeaders = '# Asset cache\r\n/u/*\r\n  Cache-Control: public, max-age=604800\r\n'
  const adminHeaders = '/admin/*\r\n  X-Robots-Tag: noindex\r\n'
  const headers = assetHeaders +
    'https://solea.acme.workers.dev/*\r\n  X-Robots-Tag: noindex\r\n\r\n  X-Preview: yes\r\n' +
    adminHeaders + 'HTTP://:version.:account.workers.dev/*\r\n\tX-Robots-Tag: noindex\r\n'
  writeFileSync(headersFile, headers)

  stageNetlifyAssets(source, destination)

  assert.equal(readFileSync(join(destination, '_headers'), 'utf8'), assetHeaders + '\r\n' + adminHeaders)
  assert.equal(readFileSync(join(destination, 'u', 'guide.pdf'), 'utf8'), 'PDF fixture')
  assert.equal(existsSync(join(destination, '_redirects')), false)
  assert.equal(readFileSync(headersFile, 'utf8'), headers)
  assert.equal(readFileSync(redirectsFile, 'utf8'), redirects)
})

test('deploy decision: current commit, hourly throttle and rolling team budget', () => {
  assert.equal(deployDecision({ deploys: [], sha: 'abc', now }).deploy, true)
  assert.equal(deployDecision({ deploys: [deploy(5, { title: 'sansolea abc1234' })], sha: 'abc1234', now }).deploy, false)
  const throttled = deployDecision({ deploys: [deploy(20)], sha: 'new', now })
  assert.equal(throttled.deploy, false)
  assert.equal(throttled.throttled, true)
  assert.match(throttled.reason, /en 40 min/)
  // A failed deploy in the last hour also throttles (it may have cost credits).
  assert.equal(deployDecision({ deploys: [deploy(5, { state: 'error' }), deploy(90)], sha: 'new', now }).deploy, false)
  // The budget is shared by every site of the team, over any 31 days.
  const team = Array.from({ length: TEAM_DEPLOYS }, (_, index) => deploy(90 + index * 60 * 24))
  assert.match(deployDecision({ deploys: [deploy(90)], teamDeploys: team, sha: 'new', now }).reason, /cupo del equipo/)
  const old = team.map(item => ({ ...item, created_at: new Date(now - 32 * 24 * 3600 * 1000).toISOString() }))
  assert.equal(deployDecision({ deploys: [deploy(90)], teamDeploys: [...old, deploy(90, { context: 'deploy-preview' })], sha: 'new', now }).deploy, true)
  // Legacy Free plan (no credits): no team budget and no hourly throttle.
  assert.equal(deployDecision({ deploys: [deploy(90)], teamDeploys: team, sha: 'new', credits: false, now }).deploy, true)
  assert.equal(deployDecision({ deploys: [deploy(20)], sha: 'new', credits: false, now }).deploy, true)
  assert.equal(deployDecision({ deploys: [deploy(20, { title: 'sansolea new' })], sha: 'new', credits: false, now }).deploy, false)
})

test('credits: legacy accounts say credit_features false; anything unknown counts as credits', async () => {
  const answer = (data: unknown, status = 200) => asFetch(async () => new Response(JSON.stringify(data), { status }))
  const site = asSite({ account_id: 'acc1' })
  assert.equal(await teamUsesCredits(site, { token: 't', fetch: answer([{ id: 'acc1', capabilities: { credit_features: { included: false } } }]) }), false)
  assert.equal(await teamUsesCredits(site, { token: 't', fetch: answer([{ id: 'acc1', capabilities: { credit_features: { included: true } } }]) }), true)
  assert.equal(await teamUsesCredits(site, { token: 't', fetch: answer([{ id: 'other', capabilities: { credit_features: { included: false } } }]) }), true)
  assert.equal(await teamUsesCredits(site, { token: 't', fetch: answer({ message: 'boom' }, 500) }), true)
})

test('an unreadable old deploy does not break the list (Netlify 500 after unlinking Git)', async () => {
  const items = [deploy(90, { title: 'sansolea abc' }), deploy(600), 'broken', deploy(3000)]
  const fetch = asFetch(async url => {
    const { searchParams } = new URL(url)
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (searchParams.get('per_page') !== '1') return json({ error: 'no implicit conversion of nil into String' }, 500)
    const item = items[Number(searchParams.get('page')) - 1]
    if (item === 'broken') return json({ error: 'no implicit conversion of nil into String' }, 500)
    return json(item ? [item] : [])
  })
  const deploys = await listDeploys('s1', { token: 't', fetch })
  assert.deepEqual(deploys.map(item => item.state), ['ready', 'ready', 'ready', 'unreadable'])
  assert.equal(deployDecision({ deploys, sha: 'abc', now }).deploy, false)
  assert.match(deployDecision({ deploys, sha: 'new', now }).reason, /publicación 5\/15/)
  // Netlify down: nothing readable, the error stays visible.
  const down = asFetch(async () => new Response('{}', { status: 503 }))
  await assert.rejects(listDeploys('s1', { token: 't', fetch: down }), /Netlify GET \/sites\/s1\/deploys: HTTP 503/)
  const missing = asFetch(async () => new Response('{}', { status: 404 }))
  await assert.rejects(listDeploys('s1', { token: 't', fetch: missing }), /HTTP 404/)
})

const jsonFetch = (routes: (pathname: string, params: URLSearchParams) => unknown) => asFetch(async url => {
  const { pathname, searchParams } = new URL(url)
  const body = routes(pathname, searchParams)
  return new Response(JSON.stringify(body ?? { message: 'Not Found' }), { status: body === undefined ? 404 : 200 })
})

test('the catch-up only publishes a commit the Worker runs, and waits for other runs', async () => {
  const deployments = [
    { annotations: { 'workers/triggered_by': 'secret' } },
    { annotations: { 'workers/triggered_by': 'upload', 'workers/message': 'abc123 solea-schedule=1799226000000:2027-01-05T09:00:00.000Z' } }
  ]
  const fetch = jsonFetch(pathname => pathname.endsWith('/deployments') ? { success: true, result: { deployments } } : undefined)
  assert.equal(await workerDeploymentMessage({ token: 't', account: 'a', worker: 'demo', fetch }), deployments[1]!.annotations['workers/message'])
  const now = Date.parse('2027-01-05T09:00:00Z')
  const old = [{ id: 'old', context: 'production', state: 'ready', title: 'sansolea abc123', created_at: new Date(now - 15 * 60_000).toISOString() }]
  const edition = 'abc123 2027-01-05T09:00:00.000Z'
  assert.equal(deployDecision({ deploys: old, sha: edition, serving: 'old', catchUp: true, now }).throttled, true)
  assert.equal(deployDecision({ deploys: old, sha: edition, serving: 'old', catchUp: true, now: now + 60 * 60_000 }).deploy, true)
  assert.equal(deployDecision({ deploys: [{ ...old[0], title: `sansolea ${edition}` }], sha: edition, serving: 'old', catchUp: true, now }).deploy, false)

  const runs: Record<string, Array<{ id: number }>> = { queued: [], in_progress: [{ id: 7 }] }
  const github = jsonFetch((pathname, params) => {
    if (pathname === '/repos/acme/site/actions/runs/7') return { workflow_id: 99 }
    if (pathname === '/repos/acme/site/actions/workflows/99/runs') return { workflow_runs: runs[params.get('status') ?? ''] || [] }
  })
  const options = { token: 'g', repository: 'acme/site', runId: '7', fetch: github }
  assert.equal(await otherRunsActive(options), false)
  runs.queued.push({ id: 8 })
  assert.equal(await otherRunsActive(options), true)
  assert.equal(await otherRunsActive({ ...options, token: '' }), false)
})

test('team deploys cover every site of the same Netlify team', async () => {
  const fetch = jsonFetch(pathname => {
    if (pathname === '/api/v1/sites') return [{ id: 's1', account_id: 'team' }, { id: 's2', account_id: 'team' }, { id: 's3', account_id: 'other' }]
    const site = /\/sites\/(\w+)\/deploys/.exec(pathname)?.[1]
    if (site) return [deploy(10, { site })]
  })
  assert.deepEqual((await listTeamDeploys(asSite({ id: 's1', account_id: 'team' }), { token: 't', fetch })).map(item => (item as Record<string, unknown>).site), ['s1', 's2'])
})

function fakeApi (state: any) {
  const calls: Array<{ method?: string, pathname: string, body: any }> = []
  const fetch = asFetch(async (url, init: any = {}) => {
    const { pathname, searchParams } = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, pathname, body })
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (pathname === '/api/v1/sites' && init.method === 'GET') return json(state.sites.filter((site: NetlifySite) => site.name.includes(searchParams.get('name') ?? '')))
    if (pathname.startsWith('/api/v1/sites/') && init.method === 'PATCH') {
      const site = state.sites.find((item: NetlifySite) => item.id === pathname.split('/').pop())
      Object.assign(site, body)
      return json(site)
    }
    if (pathname === '/api/v1/sites' && init.method === 'POST') {
      const site = { id: 'new-site', account_id: 'nf-acc', name: body.name, built_with_badge_enabled: true }
      state.sites.push(site)
      return json(site, 201)
    }
    if (pathname === `/api/v1/accounts/nf-acc/env/${SECRET_NAME}`) return state.netlifySecret ? json({ key: SECRET_NAME, values: [{ context: 'all', value: state.netlifySecret }] }) : json({ message: 'Not Found' }, 404)
    if (pathname === '/api/v1/accounts/nf-acc/env') {
      state.netlifySecret = body[0].values[0].value
      return json(body, 201)
    }
    if (pathname === '/client/v4/accounts/cf-acc/workers/scripts/demo/secrets' && init.method === 'GET') return json({ success: true, result: state.workerSecret ? [{ name: SECRET_NAME, type: 'secret_text' }] : [] })
    if (pathname === '/client/v4/accounts/cf-acc/workers/scripts/demo/secrets' && init.method === 'PUT') {
      state.workerSecret = body.text
      return json({ success: true, result: { name: body.name } })
    }
    return json({ message: `unexpected ${init.method} ${pathname}` }, 500)
  })
  return { fetch, calls }
}

test('sites are found by exact name and created only when asked', async () => {
  const state = { sites: [{ id: 'other', name: 'demo-old', account_id: 'nf-acc' }] }
  const { fetch } = fakeApi(state)
  assert.equal(await findSite('demo', { token: 't', fetch }), null)
  const site = await findSite('demo', { token: 't', fetch, create: true })
  assert.equal(site?.id, 'new-site')
  assert.equal(site?.built_with_badge_enabled, false)
  assert.equal((await findSite('demo', { token: 't', fetch }))?.id, 'new-site')
})

test('proxy secret is generated once, copied to the Worker and never rotated', async () => {
  const state: any = { sites: [] }
  const { fetch, calls } = fakeApi(state)
  const site = asSite({ id: 'new-site', account_id: 'nf-acc' })
  const options = { site, worker: 'demo', account: 'cf-acc', netlifyToken: 'n', cloudflareToken: 'c', fetch }
  let generated = 0
  const generate = () => `secret-${++generated}`.padEnd(64, 'x')

  assert.deepEqual(await syncSecret({ ...options, generate }), { netlifyCreated: true, workerUpdated: true })
  assert.equal(state.workerSecret, state.netlifySecret)

  calls.length = 0
  assert.deepEqual(await syncSecret({ ...options, generate }), { netlifyCreated: false, workerUpdated: false })
  assert.equal(generated, 1)
  assert.equal(calls.some(call => call.method !== 'GET'), false)

  // A Worker recreated without secrets gets the existing Netlify value back.
  state.workerSecret = ''
  assert.deepEqual(await syncSecret({ ...options, generate }), { netlifyCreated: false, workerUpdated: true })
  assert.equal(state.workerSecret, state.netlifySecret)

  state.netlifySecret = 'short'
  await assert.rejects(syncSecret({ ...options, generate }), /menos de 32/)
})


test('on-demand pages are proxied too, signed, before _redirects', () => {
  const toml = renderNetlifyToml({ worker: 'demo', subdomain: 'acme', redirects: '/* /es/:splat 301\n', proxy: ['/dinamica', '/tienda/*'] })
  const rules = toml.split('[[redirects]]\n').slice(1)
  assert.match(rules[1], /from = "\/dinamica"\nto = "https:\/\/demo\.acme\.workers\.dev\/dinamica"/)
  assert.match(rules[2], /from = "\/tienda\/\*"\nto = "https:\/\/demo\.acme\.workers\.dev\/tienda\/:splat"/)
  assert.match(rules[2], new RegExp(`signed = "${SECRET_NAME}"`))
  assert.match(rules[3], /from = "\/\*"/)
  assert.throws(() => validateNetlify({ site: 'demo', proxy: ['/api/x'] }), /api/)
  assert.throws(() => validateNetlify({ site: 'demo', proxy: ['/a/:b'] }), /ruta exacta/)
  assert.throws(() => validateNetlify({ site: 'Demo_1' }), /no válido/)
})

test('--netlify saves the site in provision.json without the netlify.app suffix', () => {
  assert.deepEqual(mergeSettings({}, { netlify: 'Acme.netlify.app' }).netlify, { site: 'acme' })
  assert.deepEqual(mergeSettings({ netlify: { site: 'old', proxy: ['/x'] } }, { netlify: 'acme' }).netlify, { site: 'acme', proxy: ['/x'] })
  assert.equal(mergeSettings({}, {}).netlify, undefined)
})

test('the workflow is one job without schedules, and publishes from the CMS button', () => {
  const root = join(temp, 'workflow')
  mkdirSync(root, { recursive: true })
  const [plan] = planUpdate(root)
  assert.doesNotMatch(plan.next, /schedule:|@@/)
  assert.match(plan.next, /types: \[sveltia-cms-publish\]/)
  assert.equal(plan.next.match(/runs-on:/g)?.length, 1)
})

test('the build accepts the mirror origin and caps files at 8 MiB', () => {
  const root = join(temp, 'integration')
  mkdirSync(root, { recursive: true })
  assert.equal(mirrorOf(root), null)
  writeFileSync(join(root, 'provision.json'), '{"domain":"example.com"}')
  assert.equal(mirrorOf(root), null)
  writeFileSync(join(root, 'provision.json'), '{"netlify":{"site":"acme"}}')
  assert.deepEqual(mirrorOf(root), { origins: ['https://acme.netlify.app'], fileMax: 8 * 1024 * 1024 })
})

test('assets come from the Cloudflare build output', () => {
  const root = join(temp, 'assets')
  assert.throws(() => assetsDir(root), /compila antes/)
  const dir = join(root, '.cloudflare/output/v1/workers/default/assets')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<!doctype html>')
  assert.equal(assetsDir(root), dir)
})

test('going back: the previous publication, or the site there was before Soleá', async () => {
  const list = [
    deploy(1, { id: 'd4', title: 'sansolea c' }),
    deploy(2, { id: 'x', state: 'error', title: 'sansolea roto' }),
    deploy(3, { id: 'd3', title: 'sansolea b' }),
    deploy(4, { id: 'p', context: 'deploy-preview', title: 'SanSoul previa' }),
    deploy(5, { id: 'd2', title: 'SanSoul abc' }),
    deploy(6, { id: 'd1', title: 'SanSoul vieja' })
  ] as NetlifyDeploy[]
  assert.equal(rollbackTarget(list, 'd4')?.id, 'd3')
  assert.equal(rollbackTarget(list, 'd4', { previous: true })?.id, 'd2')
  assert.equal(rollbackTarget(list, 'd2')?.id, 'd1')
  assert.equal(rollbackTarget(list, 'd1'), null)
  // Already on the old web: repeating it stays there. An unknown publication is never a guess.
  assert.equal(rollbackTarget(list, 'd2', { previous: true })?.id, 'd2')
  assert.throws(() => rollbackTarget(list, 'otra'), /a mano/)

  const root = mkdtempSync(join(temp, 'back-'))
  writeFileSync(join(root, 'provision.json'), '{"netlify":{"site":"acme"}}')
  const calls: string[] = []
  const fetch = asFetch(async (url, init: any = {}) => {
    const { pathname } = new URL(url)
    calls.push(`${init.method} ${pathname}`)
    if (pathname.endsWith('/deploys')) return Response.json(list)
    return Response.json(pathname === '/api/v1/sites' ? [{ id: 's', name: 'acme', account_id: 'a', published_deploy: { id: 'd4' } }] : {})
  })
  const before = process.env.NETLIFY_AUTH_TOKEN
  process.env.NETLIFY_AUTH_TOKEN = 't'
  try {
    await rollback({ root } as never, { previous: true, fetch })
    assert.ok(calls.every(call => call.startsWith('GET ')))
    await rollback({ root } as never, { previous: true, apply: true, fetch })
    assert.equal(calls.at(-1), 'POST /api/v1/sites/s/deploys/d2/restore')
  } finally {
    if (before === undefined) delete process.env.NETLIFY_AUTH_TOKEN
    else process.env.NETLIFY_AUTH_TOKEN = before
  }
})

test('after going back, the scheduled recovery leaves it and publishing on purpose replaces it', () => {
  const deploys = [deploy(1, { id: 'd2', title: 'sansolea abc' }), deploy(5, { id: 'd1', title: 'SanSoul x' })] as NetlifyDeploy[]
  const decide = (serving: string, catchUp = false, sha = 'abc') => deployDecision({ deploys, sha, credits: false, serving, catchUp }).deploy
  assert.equal(decide('d2'), false)
  assert.equal(decide('d1'), true)
  assert.equal(decide('d1', true), false)
  assert.equal(decide('d1', true, 'nuevo'), false)
  assert.equal(decide('d2', true, 'nuevo'), true)
  // More publications than the list brings: the one being served is not in it.
  assert.equal(decide('muy-antigua', true, 'nuevo'), false)
  assert.equal(decide('muy-antigua'), true)
  // One that Netlify could not read may be the one being served.
  const unread = [...deploys, { state: 'unreadable', context: 'production' }] as NetlifyDeploy[]
  assert.equal(deployDecision({ deploys: unread, sha: 'nuevo', credits: false, serving: 'x', catchUp: true }).deploy, true)
})

test('the rules for the final slash stay in Cloudflare: Netlify does it by itself', () => {
  const toml = renderNetlifyToml({ worker: 'demo', subdomain: 'acme', redirects: '/fardo /fardo/ 301\n/vieja /fardo/ 301\n/index.php/ / 301\n' })
  assert.doesNotMatch(toml, /from = "\/fardo"/)
  assert.match(toml, /from = "\/vieja"/)
  assert.match(toml, /from = "\/index\.php\/"/)
})

test('only a publication asked for by date fails when the mirror has to wait', () => {
  const file = join(temp, 'event.json')
  const asked = (event: object, name = 'repository_dispatch') => {
    writeFileSync(file, JSON.stringify(event))
    return askedByDate({ GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: file })
  }
  assert.equal(asked({ client_payload: { scheduled: '2027-01-05T09:00:00.000Z' } }), true)
  // The button «Publicar cambios».
  assert.equal(asked({ client_payload: {} }), false)
  assert.equal(asked({ client_payload: null }), false)
  assert.equal(asked({ client_payload: { scheduled: 'x' } }, 'push'), false)
  assert.equal(askedByDate({ GITHUB_EVENT_NAME: 'repository_dispatch', GITHUB_EVENT_PATH: join(temp, 'none.json') }), false)
})

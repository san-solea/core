import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { clientName, fill, readAnalytics, writeMeasurementId } from '../agency.ts'
import { recipientsReport } from '../mail.ts'
import { hosts, redirectRule, sameRedirect } from '../production.ts'
import { formRecipients, hasBinding, setBinding } from '../project.ts'
import { create } from '../commands.ts'
import { mergeSettings, productionHost, provision } from '../provision.ts'

const temp = mkdtempSync(join(tmpdir(), 'solea-provision-'))
after(() => rmSync(temp, { recursive: true, force: true }))

describe('settings', () => {
  it('merges flags over provision.json without losing saved values', () => {
    const saved = { domain: 'a.es', agency: { project: 'A', mails: ['x@a.es'], analytics: 'client' as const } }
    const merged = mergeSettings(saved, { domain: 'https://www.b.es/', aliases: ['Old.b.es'], members: ['@ana'] })
    assert.equal(merged.domain, 'www.b.es')
    assert.deepEqual(merged.aliases, ['old.b.es'])
    assert.deepEqual(merged.agency, { project: 'A', mails: ['x@a.es'], analytics: 'client', members: ['ana'] })
    assert.equal(saved.domain, 'a.es')
    assert.throws(() => mergeSettings({}, { analytics: 'matomo' }), /agency, client, none/)
    assert.deepEqual(mergeSettings({}, {}), {})
  })

  it('production host: provision.json first, else a site that is not workers.dev', () => {
    assert.equal(productionHost({ domain: 'a.es' }, 'https://site.x.workers.dev/'), 'a.es')
    assert.equal(productionHost({}, 'https://site.x.workers.dev/'), '')
    assert.equal(productionHost({}, 'https://www.a.es/'), 'www.a.es')
  })
})

describe('production', () => {
  it('canonical host and its aliases', () => {
    assert.deepEqual(hosts('a.es'), { zone: 'a.es', canonical: 'a.es', aliases: ['www.a.es'] })
    assert.deepEqual(hosts('www.a.es', ['mobiliario.a.es', 'www.a.es']), { zone: 'a.es', canonical: 'www.a.es', aliases: ['a.es', 'mobiliario.a.es'] })
  })

  it('one 301 rule for every alias, compared by its effect', () => {
    const rule = redirectRule('a.es', ['www.a.es', 'old.a.es'])
    assert.equal(rule.expression, '(http.host in {"www.a.es" "old.a.es"})')
    assert.equal(rule.action_parameters?.from_value?.target_url?.expression, 'concat("https://a.es", http.request.uri.path)')
    assert.equal(sameRedirect({ ...rule, id: 'x', description: 'otra' }, rule), true)
    assert.equal(sameRedirect(redirectRule('a.es', ['www.a.es']), rule), false)
    assert.equal(sameRedirect({ ...rule, enabled: false }, rule), false)
  })
})

describe('project files', () => {
  const root = join(temp, 'site')
  mkdirSync(join(root, 'src'), { recursive: true })
  const config = "export default defineConfig({\n  worker: {\n    name: 'site',\n    env: {\n      ASSETS: bindings.assets(),\n      FORMS_GRANT_KEY: bindings.secret()\n    }\n  }\n})\n"
  writeFileSync(join(root, 'cloudflare.config.ts'), config)

  it('adds a binding first in env and replaces an existing one', () => {
    assert.equal(setBinding(root, 'MAIL_SEND', 'bindings.sendEmail()', 'Avisos.'), true)
    assert.equal(setBinding(root, 'MAIL_CLOUDFLARE', "bindings.text('forms@a.es')"), true)
    assert.equal(setBinding(root, 'MAIL_CLOUDFLARE', "bindings.text('forms@b.es')"), true)
    assert.equal(setBinding(root, 'MAIL_CLOUDFLARE', "bindings.text('forms@b.es')"), false)
    assert.equal(setBinding(root, 'FORMS_GRANT_KEY', 'bindings.secret()'), false)
    const text = readFileSync(join(root, 'cloudflare.config.ts'), 'utf8')
    assert.match(text, /env: \{\n      MAIL_CLOUDFLARE: bindings\.text\('forms@b\.es'\),\n      \/\/ Avisos\.\n      MAIL_SEND: bindings\.sendEmail\(\),\n      ASSETS/)
    assert.match(text, /FORMS_GRANT_KEY: bindings\.secret\(\)\n/)
    assert.equal(hasBinding(root, 'MAIL_SEND'), true)
    assert.equal(hasBinding(root, 'MAIL_SHARED'), false)
  })

  it('reads every form recipient once', () => {
    writeFileSync(join(root, 'src/forms.ts'), "forms: [defineForm({ to: ['A@x.es', \"b@x.es\"] }), defineForm({ to: ['a@x.es'] }), defineForm({ to: [] })]")
    assert.deepEqual(formRecipients(root), ['a@x.es', 'b@x.es'])
  })

  it('reads and writes the GA4 measurement ID in src/site.ts', () => {
    const file = join(root, 'src/site.ts')
    writeFileSync(file, 'export const site = { name: "A" }\n')
    assert.equal(readAnalytics(root).ga4, null)
    writeMeasurementId(root, 'G-AAA111')
    assert.equal(readAnalytics(root).ga4, 'G-AAA111')
    writeFileSync(file, "export const analytics: AnalyticsOptions = {}\nexport const legal = { x: 1 }\n")
    assert.equal(readAnalytics(root).ga4, '')
    writeMeasurementId(root, 'G-BBB222')
    assert.equal(readFileSync(file, 'utf8'), "export const analytics: AnalyticsOptions = { ga4: 'G-BBB222' }\nexport const legal = { x: 1 }\n")
    writeFileSync(file, "export const analytics = { custom: '<x>', ga4: 'G-OLD' }\n")
    writeMeasurementId(root, 'G-CCC333')
    assert.equal(readFileSync(file, 'utf8'), "export const analytics = { custom: '<x>', ga4: 'G-CCC333' }\n")
    writeFileSync(file, "export const analytics = { ga4: 'G-OLD' as const, leadContact: true as const }\n")
    assert.deepEqual(readAnalytics(root), { ga4: 'G-OLD', leadContact: true, consentMode: undefined })
    writeMeasurementId(root, 'G-EEE555')
    assert.equal(readFileSync(file, 'utf8'), "export const analytics = { ga4: 'G-EEE555' as const, leadContact: true as const }\n")
    writeFileSync(file, `export const analytics = {
  // ga4: 'G-NO',
  custom: '<script>const options = { test: true }</script>',
  leadContact: true, // opt-in
  consentMode: 'ads' /* measured */
}\n`)
    assert.deepEqual(readAnalytics(root), { ga4: '', leadContact: true, consentMode: 'ads' })
    writeMeasurementId(root, 'G-DDD444')
    assert.deepEqual(readAnalytics(root), { ga4: 'G-DDD444', leadContact: true, consentMode: 'ads' })
    assert.match(readFileSync(file, 'utf8'), /\/\/ ga4: 'G-NO'/)
  })
})

describe('agency helpers', () => {
  it('names the client like SanSoul', () => {
    assert.equal(clientName('tabicaoficinas/site'), 'tabicaoficinas')
    assert.equal(clientName('acme/blog'), 'acme-blog')
  })

  it('fills the Drive templates without passwords', () => {
    assert.equal(fill('var_name var_domain var_owner var_members [var_pw]', { name: 'A', domain: 'a.es', owner: 'a', mails: ['x@a.es', 'y@a.es'] }), 'A a.es a x@a.es, y@a.es []')
  })

  it('splits recipients by their Cloudflare verification', () => {
    const report = recipientsReport(['a@x.es', 'b@x.es', 'c@x.es'], [{ email: 'A@x.es', verified: '2026-01-01' }, { email: 'b@x.es', verified: null }])
    assert.deepEqual(report, { verified: ['a@x.es'], waiting: ['b@x.es'], missing: ['c@x.es'] })
  })
})

it('stops before writes on dirty trees and never publishes or changes DNS by default', async t => {
  const root = join(temp, 'safe')
  create({ dir: root, email: 'test@example.org', repo: 'org/web', account: 'original', git: false, install: false })
  let dirty = true
  const commands: string[] = []
  const spawn = t.mock.method(childProcess, 'spawnSync', (command: string, args: string[]) => {
    commands.push([command, ...args].join(' '))
    const stdout = args[0] === 'status' && dirty ? '?? private'
      : args[0] === 'secret' ? '[{"name":"CLOUDFLARE_API_TOKEN"}]' : ''
    return { status: 0, stdout, stderr: '' }
  })
  syncBuiltinESMExports()
  const token = process.env.CLOUDFLARE_API_TOKEN
  process.env.CLOUDFLARE_API_TOKEN = 'fake'
  // By hand: in the CI, `cf` runs through `spawn`, to keep its output.
  const ci = process.env.CI
  delete process.env.CI
  t.after(() => {
    spawn.mock.restore()
    syncBuiltinESMExports()
    if (token === undefined) delete process.env.CLOUDFLARE_API_TOKEN
    else process.env.CLOUDFLARE_API_TOKEN = token
    if (ci !== undefined) process.env.CI = ci
  })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`)
    const result = url.includes('/zones?') ? [{ id: 'zone', status: 'pending' }]
      : url.includes('/d1/database?') ? [{ name: 'safe', uuid: 'local' }] : {}
    return Response.json({ success: true, result })
  })
  const options = { apply: true, account: 'new', domain: 'example.org' }
  await assert.rejects(provision(root, options), /sucio/)
  assert.match(readFileSync(join(root, 'cloudflare.config.ts'), 'utf8'), /'original'/)
  assert.equal(calls.length, 0)
  assert.equal(commands.length, 1)
  dirty = false
  await assert.rejects(provision(root, { ...options, only: ['publish'] }), /desconocidos/)
  await provision(root, options)
  assert.ok(calls.some(call => call.includes('/zones?')))
  assert.ok(calls.every(call => /^(GET|HEAD) /.test(call)), calls.join('\n'))
  assert.match(commands.join('\n'), /gh repo view/)
  assert.doesNotMatch(commands.join('\n'), /^git (?!status |remote get-url )/m)
})

it('a domain that Netlify serves stays there: no DNS, no Worker domain', async t => {
  const root = join(temp, 'front')
  create({ dir: root, email: 'test@example.org', repo: 'org/web', account: 'acc', git: false, install: false })
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0, stdout: '', stderr: '' }))
  syncBuiltinESMExports()
  const names = ['CLOUDFLARE_API_TOKEN', 'NETLIFY_AUTH_TOKEN']
  const before = names.map(name => process.env[name])
  for (const name of names) process.env[name] = 'fake'
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    names.forEach((name, index) => { if (before[index] === undefined) delete process.env[name]; else process.env[name] = before[index] })
  })
  let calls: string[] = []
  let owner = 'example.org'
  let answers = true
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`)
    if (url.startsWith('https://api.netlify.com/')) return Response.json([{ id: 's', name: 'example', account_id: 'a', custom_domain: `www.${owner}` }])
    if (url.startsWith('https://api.cloudflare.com/')) return Response.json({ success: true, result: [] })
    if (!answers) throw new TypeError('fetch failed', { cause: { code: 'ETIMEDOUT' } })
    // Netlify behind Cloudflare's proxy: only its own header tells.
    return new Response(null, { headers: { server: 'cloudflare', 'x-nf-request-id': '1' } })
  })
  const options = { apply: true, production: true, domain: 'example.org', only: ['production'], netlify: 'example' }
  const site = () => /site: '([^']+)'/.exec(readFileSync(join(root, 'astro.config.mjs'), 'utf8'))![1]!
  const run = async (extra = {}) => { calls = []; return (await provision(root, { ...options, ...extra })).manual.join('\n') }

  assert.match(await run({ netlify: undefined, apply: false, production: false }), /lo sirve hoy Netlify/)
  owner = 'example.net'
  assert.match(await run(), /lo sirve otro sitio de Netlify, no example/)
  answers = false
  assert.match(await run(), /no se toca nada/)
  assert.match(site(), /workers\.dev/)
  answers = true
  owner = 'example.org'
  await run()
  assert.equal(site(), 'https://example.org/')
  assert.ok(calls.every(call => /^(GET|HEAD) /.test(call)), calls.join('\n'))
})

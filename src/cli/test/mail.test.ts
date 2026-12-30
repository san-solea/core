import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { create } from '../commands.ts'
import { dmarcPlan, mail } from '../mail.ts'
import { readProject } from '../project.ts'
import type { Context } from '../provision.ts'

// Fake zone: Cloudflare adds its p=reject on activation unless a TXT _dmarc exists.
function fakeMailZone (t: TestContext, records: any[], { enabled = false, lost = false, late = false } = {}) {
  const calls: string[] = []
  let id = 0
  const zone: any[] = records.map(r => ({ id: `r${++id}`, content: '', ...r }))
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url)
    const route = pathname.replace('/client/v4', '')
    const method = init.method ?? 'GET'
    const auth = new Headers(init.headers).get('authorization')
    if (method !== 'GET') calls.push(`${method} ${route} ${auth}`)
    const json = (result: unknown) => Response.json({ success: true, result })
    if (route === '/zones') return json([{ id: 'z1' }])
    if (route.endsWith('/tokens') && method === 'POST') return json({ id: 't1', value: 'temporary' })
    if (route === '/zones/z1/email/sending/subdomains') {
      if (method === 'GET') return json(enabled ? [{ name: 'acme.es', enabled: true }] : [])
      if (!late && !zone.some(r => r.name === '_dmarc.acme.es' && r.type === 'TXT')) zone.push({ id: 'added', type: 'TXT', name: '_dmarc.acme.es', content: '"v=DMARC1; p=reject;"' })
      return json({})
    }
    if (route === '/zones/z1/dns_records' && method === 'POST') {
      const body = JSON.parse(String(init.body))
      if (!lost) zone.push({ id: 'new', ...body })
      return json({ id: 'new' })
    }
    if (route.startsWith('/zones/z1/dns_records/')) {
      zone.splice(zone.findIndex(r => r.id === route.split('/').pop()), 1)
      return json({})
    }
    if (route === '/zones/z1/dns_records') {
      const [type, name, page] = ['type', 'name', 'page'].map(key => searchParams.get(key))
      const found = zone.filter(r => (!type || r.type === type) && (!name || r.name === name))
      return json(found.slice((Number(page) - 1) * 100, Number(page) * 100))
    }
    if (route.endsWith('/email/routing/addresses')) return json([])
    if (method === 'DELETE') return json({})
    return Response.json({ success: false, errors: [] }, { status: 404 })
  })
  return { calls, dmarc: () => zone.filter(r => r.name === '_dmarc.acme.es').map(r => `${r.type} ${r.content.replace(/"/g, '')}`) }
}

async function mailStep (t: TestContext, apply: boolean) {
  const values: Record<string, string> = { CLOUDFLARE_API_TOKEN: 'user', SOLEA_TOKEN_WAIT_MS: '0', SOLEA_DMARC_WAIT_MS: '0' }
  const before = Object.keys(values).map(name => [name, process.env[name]] as const)
  Object.assign(process.env, values)
  const root = mkdtempSync(join(tmpdir(), 'solea-mail-'))
  create({ dir: root, email: 'test@example.org', repo: 'org/web', account: 'a1', git: false, install: false })
  const lines: string[] = []
  const log = (item: string) => { lines.push(item) }
  try {
    await mail({ project: readProject(root), domain: 'acme.es', apply, production: true, verifyMails: false, done: log, todo: log, warn: log, need: log } as unknown as Context, 'manager')
  } finally {
    for (const [name, value] of before) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    rmSync(root, { recursive: true, force: true })
  }
  return lines.join('\n')
}

test('dmarc plan: other mail in the zone, null MX, own DKIM and existing records', () => {
  const plan = (...records: Parameters<typeof dmarcPlan>[1]) => { const { action, reasons } = dmarcPlan('acme.es', records); return [action, ...reasons].join(' ') }
  const r = (type: string, name: string, content = 'x') => ({ id: 'x', type, name, content })
  assert.equal(plan(), 'none')
  assert.equal(plan(r('A', 'acme.es')), 'none')
  assert.equal(plan(r('MX', 'acme.es', 'mx.ionos.es')), 'create MX')
  assert.equal(plan(r('MX', 'acme.es', '.'), r('TXT', 'acme.es', '"v=spf1 -all"')), 'none')
  assert.equal(plan(r('TXT', 'acme.es', '"v=spf1 include:x.es ~all"')), 'create SPF')
  assert.equal(plan(r('TXT', 'acme.es', 'google-site-verification=1')), 'none')
  assert.equal(plan(r('CNAME', 's1._domainkey.acme.es')), 'create DKIM')
  assert.equal(plan(r('TXT', 'resend._domainkey.send.acme.es')), 'create DKIM')
  assert.equal(plan(r('TXT', 'cf-bounce._domainkey.acme.es'), r('MX', 'cf-bounce.acme.es')), 'none')
  assert.equal(plan(r('MX', 'acme.es'), r('CNAME', '_dmarc.acme.es')), 'keep')
})

test('mail step: p=none before enabling when the zone has other mail; the plan only announces it', async t => {
  // More than one page of records: the MX is in the second one.
  const records = [...Array.from({ length: 100 }, (_, i) => ({ type: 'A', name: `h${i}.acme.es` })), { type: 'MX', name: 'acme.es', content: 'mx.ionos.es' }]
  const plan = fakeMailZone(t, records)
  assert.match(await mailStep(t, false), /crear TXT _dmarc\.acme\.es = v=DMARC1; p=none; antes de activar el envío \(la zona ya tiene otro correo: MX\)/)
  assert.deepEqual(plan.dmarc(), [])
  assert.deepEqual(plan.calls.filter(call => call.includes('/zones/')), [])
  const zone = fakeMailZone(t, records)
  await mailStep(t, true)
  assert.deepEqual(zone.dmarc(), ['TXT v=DMARC1; p=none;'])
  assert.deepEqual(zone.calls.filter(call => call.includes('/zones/')), [
    'POST /zones/z1/dns_records Bearer user',
    'POST /zones/z1/email/sending/subdomains Bearer temporary'
  ])
})

test('mail step: nothing is enabled when p=none cannot be read back', async t => {
  const zone = fakeMailZone(t, [{ type: 'MX', name: 'acme.es', content: 'mx.ionos.es' }], { lost: true })
  await assert.rejects(mailStep(t, true), /no se activa Email Sending/)
  assert.ok(!zone.calls.some(call => call.includes('/email/sending/')))
  assert.ok(zone.calls.some(call => call.startsWith('DELETE') && call.includes('/tokens/t1')))
})

test('mail step: without other mail, Cloudflare sets its p=reject', async t => {
  const zone = fakeMailZone(t, [{ type: 'A', name: 'acme.es' }])
  await mailStep(t, true)
  assert.deepEqual(zone.dmarc(), ['TXT v=DMARC1; p=reject;'])
  assert.ok(!zone.calls.some(call => call.includes('/dns_records')))
})

test('mail step: an existing _dmarc stays; beside a CNAME only the TXT Cloudflare adds is removed', async t => {
  const mx = { type: 'MX', name: 'acme.es', content: 'mx.ionos.es' }
  const cname = { type: 'CNAME', name: '_dmarc.acme.es', content: 'dmarc.ionos.es' }
  const txt = fakeMailZone(t, [mx, { type: 'TXT', name: '_dmarc.acme.es', content: 'v=DMARC1; p=quarantine;' }])
  await mailStep(t, true)
  assert.deepEqual(txt.dmarc(), ['TXT v=DMARC1; p=quarantine;'])
  assert.ok(!txt.calls.some(call => call.includes('/dns_records')))
  const zone = fakeMailZone(t, [mx, cname])
  await mailStep(t, true)
  assert.deepEqual(zone.dmarc(), ['CNAME dmarc.ionos.es'])
  assert.deepEqual(zone.calls.filter(call => call.includes('/dns_records')), ['DELETE /zones/z1/dns_records/added Bearer user'])
  fakeMailZone(t, [mx, cname], { late: true })
  assert.match(await mailStep(t, true), /aún no ha añadido un TXT/)
  // Already enabled: nobody can tell who added the TXT, so it is only reported.
  const both = fakeMailZone(t, [mx, cname, { type: 'TXT', name: '_dmarc.acme.es', content: 'v=DMARC1; p=reject;' }], { enabled: true })
  assert.match(await mailStep(t, true), /se contradicen/)
  assert.equal(both.dmarc().length, 2)
  assert.ok(!both.calls.some(call => call.includes('/dns_records')))
})

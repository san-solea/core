import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { create } from '../commands.ts'
import { doctor, explainDoctor } from '../doctor.ts'
import type { Check, DoctorOptions } from '../doctor.ts'
import { PACKAGE_VERSION, readProject } from '../project.ts'

const temp = mkdtempSync(join(tmpdir(), 'solea-doctor-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const [OLD, SHA, AHEAD] = ['a', 'b', 'c'].map(letter => letter.repeat(40)) as [string, string, string]
const run = JSON.stringify([{ headSha: SHA, status: 'completed', conclusion: 'success', createdAt: '2026-12-28T10:00:00Z' }])
// GitLab at `tip`; this clone knows the three commits, one after another.
const gitlab = (tip: string): DoctorOptions['git'] => args => {
  if (args.includes('ls-remote')) return tip ? { status: 0, stdout: `${tip}\trefs/heads/main\n` } : { status: 128, stdout: '' }
  if (args[0] === 'merge-base') return { status: args[2]! <= args[3]! ? 0 : 1, stdout: '' }
  return { status: 0, stdout: '' }
}
const network: DoctorOptions = {
  env: {},
  latest: async () => PACKAGE_VERSION,
  fetch: async () => new Response('', { status: 200 }),
  gh: args => ({ status: 0, stdout: args[0] === 'variable' ? '[{"name":"GITLAB_REPO","value":"grupo/web"}]' : run }),
  git: gitlab(SHA)
}
// What the D1 says about the mail: accounts, chosen one, stuck notices and last delivery.
const mail = ({ accounts = [], chosen, stuck = 0, sent }: { accounts?: Array<{ ref: string, at: number }>, chosen?: { account: string, at: number }, stuck?: number, sent?: { ref: string, provider: string, at: number } }): DoctorOptions['query'] => async sql =>
  sql.includes("= 'sent'") ? sent ? [sent] : [] : sql.includes('mail_routes') ? chosen ? [{ kind: 'default', ...chosen }] : [] : sql.includes('mail_accounts') ? accounts : [{ n: sql.includes('admin_people') ? 2 : stuck }]
const state = (checks: Check[], name: string) => checks.filter(check => check.name === name).map(check => check.state)

function site (name: string) {
  const { root } = create({ dir: join(temp, name), email: 'a@example.com', repo: 'org/web', site: 'https://www.example.com', install: false, git: false })
  const edit = (file: string, change: (text: string) => string) => writeFileSync(join(root, file), change(readFileSync(join(root, file), 'utf8')))
  return { root, edit }
}

describe('solea doctor', () => {
  it('checks enabled Google measurement locally and leaves property checks pending', async () => {
    const { root, edit } = site('analitica')
    edit('src/site.ts', text => text.replace('AnalyticsOptions = {}', "AnalyticsOptions = { leadContact: true, consentMode: 'ads' }"))
    assert.deepEqual(state(await doctor(readProject(root), network), 'Analítica'), ['missing'])
    edit('src/site.ts', text => text.replace('{ leadContact:', "{ ga4: 'G-AAA111', leadContact:"))
    const checks = await doctor(readProject(root), network)
    assert.deepEqual(state(checks, 'Analítica'), ['unknown'])
    assert.deepEqual(state(checks, 'Consentimiento de Google'), ['unknown'])
    assert.match(checks.find(check => check.name === 'Analítica')!.text, /G-AAA111.*ningún flujo/)
  })

  it('names what a new site still needs, and does not take for good what it cannot see', async () => {
    const { root } = site('nueva')
    const checks = await doctor(readProject(root), { ...network, fetch: async () => { throw new Error('sin red') }, gh: () => ({ status: 1, stdout: '' }), git: gitlab(''), latest: async () => { throw new Error('sin red') } })
    for (const name of ['Logo del panel', 'Ayuda', 'Avisos de publicación']) assert.deepEqual(state(checks, name), ['missing'], name)
    for (const name of ['Motor', 'Correo', 'Copia en GitLab', 'Portada', 'Panel']) assert.deepEqual(state(checks, name), ['unknown'], name)
    for (const name of ['Workflow', 'Acceso', 'Medios', 'Guía para agentes', 'Dominio']) assert.deepEqual(state(checks, name), ['ok'], name)
    assert.match(explainDoctor(checks), /Faltan 3 cosas · 5 sin comprobar\.$/)
  })

  it('passes a finished site', async () => {
    const { root, edit } = site('lista')
    writeFileSync(join(root, 'public/favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#b45309"/></svg>')
    edit('src/forms.ts', text => text.replace('  forms: [', "  access: true,\n  panel: { contact: 'ayuda@example.com' },\n  publish: { maintenance: ['web@example.com'] },\n  forms: ["))
    const checks = await doctor(readProject(root), { ...network, query: mail({ accounts: [{ ref: 'resend-1', at: 10 }], sent: { ref: 'resend-1', provider: 'resend', at: 20 } }) })
    assert.deepEqual(checks.filter(check => check.state !== 'ok'), [])
    assert.match(explainDoctor(checks), /Lista para entregar\.$/)
  })

  it('does not take for good a sender that is off, settings in the wrong place or a delivery of another time', async () => {
    const { root, edit } = site('dudosa')
    edit('public/admin/config.yml', text => text.replace('  default:\n    config:', '  otra:\n    config:'))
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "MAIL_SHARED: bindings.secret(),\n      ASSETS:"))
    const texts = async (query: DoctorOptions['query']) => (await doctor(readProject(root), { ...network, query })).filter(check => check.name === 'Correo').map(check => `${check.state} ${check.text}`).join('|')
    assert.match(await texts(mail({})), /^unknown .*aún no ha salido/)
    assert.match(await texts(mail({ sent: { ref: 'viejo', provider: 'gmail', at: 20 } })), /^unknown .*salió por viejo/)
    assert.match(await texts(mail({ accounts: [{ ref: 'smtp-1', at: 30 }], sent: { ref: 'smtp-1', provider: 'smtp', at: 20 } })), /^unknown .*han cambiado después/)
    assert.match(await texts(mail({ accounts: [{ ref: 'smtp-1', at: 10 }], sent: { ref: 'borrada', provider: 'smtp', at: 20 } })), /^unknown .*salió por borrada/)
    assert.match(await texts(mail({ accounts: [{ ref: 'a', at: 10 }, { ref: 'b', at: 10 }], chosen: { account: 'b', at: 11 }, sent: { ref: 'a', provider: 'smtp', at: 20 } })), /^unknown .*\(b\)/)
    assert.match(await texts(mail({ sent: { ref: 'shared', provider: 'resend', at: 20 } })), /^ok /)
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "FORMS_PROVIDER: bindings.text(\n        'hold',\n      ),\n      ASSETS:"))
    assert.match(await texts(mail({ sent: { ref: 'shared', provider: 'resend', at: 20 } })), /^missing FORMS_PROVIDER es hold/)
    const wrong = await doctor(readProject(root), network)
    assert.deepEqual(state(wrong, 'Medios'), ['missing'])
    edit('public/admin/config.yml', text => text.replace('  otra:', '  default:').replace(/raster_image:\n(?: {10}.*\n)+/, 'raster_image: { format: jpg, width: 2048, height: 2048 }\n'))
    assert.deepEqual(state(await doctor(readProject(root), network), 'Medios'), ['missing'])
  })

  it('with dates, wants a frequent cron and a way to ask for the publication', async () => {
    const { root, edit } = site('fechas')
    const said = async () => (await doctor(readProject(root), network)).filter(check => check.name === 'Fechas').map(check => `${check.state} ${check.text}`).join('|')
    assert.equal(await said(), '')
    edit('astro.config.mjs', text => text.replace('sansolea({', "sansolea({ schedule: { collections: { blog: { publish: 'date' } } },"))
    assert.match(await said(), /^missing no puede pedir.*\|missing el cron pasa cada 30 minutos/)
    edit('cloudflare.config.ts', text => text.replace('*/30 ', '*/5 ').replace('ASSETS:', 'CMS_GITHUB_TOKEN: bindings.secret(),\n      ASSETS:'))
    assert.match(await said(), /^ok el cron mira cada 5 min/)
    edit('cloudflare.config.ts', text => text.replace('*/5 ', '0 '))
    assert.match(await said(), /^missing sin cron/)
  })

  it('asks GitLab for the published commit', async () => {
    const { root } = site('copia')
    for (const [tip, expected] of [[SHA, 'ok'], [AHEAD, 'ok'], [OLD, 'missing'], ['', 'unknown']] as const) {
      assert.deepEqual(state(await doctor(readProject(root), { ...network, git: gitlab(tip) }), 'Copia en GitLab'), [expected], tip)
    }
    // Copied, but its publication failed: the live one is the one before.
    const gh: DoctorOptions['gh'] = args => args[0] === 'run' ? { status: 0, stdout: JSON.stringify([{ headSha: SHA, status: 'completed', conclusion: 'failure', createdAt: '2026-12-28T11:00:00Z' }, { headSha: AHEAD, status: 'completed', conclusion: 'success', createdAt: '2026-12-28T10:00:00Z' }]) } : network.gh!(args)
    assert.deepEqual(state(await doctor(readProject(root), { ...network, gh }), 'Copia en GitLab'), ['missing'])
  })

  it('says when Google is not offered to sign in: return address of before, or no key of the site', async () => {
    const { root, edit } = site('google')
    edit('src/forms.ts', text => text.replace(/(\n\s*repo:[^\n]+\n)/, '$1  access: true,\n'))
    const google = async () => state(await doctor(readProject(root), network), 'Acceso').filter(value => value === 'missing').length
    const before = await google()
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "CMS_TOKEN_KEY: bindings.secret(),\n      CMS_TOKEN_URL: bindings.text('https://acceso.example.com/token'),\n      ACCESS_GOOGLE_REDIRECT: bindings.text('https://acceso.example.com/api/forms/google/relay'),\n      ASSETS:"))
    assert.equal(await google(), before + 1)
    edit('cloudflare.config.ts', text => text.replace('/api/forms/google/relay', '/api/access/google/relay'))
    assert.equal(await google(), before)
    edit('cloudflare.config.ts', text => text.replace('CMS_TOKEN_KEY: bindings.secret(),', ''))
    assert.equal(await google(), before + 1)
  })

  it('sees an old engine, the old way in, the shared Gmail, stuck mail and a failed publication', async () => {
    const { root, edit } = site('vieja')
    edit('public/admin/config.yml', text => text.replace('https://acceso.seacomoseo.com', 'https://sveltia-cms-auth.sansoul.workers.dev').replace(/media_libraries:[\s\S]+?(?=# Solo si)/, ''))
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "FORMS_GMAIL_DEFAULT: bindings.text('sansoulsend'),\n      ASSETS:"))
    const checks = await doctor(readProject(root), {
      ...network,
      latest: async () => '99.0.0',
      query: mail({ stuck: 3, sent: { ref: 'sansoulsend', provider: 'gmail', at: 20 } }),
      fetch: async url => new Response('', { status: String(url).endsWith('/admin/') ? 404 : 200 }),
      gh: args => ({ status: 0, stdout: args[0] === 'variable' ? '[]' : run.replace('success', 'failure') })
    })
    for (const name of ['Motor', 'Medios', 'Copia en GitLab', 'Última publicación', 'Panel']) assert.deepEqual(state(checks, name), ['missing'], name)
    assert.deepEqual(state(checks, 'Acceso'), ['missing'])
    assert.deepEqual(state(checks, 'Correo'), ['missing', 'missing'])
  })
})

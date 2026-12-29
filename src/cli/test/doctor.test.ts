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
// The three questions about the mail: accounts, last delivery and last change of the accounts.
const mail = ({ own = 0, stuck = 0, sent = null, touched = 0 }: { own?: number, stuck?: number, sent?: { provider: string, at: number } | null, touched?: number }): DoctorOptions['query'] => async sql =>
  sql.includes("= 'sent'") ? sent ? [sent] : [] : sql.includes('mail_routes') ? [{ at: touched }] : [{ n: sql.includes('admin_people') ? 2 : sql.includes('forms_jobs') ? stuck : own }]
const state = (checks: Check[], name: string) => checks.filter(check => check.name === name).map(check => check.state)

function site (name: string) {
  const { root } = create({ dir: join(temp, name), email: 'a@example.com', repo: 'org/web', site: 'https://www.example.com', install: false, git: false })
  const edit = (file: string, change: (text: string) => string) => writeFileSync(join(root, file), change(readFileSync(join(root, file), 'utf8')))
  return { root, edit }
}

describe('solea doctor', () => {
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
    const checks = await doctor(readProject(root), { ...network, query: mail({ own: 1, sent: { provider: 'resend', at: 20 }, touched: 10 }) })
    assert.deepEqual(checks.filter(check => check.state !== 'ok'), [])
    assert.match(explainDoctor(checks), /Lista para entregar\.$/)
  })

  it('does not take for good a sender that is off, settings in the wrong place or a delivery of another time', async () => {
    const { root, edit } = site('dudosa')
    edit('public/admin/config.yml', text => text.replace('  default:\n    config:', '  otra:\n    config:'))
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "MAIL_SHARED: bindings.secret(),\n      ASSETS:"))
    const texts = async (query: DoctorOptions['query']) => (await doctor(readProject(root), { ...network, query })).filter(check => check.name === 'Correo').map(check => `${check.state} ${check.text}`).join('|')
    assert.match(await texts(mail({})), /^unknown .*aún no ha salido/)
    assert.match(await texts(mail({ sent: { provider: 'gmail', at: 20 } })), /^unknown .*salió por gmail/)
    assert.match(await texts(mail({ own: 1, sent: { provider: 'smtp', at: 20 }, touched: 30 })), /^unknown .*han cambiado después/)
    assert.match(await texts(mail({ sent: { provider: 'resend', at: 20 } })), /^ok /)
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "FORMS_PROVIDER: bindings.text(\n        'hold',\n      ),\n      ASSETS:"))
    assert.match(await texts(mail({ sent: { provider: 'resend', at: 20 } })), /^missing FORMS_PROVIDER es hold/)
    const wrong = await doctor(readProject(root), network)
    assert.deepEqual(state(wrong, 'Medios'), ['missing'])
    edit('public/admin/config.yml', text => text.replace('  otra:', '  default:').replace(/raster_image:\n(?: {10}.*\n)+/, 'raster_image: {}\n'))
    assert.deepEqual(state(await doctor(readProject(root), network), 'Medios'), ['missing'])
  })

  it('asks GitLab for the published commit', async () => {
    const { root } = site('copia')
    for (const [tip, expected] of [[SHA, 'ok'], [AHEAD, 'ok'], [OLD, 'missing'], ['', 'unknown']] as const) {
      assert.deepEqual(state(await doctor(readProject(root), { ...network, git: gitlab(tip) }), 'Copia en GitLab'), [expected], tip)
    }
  })

  it('sees an old engine, the old way in, the shared Gmail, stuck mail and a failed publication', async () => {
    const { root, edit } = site('vieja')
    edit('public/admin/config.yml', text => text.replace('https://acceso.seacomoseo.com', 'https://sveltia-cms-auth.sansoul.workers.dev').replace(/media_libraries:[\s\S]+?(?=# Solo si)/, ''))
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "FORMS_GMAIL_DEFAULT: bindings.text('sansoulsend'),\n      ASSETS:"))
    const checks = await doctor(readProject(root), {
      ...network,
      latest: async () => '99.0.0',
      query: mail({ stuck: 3, sent: { provider: 'gmail', at: 20 } }),
      fetch: async url => new Response('', { status: String(url).endsWith('/admin/') ? 404 : 200 }),
      gh: args => ({ status: 0, stdout: args[0] === 'variable' ? '[]' : run.replace('success', 'failure') })
    })
    for (const name of ['Motor', 'Medios', 'Copia en GitLab', 'Última publicación', 'Panel']) assert.deepEqual(state(checks, name), ['missing'], name)
    assert.deepEqual(state(checks, 'Acceso'), ['missing'])
    assert.deepEqual(state(checks, 'Correo'), ['missing', 'missing'])
  })
})

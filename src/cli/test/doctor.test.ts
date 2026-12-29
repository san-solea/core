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

const run = JSON.stringify([{ databaseId: 7, status: 'completed', conclusion: 'success', createdAt: '2026-12-28T10:00:00Z' }])
const jobs = (reported: string) => JSON.stringify({ jobs: [{ steps: [{ name: 'Run dir=$(mktemp -d)', conclusion: 'success' }, { name: 'Run pnpm exec solea report "$STAGE" || pnpm', conclusion: reported }] }] })
const network: DoctorOptions = {
  env: {},
  latest: async () => PACKAGE_VERSION,
  fetch: async () => new Response('', { status: 200 }),
  gh: args => ({ status: 0, stdout: args[0] === 'variable' ? '[{"name":"GITLAB_REPO","value":"grupo/web"}]' : args[1] === 'view' ? jobs('skipped') : run })
}
const state = (checks: Check[], name: string) => checks.filter(check => check.name === name).map(check => check.state)

function site (name: string) {
  const { root } = create({ dir: join(temp, name), email: 'a@example.com', repo: 'org/web', site: 'https://www.example.com', install: false, git: false })
  const edit = (file: string, change: (text: string) => string) => writeFileSync(join(root, file), change(readFileSync(join(root, file), 'utf8')))
  return { root, edit }
}

describe('solea doctor', () => {
  it('names what a new site still needs, and does not take for good what it cannot see', async () => {
    const { root } = site('nueva')
    const checks = await doctor(readProject(root), { ...network, fetch: async () => { throw new Error('sin red') }, gh: () => ({ status: 1, stdout: '' }), latest: async () => { throw new Error('sin red') } })
    for (const name of ['Logo del panel', 'Ayuda', 'Avisos de publicación']) assert.deepEqual(state(checks, name), ['missing'], name)
    for (const name of ['Motor', 'Correo', 'Copia en GitLab', 'Portada', 'Panel']) assert.deepEqual(state(checks, name), ['unknown'], name)
    for (const name of ['Workflow', 'Acceso', 'Medios', 'Guía para agentes', 'Dominio']) assert.deepEqual(state(checks, name), ['ok'], name)
    assert.match(explainDoctor(checks), /Faltan 3 cosas · 5 sin comprobar\.$/)
  })

  it('passes a finished site', async () => {
    const { root, edit } = site('lista')
    writeFileSync(join(root, 'public/favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#b45309"/></svg>')
    edit('src/forms.ts', text => text.replace('  forms: [', "  access: true,\n  panel: { contact: 'ayuda@example.com' },\n  publish: { maintenance: ['web@example.com'] },\n  forms: ["))
    const counts: Record<string, number> = { admin_people: 2, mail_accounts: 1, forms_jobs: 0 }
    const checks = await doctor(readProject(root), { ...network, query: async sql => [{ n: sql.includes("= 'sent'") ? 5 : counts[/FROM (\w+)/.exec(sql)![1]!]! }] })
    assert.deepEqual(checks.filter(check => check.state !== 'ok'), [])
    assert.match(explainDoctor(checks), /Lista para entregar\.$/)
  })

  it('does not take for good a copy that failed, a sender that is off or limits in a comment', async () => {
    const { root, edit } = site('dudosa')
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "FORMS_PROVIDER: bindings.text('hold'),\n      ASSETS:"))
    edit('public/admin/config.yml', text => text.replace(/^media_libraries:[\s\S]+?(?=^\S)/m, block => block.replace(/^/gm, '# ')))
    const gh = (reported: string): DoctorOptions['gh'] => args => ({ status: 0, stdout: args[1] === 'view' ? jobs(reported) : network.gh!(args).stdout })
    const failed = await doctor(readProject(root), { ...network, gh: gh('success'), query: async () => [{ n: 0 }] })
    for (const name of ['Copia en GitLab', 'Medios']) assert.deepEqual(state(failed, name), ['missing'], name)
    assert.ok(failed.some(check => check.name === 'Correo' && check.state === 'missing' && check.text.includes('hold')))
    const unread = await doctor(readProject(root), { ...network, gh: args => args[1] === 'view' ? { status: 1, stdout: '' } : network.gh!(args) })
    assert.deepEqual(state(unread, 'Copia en GitLab'), ['unknown'])
  })

  it('sees an old engine, the old way in, the shared Gmail, stuck mail and a failed publication', async () => {
    const { root, edit } = site('vieja')
    edit('public/admin/config.yml', text => text.replace('https://acceso.seacomoseo.com', 'https://sveltia-cms-auth.sansoul.workers.dev').replace(/media_libraries:[\s\S]+?(?=# Solo si)/, ''))
    edit('cloudflare.config.ts', text => text.replace('ASSETS:', "FORMS_GMAIL_DEFAULT: bindings.text('sansoulsend'),\n      ASSETS:"))
    const checks = await doctor(readProject(root), {
      ...network,
      latest: async () => '99.0.0',
      query: async sql => [{ n: sql.includes('forms_jobs') ? 3 : 0 }],
      fetch: async url => new Response('', { status: String(url).endsWith('/admin/') ? 404 : 200 }),
      gh: args => ({ status: 0, stdout: args[0] === 'variable' ? '[]' : run.replace('success', 'failure') })
    })
    for (const name of ['Motor', 'Medios', 'Copia en GitLab', 'Última publicación', 'Panel']) assert.deepEqual(state(checks, name), ['missing'], name)
    assert.deepEqual(state(checks, 'Acceso'), ['missing'])
    assert.deepEqual(state(checks, 'Correo'), ['missing', 'missing'])
  })
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { Script } from 'node:vm'
import type { TestContext } from 'node:test'
import { accessOf } from '../../astro/cms-paths.ts'
import sansolea from '../../astro/integration.ts'
import { panelOf, plateFor } from '../../astro/panel.ts'

const BACKEND = 'backend:\n  name: github\n  repo: acme/web\n  base_url: https://auth.example/\n'
const BLOG = `${BACKEND}  skip_ci: true\nmedia_folder: public/uploads\ncollections:\n  - { name: blog, folder: src/content/blog, fields: [] }\n`
const png = (size: number) => { const bytes = Buffer.alloc(32); bytes.writeUInt32BE(size, 16); bytes.writeUInt32BE(size, 20); return bytes }

function project (t: TestContext, files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'solea-panel-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}
const entrypoint = (root: string) => {
  const routes = new Map<string, string>()
  sansolea().hooks['astro:config:setup']({ config: { root: { href: `${pathToFileURL(root).href}/` } }, updateConfig: () => {}, injectRoute: route => routes.set(route.pattern, route.entrypoint) })
  return routes.get('/admin')
}

test('the panel shows the favicon of the site, small and large', async t => {
  const { panel, notices } = await panelOf(project(t, { 'public/admin/config.yml': BLOG, 'public/favicon.svg': '<svg/>', 'public/favicon.ico': 'x' }))
  assert.deepEqual(panel, { editing: true, manual: true, workflow: false, github: 'https://auth.example/auth?scope=repo%2Cuser', icon: '/favicon.svg', login: '/favicon.svg', plate: '', configured: false, title: '' })
  assert.deepEqual(notices, [])
})

test('a small favicon does not go in the sign-in page, and a logo of its own does', async t => {
  const small = await panelOf(project(t, { 'public/favicon.png': png(32) }))
  assert.deepEqual([small.panel.icon, small.panel.login], ['/favicon.png', ''])
  assert.match(small.notices.join(), /pequeño.*public\/admin\/logo\.svg/)
  const { panel, notices } = await panelOf(project(t, { 'public/favicon.png': png(32), 'public/admin/logo.webp': 'x' }))
  assert.deepEqual([panel.icon, panel.login, notices.length], ['/favicon.png', '/admin/logo.webp', 0])
  assert.equal((await panelOf(project(t, { 'public/favicon.png': png(180) }))).panel.login, '/favicon.png')
})

test('without any logo it says how to add it and shows none', async t => {
  const { panel, notices } = await panelOf(project(t, { 'public/admin/config.yml': BLOG }))
  assert.deepEqual([panel.icon, panel.login], ['', ''])
  assert.match(notices.join(), /no tiene logo.*public\/favicon\.svg/)
})

test('the logo and the title of config.yml are respected, and a missing file is said', async t => {
  const local = await panelOf(project(t, { 'public/admin/config.yml': `${BLOG}app_title: Mi panel\nlogo: { src: /marca.svg }\n`, 'public/marca.svg': '<svg/>', 'public/favicon.svg': '<svg/>' }))
  assert.deepEqual([local.panel.icon, local.panel.login, local.panel.configured, local.panel.title], ['/marca.svg', '/marca.svg', true, 'Mi panel'])
  const missing = await panelOf(project(t, { 'public/admin/config.yml': `${BLOG}logo: { src: /marca.svg }\n`, 'public/favicon.svg': '<svg/>' }))
  assert.equal(missing.panel.icon, '/favicon.svg')
  assert.match(missing.notices.join(), /no existe: public\/marca\.svg/)
  // Nothing from outside public/ gets into a page.
  const outside = await panelOf(project(t, { 'public/admin/config.yml': `${BLOG}logo: { src: /../dna/marca.svg }\n`, 'dna/marca.svg': '<svg/>' }))
  assert.equal(outside.panel.icon, '')
  assert.match(outside.notices.join(), /no existe/)
  // Another server's image would not load in the panels.
  assert.equal((await panelOf(project(t, { 'public/admin/config.yml': `${BLOG}logo: { src: https://cdn.example/x.svg }\n`, 'public/favicon.svg': '<svg/>' }))).panel.icon, '/favicon.svg')
})

test('a logo that would be lost on a light or a dark page gets a plate', () => {
  const pixels = (...colours: Array<[number, number, number, number, number]>) => Uint8Array.from(colours.flatMap(([times, ...colour]) => Array.from({ length: times }, () => colour).flat()))
  assert.equal(plateFor(pixels([100, 0, 0, 0, 255])), '#ffffff')
  assert.equal(plateFor(pixels([100, 255, 255, 255, 255])), '#171a1c')
  assert.equal(plateFor(pixels([100, 20, 102, 184, 255])), '')
  // A dark square with a white letter, and what is transparent does not count.
  assert.equal(plateFor(pixels([70, 0, 0, 0, 255], [30, 255, 255, 255, 255])), '')
  assert.equal(plateFor(pixels([100, 255, 255, 255, 0], [10, 0, 0, 0, 255])), '#ffffff')
  assert.equal(plateFor(new Uint8Array()), '')
})

test('without collections /admin/ is the menu of the panels and nothing can be written', t => {
  for (const files of [{}, { 'public/admin/config.yml': BACKEND }, { 'public/admin/config.yml': `${BACKEND}media_folder: public/uploads\ncollections: []\n` }] as Array<Record<string, string>>) {
    const root = project(t, files)
    assert.equal(entrypoint(root), 'sansolea/astro/admin/panels.astro')
    assert.deepEqual(accessOf(root), { branch: 'main', paths: [], extensions: [] })
  }
  const blog = project(t, { 'public/admin/config.yml': BLOG })
  assert.equal(entrypoint(blog), 'sansolea/astro/admin/index.astro')
  assert.ok(accessOf(blog)!.paths.includes('src/content/blog/'))
  // A mistake in the list is for the CMS to explain, not for the build to break.
  assert.equal(entrypoint(project(t, { 'public/admin/config.yml': `${BACKEND}collections: [blog]\n` })), 'sansolea/astro/admin/index.astro')
  // One that cannot be read is not one without content.
  const broken = project(t, { 'public/admin/config.yml': 'collections: [' })
  assert.equal(entrypoint(broken), 'sansolea/astro/admin/index.astro')
  assert.equal(accessOf(broken), null)
})

test('the name of the site comes from src/site.ts, the short one first', async t => {
  const nameOf = async (files: Record<string, string>) => {
    const root = project(t, files)
    let load: ((id: string) => unknown) | undefined
    sansolea().hooks['astro:config:setup']({ config: { root: { href: `${pathToFileURL(root).href}/` } }, updateConfig: config => { load = config.vite.plugins[2]?.load }, injectRoute: () => {} })
    const file = join(root, 'panels.mjs')
    writeFileSync(file, String(await load?.('\0virtual:sansolea/panels')))
    return (await import(pathToFileURL(file).href)).name
  }
  assert.equal(await nameOf({ 'src/site.ts': "export const site = { name: 'Acme: long slogan', nombre: ' Acme ' }\n" }), 'Acme')
  assert.equal(await nameOf({ 'src/site.ts': "export const site = { name: 'Acme', nombre: '' }\n" }), 'Acme')
  assert.equal(await nameOf({ 'src/site.ts': 'export const other = 1\n' }), '')
  assert.equal(await nameOf({}), '')
})

// A repeated name leaves the whole panel blank, and nothing else here runs these files.
test('the scripts of the panels parse', () => {
  for (const name of ['forms-panel.js', 'mail-panel.js']) new Script(readFileSync(join(import.meta.dirname, '../../astro/admin', name), 'utf8'))
})

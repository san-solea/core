import assert from 'node:assert/strict'
import { test } from 'vitest'
import sansolea from '../integration.ts'

test('the virtual module builds the manifest from the Node-free entry', () => {
  let load: ((id: string) => unknown) | undefined
  sansolea().hooks['astro:config:setup']({
    config: { root: { href: 'file:///project/' } },
    updateConfig: config => { load = config.vite.plugins[0]?.load as typeof load },
    injectRoute: () => {}
  })
  const code = String(load?.('\0virtual:sansolea/forms'))
  assert.match(code, /from 'sansolea\/astro\/define'/)
  assert.match(code, /import site from "\/project\/src\/forms\.ts"/)
})

test('the CMS module has no rules in a project without src/cms.ts nor config.yml', () => {
  let load: ((id: string) => unknown) | undefined
  sansolea().hooks['astro:config:setup']({
    config: { root: { href: 'file:///project/' } },
    updateConfig: config => { load = config.vite.plugins[1]?.load as typeof load },
    injectRoute: () => {}
  })
  assert.equal(load?.('\0virtual:sansolea/cms'), 'const project = {}\nexport const rules = Array.isArray(project.default) ? project.default : []\nexport const pairs = []\nexport const schedule = null\n')
})

test('injects the admin panels and an on-demand route that keeps the Worker', () => {
  const routes: { pattern: string, entrypoint: string, prerender: boolean }[] = []
  sansolea().hooks['astro:config:setup']({
    config: { root: { href: 'file:///project/' } },
    updateConfig: () => {},
    injectRoute: route => routes.push(route)
  })
  assert.deepEqual(routes.map(route => route.pattern), ['/api/forms/[...path]', '/admin', '/admin/login', '/admin/forms', '/admin/mail', '/admin/help'])
  const [api, ...admin] = routes
  // Without one on-demand route, a fully prerendered site builds no Worker.
  assert.deepEqual(api, { pattern: '/api/forms/[...path]', entrypoint: 'sansolea/astro/endpoint', prerender: false })
  assert.ok(admin.every(route => route.prerender && route.entrypoint.startsWith('sansolea/astro/admin/')))
})

test('the panel of orders and its place in the menu exist only with a shop', async () => {
  const setup = async (options: Parameters<typeof sansolea>[0]) => {
    const routes: string[] = []
    let menu: unknown
    sansolea(options).hooks['astro:config:setup']({
      config: { root: { href: 'file:///project/' }, site: 'https://tienda.example' },
      updateConfig: config => { menu = (config.vite.plugins[2]!.load as (id: string) => unknown)('\0virtual:sansolea/panels') },
      injectRoute: route => routes.push(route.pattern)
    })
    return { menu: String(await menu).split('\n')[0], panel: routes.includes('/admin/orders') }
  }
  assert.deepEqual(await setup({}), { menu: 'export const shop = false', panel: false })
  assert.deepEqual(await setup({ shop: 'src/shop.ts' }), { menu: 'export const shop = true', panel: true })
})

test('the fallback route tells the Worker entry is missing', async () => {
  const { ALL, prerender } = await import('../endpoint.ts')
  assert.equal(prerender, false)
  const response = ALL()
  assert.equal(response.status, 501)
  assert.deepEqual(await response.json(), { result: 'error', error: 'site_worker_missing' })
})

test('a site without `shop` registers nothing of it; with it, needs its address', async () => {
  const plugins = (options: Parameters<typeof sansolea>[0], site?: string) => {
    let names: string[] = []
    sansolea(options).hooks['astro:config:setup']({
      config: { root: { href: 'file:///project/' }, ...(site ? { site } : {}) },
      updateConfig: config => { names = config.vite.plugins.map(plugin => plugin.name) },
      injectRoute: () => {}
    })
    return names
  }
  assert.deepEqual(plugins({}), ['sansolea:forms', 'sansolea:cms', 'sansolea:panels'])
  assert.deepEqual(plugins({ shop: 'src/shop.ts' }, 'https://tienda.example'), ['sansolea:forms', 'sansolea:cms', 'sansolea:panels', 'sansolea:shop'])
  assert.throws(() => plugins({ shop: 'src/shop.ts' }), /define `site/)
})

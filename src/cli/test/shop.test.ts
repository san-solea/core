import childProcess from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { TestContext } from 'node:test'
import { loadShop, storefrontOf } from '../../shop/build.ts'
import { create, deploy, migrate } from '../commands.ts'
import { LOCAL_D1, LOCAL_SHOP_D1, parseProject, readProject } from '../project.ts'
import { provision } from '../provision.ts'

const temp = mkdtempSync(join(tmpdir(), 'solea-shop-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const env = (...bases: string[]) => `accountId: 'abc',\n  worker: {\n    name: 'web',\n    env: {\n${bases.join(',\n')},\n      STRIPE_SECRET_KEY: bindings.secret()\n    }`
const base = (name: string, id: string) => `      ${name}: bindings.d1({ id: '${id}' })`
const parse = (cloudflare: string, astro = "site: 'https://web.x.workers.dev/',") => parseProject({ cloudflare, astro, forms: "repo: 'org/web'," })

describe('two bases', () => {
  it('are told apart by name, in any order', () => {
    for (const bases of [[base('FORMS_DB', 'forms'), base('COMMERCE_DB', 'shop')], [base('COMMERCE_DB', 'shop'), base('FORMS_DB', 'forms')]]) {
      const project = parse(env(...bases))
      assert.deepEqual([project.d1Binding, project.d1, project.shopD1], ['FORMS_DB', 'forms', 'shop'])
    }
    // Sites whose base has another name, or the same one twice, keep working.
    assert.equal(parse(env(base('DB', 'one'))).d1, 'one')
    assert.equal(parse(env(base('DB', 'one'), base('FORMS_DB', 'one'))).d1, 'one')
    assert.equal('shopD1' in parse(env(base('FORMS_DB', 'forms'))), false)
    assert.equal(parse(env(`// ${base('COMMERCE_DB', 'old')}\n${base('FORMS_DB', 'forms')}\n${base('COMMERCE_DB', 'shop')}`)).shopD1, 'shop', 'a commented line is not a base')
    assert.equal(parse(env(base('FORMS_DB', 'forms'), "      COMMERCE_DB: bindings.d1({\n        // id: 'old',\n        id: 'shop'\n        // id: 'older'\n      })")).shopD1, 'shop')
    assert.deepEqual([parse(env(base('COMMERCE_DB', 'shop'))).d1, parse(env(base('COMMERCE_DB', 'shop'))).shopD1], ['', 'shop'])
  })

  it('finds the shop of astro.config, also in several lines, and not a commented one', () => {
    assert.equal(parse(env(base('FORMS_DB', 'f')), "integrations: [sansolea({ shop: 'src/shop.ts' })]").shop, 'src/shop.ts')
    assert.equal(parse(env(base('FORMS_DB', 'f')), "sansolea({\n  csp: true,\n  shop: \"src/shop.ts\"\n})").shop, 'src/shop.ts')
    assert.equal(parse(env(base('FORMS_DB', 'f')), "sansolea({\n  // shop: 'src/shop.ts'\n})").shop, undefined)
  })
})

function site (name: string, { shop = true, shopId = LOCAL_SHOP_D1 } = {}): string {
  const root = join(temp, name)
  create({ dir: root, email: 'test@example.org', repo: 'org/web', account: 'acc', git: false, install: false })
  if (shop) {
    const config = join(root, 'cloudflare.config.ts')
    // First in the file: the ID of one base must not land in the other.
    writeFileSync(config, readFileSync(config, 'utf8').replace('      // D1 del sitio', `      COMMERCE_DB: bindings.d1({ id: '${shopId}' }),\n      COMMERCE_RATE_LIMIT_SALT: bindings.secret(),\n      // D1 del sitio`))
    const astro = join(root, 'astro.config.mjs')
    writeFileSync(astro, readFileSync(astro, 'utf8').replace('sansolea(', "sansolea({ shop: 'src/shop.ts' }, "))
  }
  return root
}

function commands (t: TestContext): string[] {
  const list: string[] = []
  t.mock.method(childProcess, 'spawnSync', (command: string, args: string[]) => {
    list.push([command, ...args].join(' '))
    return { status: 0, stdout: '', stderr: '' }
  })
  syncBuiltinESMExports()
  const saved = { CI: process.env.CI, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN }
  delete process.env.CI
  process.env.CLOUDFLARE_API_TOKEN = 'fake'
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value
  })
  return list
}

describe('migrate', () => {
  it('each base gets its own migrations, and a site without a shop only its own', async t => {
    const list = commands(t)
    await migrate(readProject(site('con')), { local: true })
    assert.deepEqual(list.map(line => line.replace(/--dir \S*\//, '--dir ')), [
      `cf d1 migrations apply ${LOCAL_D1} --dir migrations --table sansolea_migrations --local`,
      `cf d1 migrations apply ${LOCAL_SHOP_D1} --dir migrations-shop --table sansolea_shop_migrations --local`
    ])
    list.length = 0
    await migrate(readProject(site('sin', { shop: false })), { local: true })
    assert.equal(list.length, 1)
    assert.doesNotMatch(list[0], /shop/)
  })

  it('stops before touching anything: same base, no base, or not created yet', async t => {
    const list = commands(t)
    await assert.rejects(migrate(readProject(site('misma', { shopId: LOCAL_D1 })), { local: true }), /tienen el mismo ID/)
    const missing = site('falta')
    const config = join(missing, 'cloudflare.config.ts')
    writeFileSync(config, readFileSync(config, 'utf8').replace(/ +COMMERCE_DB:.*\n/, ''))
    await assert.rejects(migrate(readProject(missing), { local: true }), /tiene tienda \(src\/shop\.ts\) y falta COMMERCE_DB/)
    await assert.rejects(deploy(readProject(missing), { skipCheck: true }), /falta COMMERCE_DB/)
    const half = site('media')
    writeFileSync(join(half, 'cloudflare.config.ts'), readFileSync(join(half, 'cloudflare.config.ts'), 'utf8').replace(LOCAL_D1, 'real'))
    await assert.rejects(migrate(readProject(half)), /aún no existe en Cloudflare/)
    assert.deepEqual(list.filter(line => !line.startsWith('git ')), [])
  })
})

it('provision creates both bases and writes each ID in its place', async t => {
  const list = commands(t)
  const root = site('alta')
  const created: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      const { name } = JSON.parse(String(init.body))
      created.push(name)
      return Response.json({ success: true, result: { uuid: `id-${name}`, name } })
    }
    // Cloudflare's search is by part of the name.
    return Response.json({ success: true, result: [{ uuid: 'ajena', name: 'alta-tienda-vieja' }] })
  })
  await provision(root, { only: ['d1', 'migrations'] })
  assert.deepEqual(created, [])
  await provision(root, { only: ['d1', 'migrations'], apply: true })
  assert.deepEqual(created, ['alta', 'alta-tienda'])
  const project = readProject(root)
  assert.deepEqual([project.d1, project.shopD1], ['id-alta', 'id-alta-tienda'])
  assert.deepEqual(list.filter(line => line.startsWith('cf ')).map(line => line.split(' ')[4]), ['id-alta', 'id-alta-tienda'])
})

describe('the shop of a project', () => {
  const root = join(temp, 'proyecto')
  const dir = join(root, 'src/content/products')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(root, 'node_modules'), { recursive: true })
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }')
  // As installed: `sansolea/shop` is found in node_modules.
  const pkg = join(root, 'node_modules/sansolea')
  mkdirSync(pkg)
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'sansolea', type: 'module', exports: { './shop': './index.js' } }))
  writeFileSync(join(pkg, 'index.js'), 'export const defineShop = shop => shop\n')
  const shop = (version: string) => `import { defineShop } from 'sansolea/shop'\ntype Unused = string\nconst IVA = { mode: 'inclusive', ratePercent: 21 } as const\nexport default defineShop({ currency: 'eur', version: '${version}', legalVersion: 'v1', destinations: { ES: { tax: IVA, shipping: { amount: 6, tax: IVA } } } })\n`
  writeFileSync(join(root, 'src/shop.ts'), shop('uno'))
  writeFileSync(join(dir, 'taza.md'), '---\nid: 11111111-1111-4111-8111-111111111111\nsku: TAZA-01\nname: Taza\nprice: 12.50\nstock: 3\nweightGrams: 400\nimage: ./taza.webp\n---\n\nTexto.\n')
  writeFileSync(join(dir, '_borrador.md'), 'sin campos')
  const options = { origin: 'https://web.example', defaultLocale: 'es' }

  it('is read from src/shop.ts and the product files; pages never see units or weights', async () => {
    const { catalog, files } = await loadShop(root, 'src/shop.ts', options)
    assert.equal(catalog.products[0].priceMinor, 1250)
    assert.equal(catalog.stockMode, 'finite')
    assert.equal(catalog.origin, options.origin)
    assert.deepEqual(files.map(file => file.slice(root.length + 1)), ['src/shop.ts', 'src/content/products', 'src/content/products/taza.md'])
    assert.deepEqual(storefrontOf(catalog).products, [{ id: '11111111-1111-4111-8111-111111111111', sku: 'TAZA-01', names: { es: 'Taza' }, priceMinor: 1250, quote: false }])
    // The same content gives the same release; another one, another.
    assert.equal((await loadShop(root, 'src/shop.ts', options)).catalog.release, catalog.release)
    writeFileSync(join(root, 'src/shop.ts'), shop('dos-dos'))
    const changed = (await loadShop(root, 'src/shop.ts', options)).catalog
    assert.equal(changed.checkout.totalsPolicy.version, 'dos-dos')
    assert.notEqual(changed.release, catalog.release)
  })

  it('says which file and which field is wrong', async () => {
    writeFileSync(join(dir, 'plato.md'), '---\nid: 11111111-1111-4111-8111-111111111111\nsku: PLATO-01\nname: Plato\nprice: 9\n---\n')
    await assert.rejects(loadShop(root, 'src/shop.ts', options), /src\/content\/products\/taza\.md: id: repetido, ya lo usa src\/content\/products\/plato\.md/)
    writeFileSync(join(dir, 'plato.md'), '---\nid: [\n---\n')
    await assert.rejects(loadShop(root, 'src/shop.ts', options), /plato\.md: YAML no válido/)
    rmSync(join(dir, 'plato.md'))
    await assert.rejects(loadShop(root, 'src/otra.ts', options), /src\/otra\.ts: no existe/)
  })
})

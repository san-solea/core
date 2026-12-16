import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { create, fetchWhenReady, pickUrls, slug, update } from '../commands.ts'
import { LOCAL_D1, PACKAGE_VERSION, parseProject, readProject, setValue } from '../project.ts'
import { extractBlock, planUpdate, render, replaceBlock, templateFiles } from '../template.ts'

const temp = mkdtempSync(join(tmpdir(), 'solea-test-'))
after(() => rmSync(temp, { recursive: true, force: true }))

describe('template', () => {
  it('replaces placeholders and rejects unknown ones', () => {
    assert.equal(render('a @@name@@ b', { name: 'x' }), 'a x b')
    assert.equal(render("slug: '{{slug}}'", {}), "slug: '{{slug}}'")
    assert.throws(() => render('@@nope@@', {}), /nope/)
  })

  it('ships the managed files and no dotted .gitignore', () => {
    const files = templateFiles()
    for (const file of ['AGENTS.md', '.github/workflows/deploy.yml', 'gitignore', 'cloudflare.config.ts', 'src/worker.ts']) assert.ok(files.includes(file), file)
    assert.ok(!files.includes('.gitignore'))
  })

  it('replaces or appends the managed block', () => {
    const block = '<!-- sansolea:inicio x -->\nnuevo\n<!-- sansolea:fin -->'
    const text = '# Mío\n\n<!-- sansolea:inicio y -->\nviejo\n<!-- sansolea:fin -->\n\nMás mío\n'
    assert.equal(replaceBlock(text, block), '# Mío\n\n<!-- sansolea:inicio x -->\nnuevo\n<!-- sansolea:fin -->\n\nMás mío\n')
    assert.equal(replaceBlock('# Mío\n', block), `# Mío\n\n${block}\n`)
    assert.equal(replaceBlock('', block), `${block}\n`)
    assert.equal(extractBlock(text)?.includes('viejo'), true)
    // `$` in the block must not be read as a replacement pattern.
    assert.equal(replaceBlock(text, '<!-- sansolea:inicio -->$&<!-- sansolea:fin -->').includes('$&'), true)
  })
})

describe('project', () => {
  const sources = {
    cloudflare: "accountId: 'abc',\n  worker: {\n    name: 'web',\n    env: {\n      FORMS_DB: bindings.d1({ id: '123' }),\n      FORMS_GRANT_KEY: bindings.secret(),\n      OTHER: bindings.secret()\n    }",
    astro: "site: 'https://web.x.workers.dev/',",
    forms: "site: 'web.x.workers.dev',\n  repo: 'org/web',"
  }

  it('reads identity and resources from the project sources', () => {
    assert.deepEqual(parseProject(sources, '/p'), {
      root: '/p',
      account: 'abc',
      name: 'web',
      d1Binding: 'FORMS_DB',
      d1: '123',
      secrets: ['FORMS_GRANT_KEY', 'OTHER'],
      site: 'https://web.x.workers.dev/',
      repo: 'org/web'
    })
  })

  it('makes names valid for Workers and D1', () => {
    assert.equal(slug('Tabica Oficinas'), 'tabica-oficinas')
    assert.equal(slug('Señora_Ñu!'), 'senora-nu')
  })

  it('picks the home page and one page per section from the sitemap', () => {
    const sitemap = ['/', '/blog/', '/blog/a/', '/blog/b/', '/contacto/', '/servicios/x/'].map(p => `<url><loc>https://s.dev${p}</loc></url>`).join('')
    assert.deepEqual(pickUrls(sitemap), ['https://s.dev/', 'https://s.dev/blog/', 'https://s.dev/blog/a/', 'https://s.dev/contacto/', 'https://s.dev/servicios/x/'])
    assert.equal(pickUrls(sitemap, 2).length, 2)
  })
})

describe('create and update', () => {
  const dir = join(temp, 'Mi Web')

  it('creates a project with every placeholder filled', () => {
    const project = create({ dir, email: 'hola@ejemplo.com', title: 'Mi Web', repo: 'org/mi-web', account: 'acc', install: false, git: false, today: '2026-12-16' })
    assert.equal(project.name, 'mi-web')
    assert.equal(project.d1, LOCAL_D1)
    assert.equal(project.account, 'acc')
    assert.equal(project.repo, 'org/mi-web')
    assert.equal(project.site, 'https://mi-web.workers.dev/')
    assert.deepEqual(project.secrets, ['FORMS_GRANT_KEY'])
    for (const file of templateFiles()) {
      const target = file === 'gitignore' ? '.gitignore' : file
      assert.ok(!readFileSync(join(dir, target), 'utf8').includes('@@'), target)
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.equal(pkg.dependencies.sansolea, `^${PACKAGE_VERSION}`)
    assert.match(readFileSync(join(dir, '.dev.vars'), 'utf8'), /^FORMS_GRANT_KEY=[A-Za-z0-9+/]{43}=\n$/)
    assert.equal(statSync(join(dir, '.dev.vars')).mode & 0o777, 0o600)
    assert.match(readFileSync(join(dir, 'src/content/blog/bienvenida.md'), 'utf8'), /date: 2026-12-16/)
  })

  it('refuses a non-empty folder and a missing recipient', () => {
    assert.throws(() => create({ dir, email: 'a@b.c', install: false, git: false }), /no está vacía/)
    assert.throws(() => create({ dir: join(temp, 'otra'), install: false, git: false }), /--email/)
  })

  it('updates only the managed files and keeps the project part of AGENTS.md', () => {
    assert.deepEqual(planUpdate(dir), [])
    const agents = join(dir, 'AGENTS.md')
    writeFileSync(agents, readFileSync(agents, 'utf8').replace('Añade aquí', 'Nota propia. Añade aquí').replace('## Sistema (sansolea)', '## Sistema viejo'))
    writeFileSync(join(dir, '.github/workflows/deploy.yml'), 'viejo')
    assert.deepEqual(update(dir, { check: true }).sort(), ['.github/workflows/deploy.yml', 'AGENTS.md'])
    update(dir)
    const text = readFileSync(agents, 'utf8')
    assert.ok(text.includes('Nota propia.') && text.includes('## Sistema (sansolea)') && !text.includes('Sistema viejo'))
    assert.deepEqual(update(dir, { check: true }), [])
  })

  it('writes provisioned values back into the sources', () => {
    assert.ok(setValue(dir, 'cloudflare.config.ts', /bindings\.d1\(\{[^}]*\bid:\s*'([^']*)'/, 'real-id'))
    assert.ok(setValue(dir, 'astro.config.mjs', /\bsite:\s*'([^']+)'/, 'https://mi-web.org.workers.dev/'))
    const project = readProject(dir)
    assert.equal(project.d1, 'real-id')
    assert.equal(project.site, 'https://mi-web.org.workers.dev/')
    assert.ok(existsSync(join(dir, '.gitignore')))
  })
})

describe('fetchWhenReady', () => {
  it('retries network errors and returns the first response', async () => {
    const original = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      if (++calls < 3) throw new TypeError('fetch failed')
      return new Response('ok', { status: 404 })
    }) as typeof fetch
    try {
      const response = await fetchWhenReady(new URL('https://x.example/'), { attempts: 5, delay: 1 })
      assert.equal(calls, 3)
      assert.equal(response.status, 404)
      globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
      await assert.rejects(fetchWhenReady(new URL('https://x.example/'), { attempts: 2, delay: 1 }), /no responde/)
    } finally {
      globalThis.fetch = original
    }
  })
})

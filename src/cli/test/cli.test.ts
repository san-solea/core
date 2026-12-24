import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { audit } from '../../astro/seo/audit.ts'
import { parsePage } from '../../astro/seo/html.ts'
import { create, fetchWhenReady, pickUrls, slug, update } from '../commands.ts'
import { CMS_MARK, isCmsEdit } from '../publish/report.ts'
import { LOCAL_D1, PACKAGE_ROOT, PACKAGE_VERSION, parseProject, readProject, setValue } from '../project.ts'
import { planUpdate, render, templateFiles } from '../template.ts'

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
})

describe('edits saved in the CMS', () => {
  it('relaxes the SEO audit only for the last commit, only in the CI', () => {
    const root = mkdtempSync(join(temp, 'cms-'))
    const git = (...args: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root }).status, 0)
    git('init', '--quiet')
    assert.equal(isCmsEdit(root, { CI: 'true' }), false)
    git('commit', '--quiet', '--allow-empty', '-m', `Update blog “hola” ${CMS_MARK}`)
    assert.equal(isCmsEdit(root, { CI: 'true' }), true)
    assert.equal(isCmsEdit(root, {}), false)
    // An entry saved with its image: Sveltia adds the number of files.
    git('commit', '--quiet', '--allow-empty', '-m', `Update blog “hola” ${CMS_MARK} +1`)
    assert.equal(isCmsEdit(root, { CI: 'true' }), true)
    git('commit', '--quiet', '--allow-empty', '-m', 'Cambia la plantilla', '-m', `Tras un guardado ${CMS_MARK}`)
    assert.equal(isCmsEdit(root, { CI: 'true' }), false)
  })

  it('the template marks every commit and only accepts texts the audit accepts', () => {
    const config = readFileSync(join(PACKAGE_ROOT, 'template/public/admin/config.yml'), 'utf8')
    for (const type of ['create', 'update', 'delete', 'uploadMedia', 'updateMedia', 'deleteMedia', 'saveTemplate', 'deleteTemplate', 'resave']) assert.match(config, new RegExp(`^ {4}${type}: '.* \\[cms\\]'$`, 'm'))
    const limit = (field: string, key: string) => Number(new RegExp(`name: ${field},.*\\b${key}: (\\d+)`).exec(config)?.[1])
    for (const length of [limit('description', 'minlength'), limit('description', 'maxlength')]) {
      const page = parsePage('/', `<html lang="es"><head><title>${'T'.repeat(limit('title', 'maxlength'))}</title><meta name="description" content="${'d'.repeat(length)}"></head><body><h1>h</h1></body></html>`)
      const { errors, warnings } = audit([page], { origin: 'https://example.com', assetExists: () => false })
      assert.deepEqual([...errors, ...warnings].filter(message => /title>|description de/.test(message)), [])
    }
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

  it('leaves legacy blocks, local instructions and absent files alone', () => {
    assert.deepEqual(planUpdate(dir), [])
    const agents = join(dir, 'AGENTS.md')
    const legacy = '# Propio\n<!-- sansolea:inicio -->\nLocal\n<!-- sansolea:fin -->\nFinal'
    writeFileSync(agents, legacy)
    writeFileSync(join(dir, '.github/workflows/deploy.yml'), 'viejo')
    assert.deepEqual(update(dir, { check: true }), ['.github/workflows/deploy.yml'])
    update(dir)
    assert.equal(readFileSync(agents, 'utf8'), legacy)
    writeFileSync(agents, '# Solo proyecto')
    assert.deepEqual(update(dir), [])
    assert.equal(readFileSync(agents, 'utf8'), '# Solo proyecto')
    rmSync(agents)
    assert.deepEqual(update(dir), [])
    assert.ok(!existsSync(agents))
  })

  it('writes provisioned values back into the sources', () => {
    assert.ok(setValue(dir, 'cloudflare.config.ts', /bindings\.d1\(\{[^}]*\bid:\s*'([^']*)'/, 'real-id'))
    assert.ok(setValue(dir, 'astro.config.mjs', /\bsite:\s*'([^']+)'/, 'https://mi-web.org.workers.dev/'))
    const project = readProject(dir)
    assert.equal(project.d1, 'real-id')
    assert.equal(project.site, 'https://mi-web.org.workers.dev/')
    assert.ok(existsSync(join(dir, '.gitignore')))
    // An empty value is replaced in place, and `$` in the new value is literal.
    const config = join(dir, 'cloudflare.config.ts')
    writeFileSync(config, readFileSync(config, 'utf8').replace(/\baccountId:\s*'[^']*'/, "accountId: ''"))
    assert.ok(setValue(dir, 'cloudflare.config.ts', /\baccountId:\s*'([^']*)'/, 'abc$&123'))
    assert.match(readFileSync(config, 'utf8'), /^ {2}accountId: 'abc\$&123',$/m)
    assert.equal(readProject(dir).account, 'abc$&123')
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

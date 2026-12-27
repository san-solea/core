import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { cmsAccess } from '../../astro/cms-paths.ts'
import { access } from '../access.ts'
import { MIGRATIONS_DIR, PACKAGE_ROOT } from '../project.ts'
import type { Project } from '../project.ts'

const project = { root: '.', account: 'a'.repeat(32), d1: '123' } as Project

test('access: add, change of role, list and remove with its sessions', async t => {
  const db = new DatabaseSync(':memory:')
  const query = async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql)
    if (/^SELECT/.test(sql)) return { results: statement.all(...params as string[]) as any[] }
    return { results: [], meta: { changes: Number(statement.run(...params as string[]).changes) } }
  }
  const lines: string[] = []
  t.mock.method(console, 'log', (line: string) => { lines.push(line) })
  await assert.rejects(access(project, 'list', [], { query }), /faltan migraciones/)
  db.exec(readFileSync(join(MIGRATIONS_DIR, '0014_access.sql'), 'utf8'))
  await access(project, 'add', [' Ana@Ejemplo.com '], { query, name: 'Ana' })
  await access(project, 'add', ['ana@ejemplo.com'], { query, role: 'forms' })
  assert.deepEqual({ ...db.prepare('SELECT email, name, role FROM admin_people').get() }, { email: 'ana@ejemplo.com', name: 'Ana', role: 'forms' })
  db.prepare('INSERT INTO admin_sessions VALUES (?, ?, ?)').run('h', 'ana@ejemplo.com', Date.now() + 1000)
  await access(project, 'list', [], { query })
  assert.equal(lines.at(-1), 'ana@ejemplo.com (Ana): solo formularios, 1 sesión abierta.')
  await assert.rejects(access(project, 'add', ['ana@ejemplo.com'], { query, role: 'admin' }), /--role/)
  await assert.rejects(access(project, 'add', ['ana'], { query }), /no es válido/)
  await access(project, 'remove', ['ana@ejemplo.com'], { query })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_sessions').get()!.n, 0)
  await access(project, 'remove', ['ana@ejemplo.com'], { query })
  assert.match(lines.at(-1)!, /no estaba/)
})

test('cmsAccess: folders, files and media of config.yml, and nothing wider', async () => {
  const { parse } = await import('yaml')
  const template = cmsAccess(parse(readFileSync(join(PACKAGE_ROOT, 'template/public/admin/config.yml'), 'utf8').replaceAll('@@', '')))
  assert.equal(template.branch, 'main')
  for (const path of ['public/uploads/', 'src/content/blog/', '.sveltia/media/']) assert.ok(template.paths.includes(path), path)
  assert.deepEqual(cmsAccess({
    backend: { name: 'github', branch: 'web' },
    media_folder: '/public/uploads',
    i18n: { structure: 'multiple_root_folders', locales: ['es', 'en'] },
    collections: [
      { name: 'a', folder: 'content/a', extension: 'yml', media_folder: '/public/a/{{slug}}', fields: [{ name: 'x', media_folder: '/public/x' }] },
      { name: 'b', files: [{ file: 'src/data/{{locale}}.json' }] }
    ],
    singletons: [{ file: 'src/data/site.yml', media_folder: 'img' }]
  }), {
    branch: 'web',
    paths: ['.sveltia/media/', '.sveltia/templates/', 'content/a/', 'en/content/a/', 'es/content/a/', 'public/a/', 'public/uploads/', 'public/x/', 'src/data/en.json', 'src/data/es.json', 'src/data/img/', 'src/data/site.yml'],
    extensions: ['yml']
  })
  assert.throws(() => cmsAccess({ backend: { name: 'github' }, media_folder: '/' }), /too_wide/)
  assert.throws(() => cmsAccess({ backend: { name: 'github' }, collections: [{ folder: '../x' }] }), /too_wide/)
  assert.throws(() => cmsAccess({ backend: { name: 'github' }, collections: [{ folder: 'src/x', extension: 'mdx' }] }), /runs_code/)
  assert.throws(() => cmsAccess({ backend: { name: 'gitlab' } }))
})

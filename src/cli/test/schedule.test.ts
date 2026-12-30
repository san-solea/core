import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { editionAnnotation, editionFromMessage, editionOf, openSchedule, planOf, readEdition, scheduled, writeEdition, writeRetired } from '../../astro/schedule.ts'
import type { ScheduleOptions } from '../../astro/schedule.ts'
import { explainFailure } from '../publish/explain.ts'
import { readContent } from '../publish/content.ts'

const root = mkdtempSync(join(tmpdir(), 'solea-schedule-'))
after(() => rmSync(root, { recursive: true, force: true }))
mkdirSync(join(root, 'src/content/blog'), { recursive: true })
mkdirSync(join(root, 'public/admin'), { recursive: true })
mkdirSync(join(root, 'dist'))
writeFileSync(join(root, 'public/admin/config.yml'), 'collections: [{ name: blog, label: Blog, label_singular: Entrada, folder: src/content/blog, fields: [{ name: title }, { name: fecha, label: Fecha, widget: datetime }, { name: retirar, widget: datetime }] }]')

const NOW = Date.parse('2027-01-05T09:00Z')
const OPTIONS: ScheduleOptions = { collections: { blog: { publish: 'fecha', retire: 'retirar', page: '/blog/{id}/', redirect: '/blog/', redirectField: 'destino' } } }
const quiet = { info () {}, warn () {} }
const file = (id: string) => `src/content/blog/${id}.md`

async function build (posts: Record<string, string>, { options = OPTIONS, watcher, now = NOW }: { options?: ScheduleOptions, watcher?: unknown, now?: number } = {}) {
  rmSync(join(root, 'src/content/blog'), { recursive: true })
  mkdirSync(join(root, 'src/content/blog'))
  for (const [id, data] of Object.entries(posts)) writeFileSync(join(root, file(id)), /^(---|\+\+\+)/.test(data.trimStart()) ? data : `---\ntitle: ${id}\n${data}\n---\nHola`)
  openSchedule(options, now)
  const store = new Map(Object.keys(posts).map(id => [id, { id, filePath: file(id) }]))
  const loader = scheduled({ name: 'glob', load: async () => {} })
  await loader.load({ collection: 'blog', store, logger: quiet, config: { root: pathToFileURL(`${root}/`) }, watcher })
  return [...store.keys()].join()
}

const POSTS = {
  ya: 'fecha: 2027-01-05 10:00',
  luego: 'fecha: 2027-01-05 10:01\nretirar: 2027-02-01',
  acaba: 'fecha: 2026-01-01\nretirar: 2027-01-10 08:30',
  fuera: 'fecha: 2026-01-01\nretirar: 2027-01-05',
  otra: 'fecha: 2026-01-01\nretirar: 2027-01-05\ndestino: https://otra.test/x',
  siempre: 'fecha:'
}

describe('what is seen at the moment of the build', () => {
  it('the future and the retired are not in the collection; in development everything is', async () => {
    assert.equal(await build(POSTS), 'ya,acaba,siempre')
    assert.equal(await build(POSTS, { watcher: {} }), Object.keys(POSTS).join())
    assert.equal(await build(POSTS, { now: NOW + 60_000 }), 'ya,luego,acaba,siempre')
  })

  it('the Worker carries the instants to come and the entries, as the CMS names them', async () => {
    await build(POSTS)
    const plan = planOf(root)!
    assert.equal(plan.built, NOW)
    assert.deepEqual(plan.changes.map(at => new Date(at).toISOString()), ['2027-01-05T09:01:00.000Z', '2027-01-10T07:30:00.000Z', '2027-01-31T23:00:00.000Z'])
    assert.deepEqual(plan.items.map(({ id, kind, publish, retire }) => [id, kind, Boolean(publish), Boolean(retire)]), [['luego', 'Entrada', true, true], ['acaba', 'Entrada', false, true], ['fuera', 'Entrada', false, true], ['otra', 'Entrada', false, true]])
  })

  it('the retired leads where it is told, before the rules of the project; without it, 404', async () => {
    const redirects = join(root, 'dist/_redirects')
    writeFileSync(redirects, '/viejo/* /nuevo/:splat 301\n')
    await build(POSTS)
    assert.deepEqual(writeRetired(join(root, 'dist'), 'https://web.test', quiet), ['/blog/fuera/', '/blog/otra/'])
    assert.match(readFileSync(redirects, 'utf8'), /^# .*\n\/blog\/fuera\/ \/blog\/ 302\n\/blog\/otra\/ https:\/\/otra\.test\/x 302\n\n\/viejo\/\* \/nuevo\/:splat 301\n$/)
    await build(POSTS, { options: { collections: { blog: { publish: 'fecha', retire: 'retirar' } } } })
    assert.deepEqual(writeRetired(join(root, 'dist'), 'https://web.test', quiet), [])
  })

  it('a redirect that comes back to the same place is left out', async () => {
    writeFileSync(join(root, 'dist/_redirects'), '/promo/ /blog/antigua/ 301\n/seccion/* /blog/:splat 301\n')
    const gone = 'fecha: 2026-01-01\nretirar: 2027-01-01\ndestino: '
    await build({ sola: `${gone}https://www.web.test/blog/sola`, ida: `${gone}/blog/vuelta/`, vuelta: `${gone}/blog/ida`, antigua: `${gone}/promo/`, regla: `${gone}/seccion/regla/`, bien: `${gone}/blog/ya/`, rota: `${gone}https://[` })
    assert.deepEqual(writeRetired(join(root, 'dist'), 'https://web.test', quiet), ['/blog/bien/', '/blog/rota/'])
    assert.match(readFileSync(join(root, 'dist/_redirects'), 'utf8'), /\/blog\/rota\/ \/blog\/ 302/)
  })

  it('Markdown boundaries follow Astro, with blank lines, comments and mixed fences', async () => {
    assert.equal(await build({
      antes: '\n\n---\nfecha: 2027-06-01\n---\nAún no',
      fuera: '\n--- # inicio\nretirar: 2027-01-05\n--- # cierre\nAntigua',
      cierre: '---\nfecha: 2027-06-01\n+++\nAún no',
      fusion: '---\nbase: &base\n  fecha: 2027-06-01\n<<: *base\n---\nAún no'
    }), '')
  })

  it('every language in one file: its dates count too, and they have to agree', async () => {
    const both = (es: string, en: string) => `es:\n  title: Hola\n  fecha: ${es}\nen:\n  title: Hi\n  fecha: ${en}`
    assert.equal(await build({ dos: both('2027-06-01', '2027-06-01'), una: 'es:\n  retirar: 2027-01-01\nen:\n  title: Hi', ya: 'fecha: 2026-01-01' }), 'ya')
    await assert.rejects(build({ dos: both('2027-06-01', '2027-06-02') }), /no es igual en todos los idiomas/)
  })

  it('the same commit is another edition once a date passes', async () => {
    await build(POSTS)
    writeEdition(root)
    assert.equal(editionOf(root), '2027-01-05T09:00:00.000Z')
    assert.deepEqual(editionFromMessage(`commit ${editionAnnotation(readEdition(root)!)}`), { built: NOW, edition: '2027-01-05T09:00:00.000Z' })
    await build({ siempre: 'fecha:' })
    writeEdition(root)
    assert.equal(editionOf(root), '')
    assert.deepEqual(editionFromMessage(editionAnnotation(readEdition(root)!)), { built: NOW, edition: '' })
  })

  it('a mistake stops the build instead of publishing before time', async () => {
    await assert.rejects(build({ mal: 'fecha: 5 de enero' }), /mal\.md: no se entiende la fecha de «fecha»/)
    await assert.rejects(build({ toml: '+++\nfecha = 2030-01-01\n+++\n' }), /no se pueden leer sus fechas/)
    openSchedule(OPTIONS)
    assert.throws(() => writeRetired(join(root, 'dist'), 'https://web.test', quiet), /falta `scheduled\(\)`/)
    assert.throws(() => openSchedule({ collections: { blog: {} } }), /no dice qué fecha cuenta/)
    assert.throws(() => openSchedule({ collections: { blog: { retire: 'x', redirect: '/blog/' } } }), /`page`/)
    assert.throws(() => openSchedule({ collections: { blog: { retire: 'x', page: '//[/{id}', redirect: '/blog/' } } }), /`page`/)
    assert.throws(() => openSchedule({ timeZone: 'Marte', collections: {} }), /zona horaria/)
    openSchedule(undefined)
    await assert.rejects(scheduled({ name: 'glob', load: async () => {} }).load({ collection: 'blog' }), /no está en `schedule`/)
    assert.deepEqual(writeRetired(join(root, 'dist'), 'https://web.test', quiet), [])
    assert.equal(planOf(root), undefined)
  })

  it('and whoever edits is told in which field', async () => {
    const output = await build({ mal: 'fecha: 5 de enero' }).then(() => '', error => String(error))
    const { fault, issues } = explainFailure(output, { root, content: readContent(root), audit: [], changed: null })
    assert.deepEqual([fault, issues[0]?.entry, issues[0]?.field], ['content', 'mal', 'Fecha'])
  })
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { AuditIssue } from '../../astro/seo/audit.ts'
import type { PublishIssue, RunRow } from '../../server/publish/store.ts'
import type { Project } from '../project.ts'
import { labelAt, parseEntry, readContent } from '../publish/content.ts'
import { explainFailure, explainWarnings, schemaErrors } from '../publish/explain.ts'
import { logTail, openReport, projectCms, reportFailure, StepError } from '../publish/report.ts'

const temp = mkdtempSync(join(tmpdir(), 'solea-publish-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const CONFIG = `
backend: { name: github, repo: acme/web, branch: main }
media_folder: public/uploads
public_folder: /uploads
collections:
  - name: blog
    label: Blog
    label_singular: Entrada
    folder: src/content/blog
    fields:
      - { name: title, label: Título, widget: string }
      - { name: date, label: Fecha, widget: datetime }
      - { name: description, label: Descripción, widget: text }
      - { name: image, label: Imagen, widget: image, required: false }
      - { name: price, label: Precio, widget: number, min: 1, max: 10, required: false }
      - { name: tema, label: Tema, widget: select, required: false, options: [Baile, { label: Música, value: musica }] }
      - { name: body, label: Contenido, widget: markdown }
  - name: datos
    label: Contenidos
    files:
      - name: textos
        label: Textos
        file: src/datos/textos.json
        fields:
          - { name: resenas, label: Reseñas, widget: list, fields: [{ name: nombre, label: Nombre }, { name: foto, label: Foto, widget: image }] }
`
const DESCRIPTION = 'Una descripción de más de cincuenta caracteres para que el buscador no diga nada.'
let count = 0
function site (files: Record<string, string>): string {
  const root = join(temp, `site-${++count}`)
  for (const [file, text] of Object.entries({ 'public/admin/config.yml': CONFIG, ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}
const entry = (values: Record<string, string>, body = 'Hola') => `---\n${Object.entries({ title: '"Fiesta"', date: '2026-12-01', description: `"${DESCRIPTION}"`, ...values }).filter(([, value]) => value !== '-').map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n${body}\n`
const FILE = 'src/content/blog/fiesta.md'
const post = (values: Record<string, string>, body?: string, more: Record<string, string> = {}) => site({ [FILE]: entry(values, body), ...more })
const input = (root: string, audit: AuditIssue[] = [], changed: string[] | null = [FILE]) => ({ root, content: readContent(root), audit, changed })
const videoInput = (root: string, audit: AuditIssue[] = []) => ({ ...input(root, audit), content: readContent(root, true) })
// Literal output of Astro 7.5.3.
const astro = (lines: string, root: string) => `04:47:21 [content] Syncing content
[InvalidContentEntryDataError] blog → fiesta data does not match collection schema.
${lines}
  Hint:
    See https://docs.astro.build/en/guides/content-collections/ for more information on content schemas.
  Error reference:
    https://docs.astro.build/en/reference/errors/invalid-content-entry-data-error/
  Location:
    ${root}/${FILE}:0:0
  Stack trace:
    at getEntryData (${root}/node_modules/astro/dist/content/utils.js:91:19)
[ELIFECYCLE] Command failed with exit code 1.
`
const base = { collection: 'blog', id: 'fiesta', kind: 'Entrada', entry: 'Fiesta', own: true }
const one = (issues: PublishIssue[]) => { assert.equal(issues.length, 1, JSON.stringify(issues)); return issues[0]! }

describe('what stopped the build, for the person who edits', () => {
  const failure = (root: string, output: string, audit?: AuditIssue[], changed?: string[] | null) => explainFailure(output, input(root, audit, changed))

  it('a required field left empty', () => {
    const root = post({ date: '-' })
    const { fault, issues } = failure(root, astro('  date**: **date: Expected type `"date"`, received `"object"`', root))
    assert.equal(fault, 'content')
    assert.deepEqual(one(issues), { ...base, level: 'error', field: 'Fecha', text: 'Está vacío y es obligatorio.', fix: 'Rellénalo.' })
  })

  it('a date and a type that are not valid, each in its field', () => {
    const root = post({ title: '12', date: 'ayer' })
    const { issues } = failure(root, astro('  title**: **title: Expected type `"string"`, received `"number"`\n  date**: **date: Expected type `"date"`, received `"object"`', root))
    assert.deepEqual(issues.map(issue => [issue.field, issue.text]), [
      ['Título', '«12» no es un valor válido para este campo.'],
      ['Fecha', '«ayer» no es una fecha válida.']
    ])
  })

  it('a number, a limit and an option', () => {
    const lines = (field: string) => `  ${field}**: **${field}: Invalid input`
    let root = post({ price: '"12 €"' })
    assert.equal(one(failure(root, astro(lines('price'), root)).issues).text, '«12 €» no es un número.')
    root = post({ price: '40' })
    assert.equal(one(failure(root, astro(lines('price'), root)).issues).text, '40 no está permitido: tiene que ser un número desde 1 hasta 10.')
    root = post({ tema: 'cine' })
    assert.deepEqual([one(failure(root, astro(lines('tema'), root)).issues).text, one(failure(root, astro(lines('tema'), root)).issues).fix], ['«cine» no es una de las opciones.', 'Elige una de la lista (Baile, Música).'])
  })

  it('an image that does not exist, a format the web does not admit and one it cannot read', () => {
    let root = post({}, 'Hola ![foto](./nohay.webp)')
    let found = failure(root, '[ImageNotFound] Could not find requested image `./nohay.webp`. Does it exist?\n  Hint:\n')
    assert.equal(found.fault, 'content')
    assert.deepEqual([one(found.issues).field, one(found.issues).text], ['Contenido', 'La imagen «nohay.webp» no existe: puede que se haya borrado o cambiado de nombre.'])
    root = post({ image: '/uploads/foto.heic' }, undefined, { 'public/uploads/foto.heic': 'x' })
    found = failure(root, 'Error: unsupported image /uploads/foto.heic')
    assert.deepEqual([one(found.issues).field, one(found.issues).text], ['Imagen', '«foto.heic» no tiene un formato de imagen que admita la web.'])
    root = post({ image: '/uploads/foto.jpg' }, undefined, { 'public/uploads/foto.jpg': 'x' })
    assert.match(one(failure(root, '[NoImageMetadata] Could not process image metadata for `/uploads/foto.jpg`.').issues).text, /está dañado/)
  })

  it('a template that breaks with what the last change left wrong, inside a list', () => {
    const file = 'src/datos/textos.json'
    const root = site({ [file]: '{"resenas":[{"nombre":"Ana","foto":"https://x.test/a.jpg"},{"nombre":"","foto":"/uploads/b.webp"}]}' })
    const { fault, issues } = failure(root, "TypeError: Cannot read properties of undefined (reading 'src')", [], [file])
    assert.equal(fault, 'content')
    assert.deepEqual(issues.map(issue => [issue.entry, issue.field]), [['textos', 'Reseñas 2 › Nombre'], ['textos', 'Reseñas 2 › Foto']])
    // Not among what changed: nobody is blamed.
    assert.equal(failure(root, 'TypeError: x', [], ['src/pages/index.astro']).fault, 'system')
    assert.equal(failure(root, 'TypeError: x', [], null).fault, 'system')
  })

  it('something else that fails is not blamed on what the entry has wrong', () => {
    const root = post({ image: '/uploads/borrada.jpg' })
    const seo: AuditIssue[] = [{ level: 'error', page: '/blog/fiesta/', code: 'link', text: 'enlace roto «/x/»', target: '/x/' }]
    for (const output of ['src/pages/index.astro:3:1 - error ts(2304): Cannot find name', 'fetch failed: ETIMEDOUT']) assert.equal(failure(root, output, seo).fault, 'system')
    assert.equal(failure(root, 'Error: sansolea: 1 errores de SEO (ver arriba)', seo).fault, 'content')
  })

  it('finds images in the folders of the field and of the collection, and says nothing of an alias', () => {
    const config = CONFIG.replace('    folder: src/content/blog\n', '    folder: src/content/blog\n    media_folder: /src/assets/blog\n    public_folder: /src/assets/blog\n')
    const files = { 'public/admin/config.yml': config, 'src/assets/blog/a.jpg': 'x' }
    const named = (image: string) => explainWarnings(input(post({ image }, undefined, files))).issues.map(issue => issue.field)
    assert.deepEqual(named('/src/assets/blog/a.jpg'), [])
    assert.deepEqual(named('/src/assets/blog/b.jpg'), ['Imagen'])
    assert.deepEqual(named('"@/assets/b.jpg"'), [])
    const beside = CONFIG.replace('public_folder: /uploads', 'public_folder: ""')
    const own = explainWarnings(input(post({ image: 'a.jpg' }, undefined, { 'public/admin/config.yml': beside, 'public/uploads/a.jpg': 'x' })))
    assert.deepEqual(own.issues, [])
  })

  it('what cannot be changed from the CMS is not blamed on the person', () => {
    const root = post({})
    assert.deepEqual(failure(root, astro('  autor**: **autor: Required', root)), { fault: 'system', issues: [] })
    assert.equal(failure(root, 'src/pages/index.astro:3:1 - error ts(2304): Cannot find name').fault, 'system')
    assert.equal(failure(site({ 'public/admin/config.yml': ': {' }), astro('  date**: **date: Required', root)).fault, 'system')
  })

  it('reads the output with colors, bold on both sides and several entries', () => {
    const output = '\u001B[31m[InvalidContentEntryDataError]\u001B[39m **blog → uno** data does not match collection schema.\n  **title**: Required\n  Hint:\n    x\n  Location:\n    /r/src/content/blog/uno.md:0:0\n[InvalidContentEntryDataError] blog → dos data does not match collection schema.\n  date**: **date: Invalid\n  Hint:\n'
    assert.deepEqual(schemaErrors(output).map(error => [error.collection, error.id, error.file, error.fields.map(field => field.path)]), [
      ['blog', 'uno', '/r/src/content/blog/uno.md', ['title']], ['blog', 'dos', '', ['date']]
    ])
  })
})

describe('notices of a published change', () => {
  const page = '/blog/fiesta/'
  const warn = (root: string, issue: Partial<AuditIssue> & Pick<AuditIssue, 'code' | 'text'>, changed?: string[] | null) =>
    explainWarnings(input(root, [{ level: 'warning', page, ...issue }], changed)).issues

  it('titles and descriptions out of measure', () => {
    const root = post({})
    const text = (issue: Pick<AuditIssue, 'code' | 'text'>) => { const found = one(warn(root, issue)); return `${found.field}: ${found.text} ${found.fix}` }
    assert.equal(text({ code: 'title-long', text: '<title> de 81 caracteres (recomendado ≤ 70)' }), 'Título: En Google el título queda en 81 caracteres y se corta a partir de 70. Acórtalo.')
    assert.equal(text({ code: 'title-repeated', text: 'mismo <title> que /blog/otra/' }), 'Título: Otra página (/blog/otra/) tiene el mismo título y Google puede confundirlas. Cambia uno de los dos.')
    assert.equal(text({ code: 'description', text: 'falta meta description' }), 'Descripción: La página se queda sin descripción en Google. Escribe una de entre 70 y 160 caracteres.')
    assert.equal(text({ code: 'description-long', text: 'description de 190 caracteres (recomendado ≤ 160)' }), 'Descripción: La descripción tiene 190 caracteres y Google la corta a partir de 160. Acórtala.')
    assert.equal(text({ code: 'description-short', text: 'description de 12 caracteres (demasiado corta)' }), 'Descripción: La descripción tiene 12 caracteres: es demasiado corta para Google. Amplíala hasta tener entre 70 y 160.')
    assert.equal(text({ code: 'h1-many', text: '2 <h1>' }), 'Contenido: Hay un título principal dentro del texto, y la página ya tiene el suyo. Cámbialo a «Encabezado 2».')
  })

  it('a broken link, in the field that has it or in a template', () => {
    const root = post({}, 'Mira [esto](/no-existe/) y [lo otro](/no-existe-tampoco/)')
    const link = (target: string) => one(warn(root, { level: 'error', code: 'link', text: `enlace roto «${target}»`, target }))
    assert.deepEqual(link('/no-existe/'), { ...base, level: 'warning', field: 'Contenido', text: 'Hay un enlace a «/no-existe/», una página que no existe en la web.', fix: 'Corrige el enlace o quítalo.' })
    assert.equal(link('/no-existe').entry, undefined)
    assert.match(link('/blog/borrada/').text, /^En la página \/blog\/fiesta\/ hay un enlace/)
    assert.match(one(warn(root, { code: 'anchor', text: 'el ancla «#x» no existe en /', target: '/no-existe/' })).text, /un apartado que no existe/)
  })

  it('structured data that is missing, only if the CMS has where to write it', () => {
    const schema = (key: string, text = 'falta y Google lo recomienda') => ({ code: 'schema' as const, key, text })
    const root = post({})
    assert.deepEqual(one(warn(root, schema('Article.image'))), { ...base, level: 'warning', field: 'Imagen', text: 'Está vacío. Google lo recomienda para mostrar mejor esta página en los resultados.', fix: 'Rellénalo si lo tienes.', minor: true })
    assert.deepEqual(warn(root, schema('Article.author')), [])
    assert.deepEqual(warn(post({ image: 'https://x.test/a.jpg' }), schema('Article.image')), [])
    assert.match(one(warn(root, { ...schema('Offer.price', 'falta y Google lo exige'), level: 'error' })).text, /Google lo exige/)
  })

  it('images without a file or a description', () => {
    const root = post({ image: '/uploads/nohay.webp' }, '![](/uploads/si.webp)', { 'public/uploads/si.webp': 'x' })
    const issues = warn(root, { code: 'alt', text: '1 imagen(es) sin alt' })
    assert.deepEqual(issues.map(issue => [issue.level, issue.field, issue.text.slice(0, 32)]), [['warning', 'Imagen', 'La imagen «nohay.webp» no existe'], ['warning', 'Contenido', 'Hay imágenes sin texto alternati']])
  })

  it('accepts a Markdown video while warning about an unsupported image in the same body', () => {
    const root = post({}, '![](/uploads/video.mp4)\n\n![Foto](/uploads/foto.heic)', {
      'public/uploads/video.mp4': 'x',
      'public/uploads/foto.heic': 'x'
    })
    const expected = {
      ...base, level: 'warning', field: 'Contenido',
      text: '«foto.heic» no tiene un formato de imagen que admita la web.', fix: 'Súbela en JPG, PNG o WebP.'
    }
    assert.deepEqual(one(explainWarnings(videoInput(root)).issues), expected)
    assert.deepEqual(explainFailure('Error: cannot process /uploads/video.mp4', videoInput(root)), { fault: 'system', issues: [] })
    assert.deepEqual(explainWarnings(videoInput(root, [{ page, code: 'alt', text: '1 imagen(es) sin alt', level: 'warning' }])).issues, [expected])

    const standard = post({}, '![](/uploads/video.mp4)', { 'public/uploads/video.mp4': 'x' })
    assert.match(one(explainWarnings(input(standard)).issues).text, /formato de imagen/)

    const named = post({}, '![](</uploads/mi vídeo.mp4>)\n\n![](/uploads/video(1).mp4 "Título")', {
      'public/uploads/mi vídeo.mp4': 'x',
      'public/uploads/video(1).mp4': 'x'
    })
    assert.deepEqual(explainWarnings(videoInput(named)).issues, [])
  })

  it('warns about a missing Markdown video and still validates explicit images', () => {
    const missing = post({}, '![](/uploads/video.mp4)')
    assert.equal(one(explainWarnings(videoInput(missing)).issues).text, 'El vídeo «video.mp4» no existe: puede que se haya borrado o cambiado de nombre.')
    assert.match(one(explainFailure('Error: file not found /uploads/video.mp4', videoInput(missing)).issues).text, /^El vídeo/)
    const image = post({ image: '/uploads/video.mp4' }, undefined, { 'public/uploads/video.mp4': 'x' })
    assert.match(one(explainWarnings(videoInput(image)).issues).text, /formato de imagen/)
    assert.equal(one(explainFailure('Error: unsupported image /uploads/video.mp4', videoInput(image)).issues).field, 'Imagen')
    const html = post({}, '<img src="/uploads/video.mp4" alt="">', { 'public/uploads/video.mp4': 'x' })
    assert.match(one(explainWarnings(videoInput(html)).issues).text, /formato de imagen/)
  })

  it('technical notices are not for the person who edits; what they changed goes first', () => {
    const root = post({}, undefined, { 'src/content/blog/otra.md': entry({ title: '"Otra"' }) })
    for (const code of ['og', 'canonical', 'hreflang', 'lang', 'h1'] as const) assert.deepEqual(warn(root, { code, text: 'x' }), [])
    const { issues } = explainWarnings(input(root, ['/blog/otra/', page].map(at => ({ level: 'warning', page: at, code: 'description-short', text: 'description de 9 caracteres' }))))
    assert.deepEqual(issues.map(issue => [issue.id, issue.own]), [['fiesta', true], ['otra', undefined]])
  })
})

describe('rules about several fields', () => {
  const config = CONFIG.replace("      - { name: price,", "      - { name: updated, label: Actualizado, widget: datetime, required: false }\n      - { name: price,")
  const files = { 'public/admin/config.yml': config }
  const failure = (root: string, output: string) => explainFailure(output, input(root))
  const DATE = 'Es anterior a la fecha de publicación (01/12/2026). Cambia una de las dos.'

  it('says the same as the CMS, once, when the audit has seen it too', () => {
    const root = post({ updated: '2026-11-30' }, undefined, files)
    const audit: AuditIssue[] = [{ level: 'error', page: '/blog/fiesta/', code: 'schema', key: 'Article.dateModified', text: 'es anterior a datePublished' }]
    const expected = [{ ...base, own: true, level: 'warning', field: 'Actualizado', text: DATE, fix: '' }]
    assert.deepEqual(explainWarnings(input(root)).issues, expected)
    assert.deepEqual(explainWarnings(input(root, audit)).issues, expected)
    assert.deepEqual(explainWarnings(input(post({ updated: '2026-12-01' }, undefined, files))).issues, [])
  })

  it('explains a build that stops for the same reason', () => {
    const root = post({ updated: '2026-11-30' }, undefined, files)
    assert.equal(one(failure(root, astro('  updated**: **updated: Invalid', root)).issues).text, DATE)
    assert.equal(one(failure(root, 'RangeError: Invalid time value').issues).text, DATE)
  })

  it('reads those of the project, and one that fails or cannot be read stops nothing', async () => {
    const rules = `import type { CmsRule } from 'sansolea/astro'
export default [
  { collection: 'blog', warn: true, check: ({ data }) => data.price && !data.tema ? { tema: 'Con precio, di el tema.' } : null },
  { collection: 'datos', check: () => 'No es de esta colección.' },
  { check: () => { throw new Error('x') } }
] satisfies CmsRule[]
`
    const root = post({ price: '5' }, undefined, { 'src/cms.ts': rules })
    const { rules: own } = await projectCms(root)
    assert.equal(own.length, 3)
    const { issues } = explainWarnings({ ...input(root), rules: own })
    assert.deepEqual(issues.map(issue => [issue.level, issue.field, issue.text]), [['warning', 'Tema', 'Con precio, di el tema.']])
    // A notice is not why the build stopped.
    assert.deepEqual(explainFailure('TypeError: x', { ...input(root), rules: own }), { fault: 'system', issues: [] })
    const defaults = { rules: [], markdownVideo: false }
    assert.deepEqual(await projectCms(post({}, undefined, { 'src/cms.ts': 'export default {' })), defaults)
    assert.deepEqual(await projectCms(post({}, undefined, { 'src/cms.ts': 'export default 3' })), defaults)
    assert.deepEqual(await projectCms(post({})), defaults)
    assert.deepEqual(await projectCms(post({}, undefined, { 'src/cms.ts': 'export const markdownVideo = true' })), { ...defaults, markdownVideo: true })
  })
})

describe('content of the CMS', () => {
  it('reads front matter, translations and labels', () => {
    assert.deepEqual(parseEntry('---\na: 1\n---\nx\n---\ny', '.md'), { a: 1, body: 'x\n---\ny' })
    assert.deepEqual(parseEntry('---\n---\n', '.md'), { body: '' })
    assert.equal(parseEntry('---\na: "x\n---\n', '.md'), null)
    const root = site({
      'public/admin/config.yml': CONFIG.replace('collections:', 'i18n: { structure: multiple_folders, locales: [es, en] }\ncollections:'),
      'src/content/blog/es/fiesta.md': entry({}), 'src/content/blog/en/fiesta.md': entry({ title: '"Party"', date: '-' })
    })
    const content = readContent(root)!
    assert.deepEqual(content.entries.map(item => item.id), ['fiesta', 'fiesta'])
    assert.equal(labelAt(content.entries[0]!.fields, 'date'), 'Fecha')
  })
})

describe('report of solea deploy', () => {
  const git = (root: string, ...args: string[]) => { const { status, stdout } = spawnSync('git', ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }); assert.equal(status, 0); return stdout.trim() }
  function setup (message: string) {
    const root = post({ date: '-' })
    git(root, 'init', '--quiet'); git(root, 'add', '-A'); git(root, 'commit', '--quiet', '-m', message)
    const project = { root, account: 'a', d1: '1', site: 'https://example.com/' } as Project
    const calls: Array<{ sql: string, params: Array<string | number | null> }> = []
    const rung: string[] = []
    const options = {
      env: { CI: 'true', CLOUDFLARE_API_TOKEN: 'secret-token-value' },
      now: () => 5,
      query: async (sql: string, params: Array<string | number | null> = []) => { calls.push({ sql, params }); return [{ results: [] as Array<Record<string, unknown>> }] },
      fetch: async (url: unknown) => { rung.push(String(url)); return new Response('{}') }
    }
    return { root, project, calls, rung, options }
  }
  const writes = (calls: Array<{ sql: string, params: unknown[] }>) => calls.filter(call => call.sql.startsWith('INSERT')).map(call => call.params)

  it('leaves the reason and rings the Worker when a saved change does not build', async () => {
    const { root, project, calls, rung, options } = setup('Update Entrada “fiesta” [cms] +1')
    const report = openReport(project, options)
    await report.building()
    await report.failed('build', new StepError('x', astro('  date**: **date: Required', root) + 'secret-token-value'))
    report.close()
    const [start, end] = writes(calls)
    assert.deepEqual(start!.slice(1, 6), ['building', null, 1, 'Ana', 'ana@example.com'])
    assert.deepEqual(end!.slice(1, 4), ['failed', 'content', 1])
    assert.equal((JSON.parse(end![6] as string) as PublishIssue[])[0]!.field, 'Fecha')
    assert.doesNotMatch(end![8] as string, /secret-token/)
    assert.deepEqual(rung, ['https://example.com/api/publish/notify'])
  })

  it('says in the log what to correct, also by hand', async t => {
    const { root, project, options } = setup('Entrada nueva')
    const said = t.mock.method(console, 'error', () => {})
    const report = openReport(project, { ...options, env: {} as typeof options.env })
    await report.failed('build', new StepError('x', astro('  date**: **date: Required', root)))
    await report.failed('deploy', new Error('sin red'))
    report.close()
    assert.equal(said.mock.callCount(), 1)
    assert.match(String(said.mock.calls[0]!.arguments[0]), /la web sigue como estaba[\s\S]+«.+», campo «Fecha»: Está vacío y es obligatorio\. Rellénalo\./)
  })

  it('a push of a developer is recorded without mail; by hand, only what is published', async () => {
    const { project, calls, rung, options } = setup('Cambia la plantilla')
    const ci = openReport(project, options)
    await ci.failed('deploy', new Error('x'))
    ci.close()
    assert.deepEqual([writes(calls).length, rung.length], [1, 0])
    const hand = openReport(project, { ...options, env: { CLOUDFLARE_API_TOKEN: 'x' } })
    await hand.building()
    await hand.failed('build', new Error('x'))
    await hand.published()
    hand.close()
    assert.deepEqual(writes(calls).map(row => row[1]), ['failed', 'published'])
  })

  it('«Publicar cambios» is an edit of the CMS, and the mail is for whoever saved what fails', async () => {
    const { root, project, calls, options } = setup('Primero')
    const as = (name: string, file: string, message: string) => { writeFileSync(join(root, file), entry({ date: file === FILE ? 'ayer' : '2026-01-01' })); git(root, 'add', '-A'); git(root, '-c', `user.name=${name}`, '-c', `user.email=${name}@example.org`, 'commit', '--quiet', '-m', message) }
    as('eva', FILE, '[skip ci] Update “fiesta” [cms]'); as('berto', 'src/content/blog/otra.md', 'Update “otra” [cms]'); as('dev', 'README.md', 'Notas')
    const press = async (output: string, dir = root) => {
      const report = openReport({ ...project, root: dir } as Project, { ...options, env: { ...options.env, GITHUB_EVENT_NAME: 'repository_dispatch' } as typeof options.env })
      await report.failed('build', new StepError('x', output)); report.close()
      return writes(calls).at(-1)!.slice(2, 6)
    }
    assert.deepEqual(await press(astro('  date**: **date: Required', root)), ['content', 1, 'eva', 'eva@example.org'])
    assert.deepEqual(await press('fetch failed'), ['system', 1, 'berto', 'berto@example.org'])
    // Shallow clone: its oldest commit seems to have written everything.
    const shallow = `${root}-corto`
    git(root, 'clone', '--quiet', '--depth', '2', `file://${root}`, shallow)
    assert.deepEqual((await press(astro('  date**: **date: Required', shallow), shallow)).slice(2), ['berto', 'berto@example.org'])
  })

  it('never stops a publication: without D1, without network, without token', async () => {
    const { project, options } = setup('Update x [cms]')
    const broken = { ...options, query: async () => { throw new Error('no such table: publish_runs') }, fetch: async () => { throw new Error('offline') } }
    const report = openReport(project, broken)
    await report.building(); await report.published(); await report.failed('build', new Error('x'))
    report.close()
    const off = openReport(project, { env: { CI: 'true' } })
    await off.building(); await off.published(); await off.failed('build', new Error('x'))
    off.close()
  })

  it('the last step of the workflow does not replace a better explanation', async () => {
    const { project, calls, rung, options } = setup('Cambia la plantilla')
    const state = (value: RunRow['state'] | null) => ({ ...options, query: async (sql: string, params: Array<string | number | null> = []) => { calls.push({ sql, params }); return [{ results: value && sql.startsWith('SELECT state') ? [{ state: value }] : [] }] } })
    await reportFailure(project, 'workflow', state('failed'))
    assert.equal(writes(calls).length, 0)
    await reportFailure(project, 'workflow', state(null))
    assert.deepEqual(writes(calls)[0]!.slice(1, 3), ['failed', 'system'])
    assert.equal(rung.length, 0)
    // The site is published and the workflow ends well: the mail is the only notice.
    await reportFailure(project, 'mirror', state('published'))
    assert.match(calls.at(-1)!.sql, /^UPDATE publish_runs SET fault = 'system'/)
    assert.equal(rung.length, 1)
    await assert.rejects(reportFailure(project, 'otro', options), /solea report/)
  })

  it('the log carries no secrets', () => {
    assert.equal(logTail('\u001B[31mtoken abcdefgh12\u001B[0m', { API_TOKEN: 'abcdefgh12', HOME: 'token' }), 'token ***')
  })
})

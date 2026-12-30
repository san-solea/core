import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { compareVersions, explainUpgrade, migrationSteps, upgrade } from '../upgrade.ts'

const temp = mkdtempSync(join(tmpdir(), 'solea-upgrade-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const WORKFLOW = '.github/workflows/deploy.yml'
const GUIDE = '13. Desde 0.14.0: viejo.\n14. Desde 0.14.2: algo nuevo.\n15. Desde 0.15.0 (a mano): copia un archivo.\n16. Si el sitio usaba otra tabla, compara.\n'
const PAGE = '.cloudflare/output/v1/workers/default/assets/index.html'

function put (root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
}

const engine = (version: string, guide = GUIDE) => ({
  'node_modules/sansolea/package.json': JSON.stringify({ version }),
  [`node_modules/sansolea/template/${WORKFLOW}`]: `workflow ${version}`,
  'node_modules/sansolea/docs/migracion.md': guide
})

// A site on 0.14.1 and a pnpm that installs and builds without network.
function site ({ workflow = 'workflow 0.14.1', html = (_: string): string => 'igual', css = (_: string): string => 'p{}', sheet = 'index', breaks = false, dirty = '', solea = undefined as unknown, guide = GUIDE } = {}) {
  const root = mkdtempSync(join(temp, 'web-'))
  put(root, { 'package.json': `${JSON.stringify({ dependencies: { astro: '^7.0.0', sansolea: '^0.14.0' }, solea }, null, 2)}\n`, 'pnpm-lock.yaml': 'lock 0.14.1', [WORKFLOW]: workflow, ...engine('0.14.1') })
  const read = (file: string) => readFileSync(join(root, file), 'utf8')
  const exec = (command: string, args: string[]) => {
    const line = [command, ...args].join(' ')
    if (line === 'git status --porcelain') return { status: 0, output: dirty }
    if (line === 'pnpm view sansolea version') return { status: 0, output: '0.15.0\n' }
    if (args[0] === 'install') {
      const version = JSON.parse(read('package.json')).dependencies.sansolea.slice(1).replace(/^0\.14\.0$/, '0.14.1')
      put(root, { ...engine(version, guide), 'pnpm-lock.yaml': `lock ${version}` })
    }
    const version = JSON.parse(read('node_modules/sansolea/package.json')).version
    if (args[0] === 'check' && breaks && version === '0.15.0') return { status: 1, output: 'src/pages/index.astro: error de tipos' }
    if (args[0] === 'build') {
      rmSync(join(root, dirname(PAGE)), { recursive: true, force: true })
      put(root, { [PAGE]: html(version), [`${dirname(PAGE)}/_astro/${sheet}.${version === '0.15.0' ? 'Zz_9-aBc' : 'Ab1_cdEf'}.css`]: css(version) })
    }
    return { status: 0, output: '' }
  }
  return { root, read, exec }
}

describe('solea upgrade', () => {
  it('compares versions and picks the notes between both', () => {
    assert.ok(compareVersions('0.9.0', '0.10.0') < 0 && compareVersions('1.0.0', '0.99.9') > 0 && compareVersions('0.15.0', '0.15.0') === 0)
    assert.deepEqual(migrationSteps(GUIDE, '0.14.1', '0.15.0').map(({ version, byHand }) => [version, byHand]), [['0.14.2', false], ['0.15.0', true]])
  })

  it('is automatic when nothing visible changes, whatever the hashes of the files', () => {
    const { root, read, exec } = site({ guide: GUIDE.replace(' (a mano)', ''), html: version => `<link href="/_astro/index.${version === '0.15.0' ? 'Zz_9-aBc' : 'Ab1_cdEf'}.css"><p class="astro-${version === '0.15.0' ? 'abcd1234' : 'zyxw9876'}">Hola</p>` })
    const result = upgrade(root, { exec })
    assert.deepEqual([result.state, result.from, result.to, result.changed, result.automatic], ['ready', '0.14.1', '0.15.0', [], true])
    assert.equal(JSON.parse(read('package.json')).dependencies.sansolea, '^0.15.0')
    assert.equal(read(WORKFLOW), 'workflow 0.15.0')
  })

  it('names the pages that change and the steps by hand', () => {
    const { root, exec } = site({ html: version => `motor ${version}` })
    const result = upgrade(root, { exec })
    assert.deepEqual([result.changed, result.automatic], [['/'], false])
    assert.match(explainUpgrade(result), /en 1 dirección[\s\S]+0\.15\.0 · A MANO: copia un archivo/)
  })

  it('sees a change that is only in the styles', () => {
    const { root, exec } = site({ css: version => version === '0.15.0' ? 'p{margin:0}' : 'p{}' })
    assert.deepEqual(upgrade(root, { exec }).changed, ['/_astro/index.css'])
  })

  it('tells apart a change that is only in the scripts, and does not claim to be back when it is not', () => {
    const { root, exec } = site({ guide: '' })
    const withScript: typeof exec = (command, args) => {
      const done = exec(command, args)
      if (args[0] === 'build') put(root, { [`${dirname(PAGE)}/_astro/form.Ab1_cdEf.js`]: `motor ${JSON.parse(readFileSync(join(root, 'node_modules/sansolea/package.json'), 'utf8')).version}` })
      return done
    }
    const result = upgrade(root, { exec: withScript })
    assert.deepEqual([result.changed, result.scripts, result.automatic], [[], true, true])
    assert.match(explainUpgrade(result), /Cambia el JavaScript/)
    const broken = site({ breaks: true })
    assert.throws(() => upgrade(broken.root, { exec: (command, args) => args.join(' ') === 'install --frozen-lockfile' ? { status: 1, output: 'sin red' } : broken.exec(command, args) }), /no se ha podido reinstalar/)
  })

  it('ignores the styles of the panel unless a page of the site uses them', () => {
    const css = (version: string) => version === '0.15.0' ? 'p{margin:0}' : 'p{}'
    const alone = site({ css, sheet: 'panel' })
    assert.deepEqual(upgrade(alone.root, { exec: alone.exec }).changed, [])
    for (const [added, changed] of [['/admin/login /admin/login/ 301', []], ['\n/admin/mio /admin/mio/ 301', ['/_redirects']], ['/admin-soporte /ayuda/ 301', ['/_redirects']], ['/admin/login /otra/ 301', ['/_redirects']]] as const) {
      const rules = site({ guide: '' })
      assert.deepEqual(upgrade(rules.root, { exec: (command, args) => {
        const done = rules.exec(command, args)
        const newer = rules.read('node_modules/sansolea/package.json').includes('0.15.0')
        if (args[0] === 'build') put(rules.root, { [`${dirname(PAGE)}/_redirects`]: `# Generado por sansolea: la misma dirección con y sin barra final.\n/a /a/ 301\n${newer ? `${added}\n` : ''}/b /b/ 301\n` })
        return done
      } }).changed, changed)
    }
    const used = site({ css, sheet: 'panel', html: version => `<link href="/_astro/panel.${version === '0.15.0' ? 'Zz_9-aBc' : 'Ab1_cdEf'}.css">` })
    assert.deepEqual(upgrade(used.root, { exec: used.exec }).changed, ['/_astro/panel.css'])
  })

  it('never overwrites a workflow the client has made its own', () => {
    const { root, read, exec } = site({ workflow: 'workflow del cliente', guide: '' })
    const result = upgrade(root, { exec })
    assert.deepEqual([result.kept, result.automatic, read(WORKFLOW)], [[WORKFLOW], false, 'workflow del cliente'])
  })

  it('leaves the site as it was when the new version does not build', () => {
    const { root, read, exec } = site({ breaks: true })
    const files = ['package.json', 'pnpm-lock.yaml', WORKFLOW]
    const before = files.map(read)
    const result = upgrade(root, { exec })
    assert.equal(result.state, 'failed')
    assert.match(result.reason!, /error de tipos/)
    assert.deepEqual(files.map(read), before)
    assert.match(read('node_modules/sansolea/package.json'), /0\.14\.1/)
  })

  it('stops with unsaved changes, and respects the site that has it turned off', () => {
    const dirty = site({ dirty: ' M src/site.ts' })
    assert.throws(() => upgrade(dirty.root, { exec: dirty.exec }), /sin confirmar/)
    const held = site({ solea: { upgrade: false } })
    assert.equal(upgrade(held.root, { exec: held.exec }).state, 'held')
    assert.equal(JSON.parse(held.read('package.json')).dependencies.sansolea, '^0.14.0')
    const current = site()
    assert.equal(upgrade(current.root, { exec: current.exec, to: '0.14.1' }).state, 'current')
  })
})

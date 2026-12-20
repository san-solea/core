// Run from the newly installed project, before any changes to the template.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const pkg = process.argv[2] ?? 'node_modules/sansolea'
const read = file => readFileSync(file, 'utf8')
const agents = read('AGENTS.md')
assert.match(agents, /contenido, marca o diseño → dna\/index.md/)
assert.match(agents, /formularios, correo, CMS, SEO, despliegue → node_modules\/sansolea\/docs\/index.md .*vendor\/sansolea\/docs\/index.md/)
assert.ok(!agents.includes('sansolea:inicio'))
for (const path of ['dna/index.md', 'dna/estudios', 'dna/fuentes', join(pkg, 'docs/index.md'), join(pkg, 'docs/migrar-agentes.mjs')]) {
  assert.ok(existsSync(path), path)
}
for (const base of ['.', pkg]) {
  for (const file of ['README.md', ...(base === '.' ? ['AGENTS.md', 'CLAUDE.md'] : []),
    ...readdirSync(join(base, base === '.' ? 'dna' : 'docs'), { recursive: true })
      .filter(name => name.endsWith('.md')).map(name => join(base === '.' ? 'dna' : 'docs', name))]) {
    const path = join(base, file)
    for (const [, href] of read(path).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (!/^[a-z]+:/i.test(href)) assert.ok(existsSync(resolve(dirname(path), href)), path + ' → ' + href)
    }
  }
}

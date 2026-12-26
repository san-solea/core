// Run from the newly installed project, before any changes to the template.
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
    // Examples inside code spans or fences are not links.
    const prose = read(path).replace(/```[\s\S]*?```|`[^`\n]*`/g, '')
    for (const [, href] of prose.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (!/^[a-z]+:/i.test(href)) assert.ok(existsSync(resolve(dirname(path), href)), path + ' → ' + href)
    }
  }
}

// An old site may have local edits even inside the former managed section.
const legacy = mkdtempSync(join(tmpdir(), 'solea-legacy-'))
try {
  const file = join(legacy, 'AGENTS.md')
  writeFileSync(file, 'Inicio\r\n<!-- sansolea:inicio — gestionado -->\r\nLocal\r\n<!-- sansolea:fin -->\r\nFin')
  for (let pass = 0; pass < 2; pass++) {
    execFileSync(process.execPath, [resolve(pkg, 'docs/migrar-agentes.mjs')], { cwd: legacy, stdio: 'inherit' })
    assert.equal(read(file), 'Inicio\r\nLocal\r\nFin')
  }
} finally {
  rmSync(legacy, { recursive: true, force: true })
}

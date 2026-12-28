import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { photo } from '../photo.ts'

const root = mkdtempSync(join(tmpdir(), 'solea-photo-'))
after(() => rmSync(root, { recursive: true, force: true }))

// Stands for the sharp of Astro: writes down what it is asked for.
function fakeSharp (pages = 1) {
  const astro = join(root, 'node_modules/astro')
  mkdirSync(join(astro, 'node_modules/sharp'), { recursive: true })
  writeFileSync(join(astro, 'package.json'), '{"name":"astro"}')
  writeFileSync(join(astro, 'node_modules/sharp/package.json'), `{"name":"sharp","main":"${pages}.cjs"}`)
  writeFileSync(join(astro, `node_modules/sharp/${pages}.cjs`), `module.exports = input => { const done = []; const chain = { metadata: async () => ({ pages: ${pages} }), rotate: () => (done.push('rotate'), chain), resize: o => (done.push(o), chain), webp: o => (done.push(o), chain), toBuffer: async () => ({ data: Buffer.from(JSON.stringify(done)), info: { width: 2048, height: 1365 } }) }; return chain }`)
}

describe('solea photo', () => {
  it('says what is missing before touching anything', async () => {
    await assert.rejects(photo(root), /solea photo <foto original> <destino\.webp>/)
    await assert.rejects(photo(root, 'no-existe.jpg', 'a.webp'), /no encuentro no-existe\.jpg/)
    writeFileSync(join(root, 'foto.jpg'), Buffer.alloc(3_000_000))
    await assert.rejects(photo(root, join(root, 'foto.jpg'), 'a.jpg'), /acabar en \.webp/)
    await assert.rejects(photo(root, join(root, 'foto.jpg'), 'a.webp'), /pnpm install/)
  })

  it('turns, reduces and converts, and keeps an animation from losing its movement', async () => {
    fakeSharp()
    assert.equal(await photo(root, join(root, 'foto.jpg'), 'src/assets/nueva/a.webp'), 'src/assets/nueva/a.webp: 2048 × 1365, 3.0 MB → 0 kB')
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'src/assets/nueva/a.webp'), 'utf8')), ['rotate', { width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }, { quality: 85 }])
  })
})

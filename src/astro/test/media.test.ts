import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { warnMediaSizes } from '../media.ts'

test('reports heavy source media and the Workers limit on compiled assets', () => {
  const root = mkdtempSync(join(tmpdir(), 'solea-media-'))
  try {
    const publicDir = join(root, 'static')
    const srcDir = join(root, 'site')
    const output = join(root, 'dist')
    for (const dir of [publicDir, srcDir, output]) mkdirSync(dir)
    const file = (dir: string, name: string, size: number) => {
      const path = join(dir, name)
      writeFileSync(path, '')
      truncateSync(path, size)
    }
    file(publicDir, 'foto.JPG', 1_000_001)
    file(publicDir, 'plano.pdf', 5_000_001)
    file(srcDir, 'video.MP4', 10_000_001)
    file(srcDir, 'pictograma.svg', 1_000_001)
    file(srcDir, 'en-el-objetivo.webp', 1_000_000)
    file(output, 'en-el-limite.bin', 25 * 1024 * 1024)
    file(output, 'supera-el-limite.bin', 25 * 1024 * 1024 + 1)

    const warnings: string[] = []
    warnMediaSizes(root, [publicDir, srcDir], output, { warn: text => warnings.push(text) })
    expect(warnings).toHaveLength(4)
    expect(warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/static[/\\]foto\.JPG.*solea photo/),
      expect.stringMatching(/static[/\\]plano\.pdf.*gs -sDEVICE=pdfwrite/),
      expect.stringMatching(/site[/\\]video\.MP4.*ffmpeg.*YouTube/),
      expect.stringMatching(/\/supera-el-limite\.bin.*25 MiB/)
    ]))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

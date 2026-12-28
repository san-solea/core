import { existsSync, readdirSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'

const MB = 1_000_000
const MIB = 1024 * 1024
const WORKERS_MAX = 25 * MIB

const image = { limit: MB, fix: "magick entrada.jpg -auto-orient -resize '2048x2048>' -quality 85 foto.webp" }
const pdf = { limit: 5 * MB, fix: 'gs -sDEVICE=pdfwrite -dPDFSETTINGS=/ebook -o ligero.pdf entrada.pdf' }
const video = { limit: 10 * MB, fix: 'ffmpeg -i entrada.mov -c:v libx264 -pix_fmt yuv420p -crf 24 -c:a aac -movflags +faststart ligero.mp4  # o enlaza un vídeo de YouTube' }
const media = new Map([
  ...['avif', 'bmp', 'gif', 'heic', 'heif', 'jpeg', 'jpg', 'png', 'tif', 'tiff', 'webp'].map(ext => [`.${ext}`, image] as const),
  ['.pdf', pdf],
  ...['avi', 'm4v', 'mkv', 'mov', 'mp4', 'mpeg', 'ogv', 'webm'].map(ext => [`.${ext}`, video] as const)
])

function * filesIn (directory: string): Generator<string> {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) yield * filesIn(file)
    else if (entry.isFile()) yield file
  }
}

// Review the source media even when Astro produces a light derivative. Workers enforces its
// separate limit on the files in the static build, which can include generated media.
export function warnMediaSizes (project: string, sources: Array<string | undefined>, output: string, logger: { warn: (message: string) => void }): void {
  for (const source of new Set(sources)) {
    if (!source) continue
    for (const file of filesIn(source)) {
      const rule = media.get(extname(file).toLowerCase())
      if (!rule) continue
      const { size } = statSync(file)
      if (size > rule.limit) logger.warn(`Medios · ${relative(project, file)} pesa ${(size / MB).toFixed(2)} MB (objetivo: ≤ ${rule.limit / MB} MB). Prueba: ${rule.fix}`)
    }
  }
  for (const file of filesIn(output)) {
    const { size } = statSync(file)
    if (size <= WORKERS_MAX) continue
    const rule = media.get(extname(file).toLowerCase())
    logger.warn(`Medios · /${relative(output, file)} pesa ${(size / MIB).toFixed(2)} MiB. Workers no admite archivos estáticos de más de 25 MiB. ${rule ? `Prueba: ${rule.fix}` : 'Reduce el archivo o sírvelo desde otro alojamiento.'}`)
  }
}

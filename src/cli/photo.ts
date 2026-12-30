import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { CliError } from './project.ts'

// `solea photo`: a photo as it comes from the camera, ready for the repository. With the sharp Astro
// already brings, so nobody has to install ImageMagick.

export const MAX_SIDE = 2048
export const QUALITY = 85

interface Sharp {
  metadata: () => Promise<{ pages?: number }>
  rotate: () => Sharp
  resize: (options: { width: number, height: number, fit: 'inside', withoutEnlargement: boolean }) => Sharp
  webp: (options: { quality: number }) => Sharp
  toBuffer: (options: { resolveWithObject: true }) => Promise<{ data: Uint8Array, info: { width: number, height: number } }>
}

async function loadSharp (root: string): Promise<(input: string) => Sharp> {
  try {
    const astro = createRequire(resolve(root, 'package.json')).resolve('astro/package.json')
    return (await import(createRequire(astro).resolve('sharp')) as { default: (input: string) => Sharp }).default
  } catch {
    throw new CliError('no encuentro sharp, que viene con Astro: ejecuta pnpm install en la raíz del proyecto')
  }
}

const size = (bytes: number) => bytes < 1_000_000 ? `${Math.round(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`

export async function photo (root: string, input = '', output = ''): Promise<string> {
  if (!input || !output) throw new CliError('usa `solea photo <foto original> <destino.webp>`, por ejemplo: solea photo ~/Descargas/tienda.jpg src/assets/tienda.webp')
  const from = resolve(input.replace(/^~(?=\/)/, homedir()))
  const to = resolve(root, output)
  if (!existsSync(from)) throw new CliError(`no encuentro ${input}`)
  if (extname(to).toLowerCase() !== '.webp') throw new CliError('el destino tiene que acabar en .webp')
  if (extname(from).toLowerCase() === '.svg') throw new CliError('un SVG no se convierte: cópialo tal cual')
  const sharp = await loadSharp(root)
  let result: Awaited<ReturnType<Sharp['toBuffer']>>
  try {
    if (((await sharp(from).metadata()).pages ?? 1) > 1) throw new CliError('es una animación y perdería el movimiento: pásala a vídeo (docs/cms.md)')
    // Turned as the camera says; without its metadata, that can carry the place where it was taken.
    result = await sharp(from).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).webp({ quality: QUALITY }).toBuffer({ resolveWithObject: true })
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError(`no se puede leer ${input}${/\.hei[cf]$/i.test(from) ? ': es una foto de iPhone en HEIC, expórtala antes como JPG' : ` (${(error as Error).message})`}`)
  }
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, result.data)
  return `${output}: ${result.info.width} × ${result.info.height}, ${size(statSync(from).size)} → ${size(result.data.length)}`
}

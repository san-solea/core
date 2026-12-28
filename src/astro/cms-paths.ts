import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { CMS_OWN, DATA_FORMATS, runsCode } from '../server/access/paths.ts'
import { editable } from './panel.ts'
import type { AccessSpec } from '../server/types.ts'

type Node = Record<string, any>

// Folder without the leading slash and up to its first variable part: `/public/x/{{slug}}` → `public/x/`.
function folder (value: string): string {
  const parts = value.replace(/^\/+/, '').split('/').filter(part => part && part !== '.')
  const variable = parts.findIndex(part => part.includes('{{'))
  const fixed = variable < 0 ? parts : parts.slice(0, variable)
  if (!fixed.length || fixed.includes('..')) throw new Error(`cms_folder_too_wide:${value}`)
  return `${fixed.join('/')}/`
}

// Folders and files that `config.yml` lets edit, so that the server refuses the rest.
export function cmsAccess (config: Node): AccessSpec {
  if (config?.backend?.name !== 'github') throw new Error('cms_backend_not_github')
  const paths = new Set<string>(CMS_OWN)
  const extensions = new Set<string>()
  const locales: string[] = config.i18n?.locales ?? []
  const extensionOf = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  // `media_folder` of the whole site, of a collection, of a file or of a field. Without a leading
  // slash, below the site's root in the first case and next to the entry in the others.
  const media = (node: unknown, base: string) => {
    if (Array.isArray(node)) return node.forEach(item => media(item, base))
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (key === 'media_folder' && typeof value === 'string') {
        // Next to the entry it is already inside the collection's folder.
        if (value.startsWith('/')) paths.add(folder(value))
        else if (base && value) paths.add(folder(`${base}/${value}`))
      } else if (typeof value === 'object') media(value, base)
    }
  }
  if (typeof config.media_folder === 'string' && config.media_folder) paths.add(folder(config.media_folder))
  const file = (item: Node) => {
    if (typeof item?.file !== 'string') return
    const path = item.file.replace(/^\/+/, '')
    for (const locale of path.includes('{{locale}}') ? locales : ['']) paths.add(path.replaceAll('{{locale}}', locale))
    media(item, path.split('/').slice(0, -1).join('/'))
  }
  for (const collection of config.collections ?? []) {
    if (typeof collection.folder === 'string') {
      const base = folder(collection.folder)
      paths.add(base)
      // This structure has the whole tree once per language, below its folder.
      if ((collection.i18n?.structure ?? config.i18n?.structure) === 'multiple_root_folders') for (const locale of collection.i18n?.locales ?? locales) paths.add(`${locale}/${base}`)
      const extension = String(collection.extension ?? extensionOf(collection.path ?? '') ?? 'md').toLowerCase()
      // MDX or HTML would let whoever edits run anything on the site.
      if (runsCode(extension)) throw new Error(`cms_format_runs_code:${extension}`)
      if (DATA_FORMATS.includes(extension)) extensions.add(extension)
      media(collection, base.replace(/\/$/, ''))
    }
    collection.files?.forEach(file)
  }
  config.singletons?.forEach(file)
  return { branch: config.backend.branch ?? 'main', paths: [...paths].toSorted(), extensions: [...extensions].toSorted() }
}

// Null with a configuration that cannot be limited: only a site with `access` minds. Without
// anything to edit, nothing can be written: people enter to the forms and the mail.
export function accessOf (root: string, publicDir = resolve(root, 'public')): AccessSpec | null {
  const file = resolve(publicDir, 'admin/config.yml')
  try {
    const config = existsSync(file) ? parse(readFileSync(file, 'utf8')) as Node | null : null
    if (!editable(config ?? {})) return { branch: config?.backend?.branch ?? 'main', paths: [], extensions: [] }
    return cmsAccess(config!)
  } catch {
    return null
  }
}

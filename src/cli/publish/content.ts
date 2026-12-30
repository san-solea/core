import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { parse } from 'yaml'
import { applies, messagesOf } from '../../astro/admin/rules.ts'
import type { CmsField, CmsRule } from '../../astro/admin/rules.ts'
import { FILES } from '../files.ts'

// What the CMS lets a person edit: the entries of `public/admin/config.yml` with the labels they
// see there. The notices speak in those terms, never in paths or field names.

export type { CmsField }

interface CmsCollection {
  name: string
  label?: string
  label_singular?: string
  folder?: string
  extension?: string
  format?: string
  identifier_field?: string
  preview_path?: string
  media_folder?: string
  public_folder?: string
  fields?: CmsField[]
  files?: Array<{ media_folder?: string, public_folder?: string, name: string, label?: string, file: string, format?: string, fields?: CmsField[] }>
}

interface CmsConfig {
  media_folder?: string
  public_folder?: string
  collections?: CmsCollection[]
  i18n?: { structure?: string, locales?: string[] }
}

export interface Entry {
  collection: string
  // As in the CMS address: `#/collections/<collection>/entries/<id>`.
  id: string
  // «Entrada», «Contenidos»…
  kind: string
  title: string
  file: string
  // Folder entry: it usually is a page whose address ends in this slug.
  slug?: string
  // Language of its file, when each one has its own.
  locale?: string
  fields: CmsField[]
  // Null when the file cannot be read.
  data: Record<string, unknown> | null
}

export interface Problem {
  entry: Entry
  // Data path (`resenas.0.foto`) and what the person sees («Reseñas 1 › Foto»).
  path: string
  label: string
  kind: 'missing' | 'type' | 'date' | 'number' | 'range' | 'option' | 'image' | 'format' | 'video'
  value?: unknown
  // Range: the limits; option: the labels.
  detail?: string
}

export interface Content {
  config: CmsConfig
  entries: Entry[]
  markdownVideo?: boolean
}

const IMAGES = new Set(['.avif', '.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg'])
const EXTENSIONS: Record<string, string> = { yaml: 'yml', markdown: 'md' }
export const labelOf = (field: CmsField): string => field.label || field.name
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
export const isEmpty = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0)

export function parseEntry (text: string, extension: string): Record<string, unknown> | null {
  try {
    if (extension === '.json') return asData(JSON.parse(text))
    if (extension === '.yml' || extension === '.yaml') return asData(parse(text, { merge: true }))
    const matter = /^\uFEFF?(?:[ \t]*\r?\n)*---[ \t]*\r?\n((?:[\s\S]*?\r?\n)?)---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text)
    if (!matter) return { body: text }
    return { ...asData(parse(matter[1]!, { merge: true }) ?? {}), body: (matter[2] ?? '').trim() }
  } catch {
    return null
  }
}

const asData = (value: unknown): Record<string, unknown> => {
  if (!isObject(value)) throw new Error('not_an_object')
  return value
}

function titleOf (data: Record<string, unknown> | null, fields: CmsField[], identifier: string | undefined, fallback: string): string {
  for (const name of [identifier, 'title', 'name', 'titulo', 'nombre', fields.find(field => (field.widget ?? 'string') === 'string')?.name]) {
    const value = name ? data?.[name] : undefined
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return fallback
}

function walk (dir: string, extension: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    const path = join(dir, item.name)
    if (item.isDirectory()) return walk(path, extension)
    return item.name.endsWith(extension) ? [path] : []
  })
}

// Null when the project has no CMS or its configuration cannot be read.
export function readContent (root: string, markdownVideo = false): Content | null {
  let config: CmsConfig
  try { config = parse(readFileSync(join(root, FILES.cms), 'utf8')) as CmsConfig } catch { return null }
  if (!config || typeof config !== 'object') return null
  const entries: Entry[] = []
  const locales = config.i18n?.locales ?? []
  const add = (path: string, entry: Omit<Entry, 'file' | 'data' | 'title'>, identifier?: string) => {
    if (!existsSync(path)) return
    const data = parseEntry(readFileSync(path, 'utf8'), extname(path))
    entries.push({ ...entry, file: relative(root, path).replaceAll('\\', '/'), data, title: titleOf(data, entry.fields, identifier, entry.id) })
  }
  for (const collection of config.collections ?? []) {
    if (!collection || typeof collection !== 'object') continue
    const kind = collection.label_singular || collection.label || collection.name
    for (const file of collection.files ?? []) {
      add(join(root, file.file), { collection: collection.name, id: file.name, kind: file.label || file.name, fields: file.fields ?? [] })
    }
    if (!collection.folder) continue
    const extension = `.${collection.extension || (collection.format && EXTENSIONS[collection.format]) || (/^(json|yml|yaml)$/.test(collection.format ?? '') ? collection.format : 'md')}`
    // `multiple_root_folders`: `es/blog/`, `en/blog/`.
    for (const [dir, path, own] of [collection.folder, ...locales.map(locale => `${locale}/${collection.folder}`)].flatMap((folder, index) => { const dir = join(root, folder); return walk(dir, extension).map(path => [dir, path, index ? locales[index - 1] : undefined] as const) })) {
      let id = relative(dir, path).replaceAll('\\', '/').slice(0, -extension.length)
      // Translated entries are one entry in the CMS: `es/hola` and `hola.es` are «hola».
      const [first, ...rest] = id.split('/')
      if (rest.length && locales.includes(first!)) id = rest.join('/')
      const suffix = locales.find(locale => id.endsWith(`.${locale}`))
      if (suffix) id = id.slice(0, -suffix.length - 1)
      add(path, { collection: collection.name, id, kind, slug: basename(id), locale: own ?? (rest.length && locales.includes(first!) ? first : suffix), fields: collection.fields ?? [] }, collection.identifier_field)
    }
  }
  return { config, entries, markdownVideo }
}

// File of the repository behind an image value: the one that exists or, if none does, the one it
// should be. Null when it is not one of ours to check (another site, an alias of the bundler). The
// folders are those of the field, the file, the collection and the CMS, in that order.
export function imageFile (root: string, config: CmsConfig, entry: Entry, value: string, field?: CmsField): string | null {
  if (/^([a-z][a-z0-9+.-]*:|\/\/|[@~#])/i.test(value)) return null
  let path = value.split(/[?#]/)[0]!
  try { path = decodeURI(path) } catch {}
  const collection = config.collections?.find(item => item?.name === entry.collection)
  const candidates: string[] = []
  for (const level of [field, collection?.files?.find(item => item.name === entry.id), collection, config]) {
    if (level?.media_folder === undefined) continue
    const media = level.media_folder
    const shown = (level.public_folder ?? `/${media.replace(/^\//, '')}`).replace(/\/$/, '')
    // Without a slash in front, a folder of the collection hangs from the entry.
    const folder = level === config || media.startsWith('/') ? join(root, media) : join(root, dirname(entry.file), media)
    if (!shown) { if (!path.startsWith('/')) candidates.push(join(folder, path)) } else if (path.startsWith(`${shown}/`)) candidates.push(join(folder, path.slice(shown.length + 1)))
  }
  if (path.startsWith('/')) candidates.push(join(root, 'public', path), join(root, path))
  else candidates.push(resolve(root, dirname(entry.file), path))
  return candidates.find(file => existsSync(file)) ?? candidates[0]!
}

function bodyMedia (text: string, markdownVideo: boolean): Array<{ source: string, video: boolean, missingAlt: boolean }> {
  const markdown = [...text.matchAll(/!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|((?:[^)\s(>]|\([^()\n]*\))+))/g)].map(([, alt, angle, bare]) => {
    const source = (angle ?? bare)!
    return { source, video: markdownVideo && source.endsWith('.mp4'), missingAlt: !alt!.trim() }
  })
  const html = [...text.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)].map(([, source]) => ({ source: source!, video: false, missingAlt: true }))
  return [...markdown, ...html]
}

export function bodyHasImageWithoutAlt (content: Content, text: string): boolean {
  return bodyMedia(text, content.markdownVideo === true).some(({ video, missingAlt }) => !video && missingAlt)
}

// One file with every language: the fields hang from each locale.
function groupsOf (content: Content, entry: Entry): Array<{ data: Record<string, unknown>, locale?: string, prefix: string, tag: string }> {
  const { data } = entry
  if (!data) return []
  const locales = content.config.i18n?.locales ?? []
  const single = content.config.i18n?.structure === 'single_file' || locales.some(locale => isObject(data[locale]))
  return single ? locales.filter(locale => isObject(data[locale])).map(locale => ({ data: data[locale] as Record<string, unknown>, locale, prefix: `${locale}.`, tag: ` (${locale})` })) : [{ data, locale: entry.locale, prefix: '', tag: '' }]
}

export interface Broken {
  path: string
  // Null: it is about the entry, or about something the CMS does not have.
  label: string | null
  text: string
}

// What the rules of the package and of the project say of an entry: the same as the CMS before saving.
export function brokenRules (content: Content, entry: Entry, rules: CmsRule[]): Broken[] {
  const file = entry.slug === undefined ? entry.id : undefined
  const own = rules.filter(rule => applies(rule, entry.collection, file))
  return groupsOf(content, entry).flatMap(({ data, locale, prefix, tag }) => own.flatMap(rule =>
    Object.entries(messagesOf(rule, { data, collection: entry.collection, file, locale: locale ?? '_default', lang: 'es' })).map(([path, text]) => {
      const label = path ? labelAt(entry.fields, path) : null
      return { path: `${prefix}${path}`, label: label && `${label}${tag}`, text }
    })))
}

// Values that the fields of the CMS would not accept today, whatever the build thinks of them.
export function problems (root: string, content: Content, entry: Entry): Problem[] {
  const found: Problem[] = []
  if (!entry.data) return found
  const locales = content.config.i18n?.locales ?? []
  const media = (value: string, add: (kind: Problem['kind'], value: unknown) => void, field: CmsField, video = false) => {
    const file = imageFile(root, content.config, entry, value, field)
    if (!file) return
    if (!existsSync(file)) add(video ? 'video' : 'image', value)
    else if (!video && !IMAGES.has(extname(file).toLowerCase())) add('format', value)
  }
  const check = (field: CmsField, value: unknown, path: string, label: string): void => {
    const add = (kind: Problem['kind'], bad: unknown = value, detail?: string) => { found.push({ entry, path, label, kind, value: bad, ...(detail ? { detail } : {}) }) }
    const widget = field.widget ?? 'string'
    if (['hidden', 'compute', 'uuid'].includes(widget)) return
    if (isEmpty(value)) {
      if (field.required !== false && widget !== 'boolean') add('missing')
      return
    }
    switch (widget) {
      case 'string': case 'text': case 'code': case 'color':
        if (typeof value !== 'string') add('type')
        return
      case 'markdown': case 'richtext':
        if (typeof value !== 'string') add('type')
        else for (const { source, video } of bodyMedia(value, content.markdownVideo === true)) media(source, add, field, video)
        return
      case 'number': {
        const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
        if (!Number.isFinite(number)) add('number')
        else if ((typeof field.min === 'number' && number < field.min) || (typeof field.max === 'number' && number > field.max)) {
          add('range', value, [field.min === undefined ? '' : `desde ${field.min}`, field.max === undefined ? '' : `hasta ${field.max}`].filter(Boolean).join(' '))
        }
        return
      }
      case 'date': case 'datetime':
        // A time alone («18:30») is valid in fields without a date.
        if (!(value instanceof Date) && !/^\d{1,2}:\d{2}/.test(String(value)) && Number.isNaN(Date.parse(String(value)))) add('date')
        return
      case 'image':
        for (const source of Array.isArray(value) ? value : [value]) if (typeof source === 'string') media(source, add, field)
        return
      case 'select': {
        const options = (field.options ?? []).map(option => isObject(option) ? { label: String(option.label), value: option.value } : { label: String(option), value: option as unknown })
        for (const item of Array.isArray(value) ? value : [value]) {
          if (options.length && !options.some(option => String(option.value) === String(item))) { add('option', item, options.map(option => option.label).join(', ')); return }
        }
        return
      }
      case 'object':
        if (isObject(value)) for (const child of field.fields ?? []) check(child, value[child.name], `${path}.${child.name}`, `${label} › ${labelOf(child)}`)
        return
      case 'list':
        if (!Array.isArray(value)) return
        value.forEach((item, index) => {
          const at = `${label} ${index + 1}`
          const type = field.types?.find(candidate => isObject(item) && item[field.typeKey ?? 'type'] === candidate.name)
          const children = field.fields ?? type?.fields
          if (field.field) check(field.field, item, `${path}.${index}`, at)
          else if (children && isObject(item)) for (const child of children) check(child, item[child.name], `${path}.${index}.${child.name}`, `${at} › ${labelOf(child)}`)
        })
    }
  }
  for (const { data, prefix, tag } of groupsOf(content, entry)) for (const field of entry.fields) check(field, data[field.name], `${prefix}${field.name}`, `${labelOf(field)}${tag}`)
  // A translation only has the translated fields: what it lacks is not a mistake.
  return locales.length > 1 ? found.filter(problem => problem.kind !== 'missing') : found
}

// Label of a data path (`resenas.0.foto` → «Reseñas 1 › Foto»), or null if the CMS does not have the field.
export function labelAt (fields: CmsField[], path: string): string | null {
  const labels: string[] = []
  let level: CmsField[] | undefined = fields
  let current: CmsField | undefined
  for (const part of path.split('.')) {
    if (/^\d+$/.test(part) && current) {
      labels[labels.length - 1] += ` ${Number(part) + 1}`
      if (current.field) { level = undefined; current = current.field }
      continue
    }
    current = level?.find(field => field.name === part)
    if (!current) return labels.length ? labels.join(' › ') : null
    labels.push(labelOf(current))
    level = current.fields ?? current.types?.flatMap(type => type.fields ?? [])
  }
  return labels.join(' › ')
}

export function valueAt (data: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => isObject(value) ? value[key] : Array.isArray(value) ? value[Number(key)] : undefined, data)
}

// Every text of the entry with its path, to find where a link or an image is.
export function texts (value: unknown, path = ''): Array<{ path: string, text: string }> {
  if (typeof value === 'string') return [{ path, text: value }]
  if (Array.isArray(value)) return value.flatMap((item, index) => texts(item, path ? `${path}.${index}` : String(index)))
  if (isObject(value)) return Object.entries(value).flatMap(([key, item]) => texts(item, path ? `${path}.${key}` : key))
  return []
}

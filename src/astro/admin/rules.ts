// Rules about several fields of an entry, with what to tell whoever edits. One definition for both
// ends: the CMS runs them before saving (validators.ts) and `solea deploy` on what is published
// (src/cli/publish/), which also covers what the CMS does not check: bulk edits, re-saves and
// commits by hand. Runs in the browser: nothing of Node here.

// A field of `public/admin/config.yml`.
export interface CmsField {
  name: string
  label?: string
  widget?: string
  required?: boolean
  readonly?: boolean
  multiple?: boolean
  fields?: CmsField[]
  field?: CmsField
  types?: CmsField[]
  typeKey?: string
  options?: Array<string | number | { label: string, value: unknown }>
  min?: number
  max?: number
  media_folder?: string
  public_folder?: string
}

export type Lang = 'es' | 'en'

export interface CmsEntry {
  // As saved, without the fields a condition hides. A list or an optional field may be missing. A
  // file just added is a `blob:` address in the CMS. The text of a Markdown file is `body`.
  data: Record<string, any>
  collection: string
  // In a collection of files, the name of the file.
  file?: string
  locale: string
  // Language of whoever reads the message; always `es` when publishing.
  lang: Lang
}

// Path of the field (`precio`, `sesiones.0.fin`) and its message; a text alone is about the whole
// entry; anything else, that it is fine.
export type CmsResult = Record<string, string | undefined> | string | null | undefined | void

// A rule of the project: `src/cms.ts` exports a list of them (docs/cms.md).
export interface CmsRule {
  // Without collection, all of them; with `file` and no collection, none.
  collection?: string
  file?: string
  // Does not stop saving: it is told once published. For whatever would not stop the build.
  warn?: boolean
  check: (entry: CmsEntry) => CmsResult
}

export const applies = (rule: Pick<CmsRule, 'collection' | 'file'>, collection: string, file?: string): boolean =>
  rule.collection ? rule.collection === collection && (!rule.file || rule.file === file) : !rule.file

// Said once: publishing runs every rule on every entry.
const failed = new WeakSet<CmsRule>()

// What a rule says, whatever it returns. One that fails says nothing: it must not stop anyone.
export function messagesOf (rule: CmsRule, entry: CmsEntry): Record<string, string> {
  try {
    const result: unknown = rule.check(entry)
    if (typeof result === 'string') return result.trim() ? { '': result } : {}
    if (typeof result !== 'object' || result === null || Array.isArray(result)) return {}
    // Not supported: waiting for a network that does not answer would stop saving.
    if (result instanceof Promise) { result.catch(() => {}); throw new Error('a rule cannot be async') }
    return Object.fromEntries(Object.entries(result).filter((item): item is [string, string] => typeof item[1] === 'string' && item[1].trim() !== ''))
  } catch (error) {
    if (!failed.has(rule)) console.error('sansolea: a rule of the CMS has failed and is left out', error)
    failed.add(rule)
    return {}
  }
}

// ---- Dates in order ---------------------------------------------------------

const DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?) ?(Z|[+-]\d{2}:?\d{2})?)?$/
const HOURS = 3_600_000

// A date without an hour is the whole day: it is not before an hour of that day. Any other format
// (`05/01/2026`, an hour alone) is not compared.
export function isBefore (end: unknown, start: unknown): boolean {
  const read = (value: unknown) => DATE.exec(value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().replace('T00:00:00.000Z', '') : typeof value === 'string' ? value.trim() : '')
  const [to, from] = [read(end), read(start)]
  if (!to || !from) return false
  if (!to[2] || !from[2]) return to[1]! < from[1]!
  const time = (date: RegExpExecArray) => Date.parse(`${date[1]}T${date[2]}${(date[3] ?? 'Z').replace(/^(...)(\d\d)$/, '$1:$2')}`)
  // Only one says its zone: the other may be up to 14 hours away.
  return time(to) < time(from) - (Boolean(to[3]) === Boolean(from[3]) ? 0 : 14 * HOURS)
}

// Names a project gives to the dates of the structured data. No accents, capitals or separators.
export const DATE_FIELDS = {
  datePublished: ['date', 'fecha', 'published', 'publicado', 'pubDate'],
  dateModified: ['updated', 'actualizado', 'modified', 'lastmod'],
  startDate: ['start', 'inicio', 'start_date', 'fecha_inicio', 'date', 'fecha'],
  endDate: ['end', 'fin', 'end_date', 'fecha_fin']
}
export const plainName = (name: string): string => name.normalize('NFD').replace(/[\u0300-\u036f_-]/g, '').toLowerCase()

export interface DatePair {
  collection: string
  file?: string
  // Lists and objects that hold both fields: `agenda.sesiones`.
  within: string[]
  start: string
  end: string
  of: 'published' | 'start'
}

interface Collections {
  collections?: Array<{ name: string, fields?: CmsField[], files?: Array<{ name: string, fields?: CmsField[] }> }>
}

// Pairs of dates of `config.yml` that have an order. Only fields that a person can change in the CMS: an error
// in one they do not see would leave the entry without a way to be saved.
export function datePairs (config: Collections | null | undefined): DatePair[] {
  const pairs: DatePair[] = []
  const visit = (fields: CmsField[], at: Pick<DatePair, 'collection' | 'file'>, within: string[]): void => {
    const dates = fields.filter(field => ['date', 'datetime'].includes(field.widget ?? '') && !field.readonly)
    const find = (names: string[]) => names.map(name => dates.find(field => plainName(field.name) === plainName(name))).find(Boolean)
    for (const [last, first, of] of [['dateModified', 'datePublished', 'published'], ['endDate', 'startDate', 'start']] as const) {
      const [end, start] = [find(DATE_FIELDS[last]), find(DATE_FIELDS[first])]
      if (end && start) pairs.push({ ...at, within, start: start.name, end: end.name, of })
    }
    for (const field of fields) if (!field.readonly) for (const inner of [field.fields, ...(field.types ?? []).map(type => type.fields)]) if (inner) visit(inner, at, [...within, field.name])
  }
  if (!Array.isArray(config?.collections)) return pairs
  for (const collection of config.collections) {
    if (!collection) continue
    visit(collection.fields ?? [], { collection: collection.name }, [])
    for (const file of collection.files ?? []) visit(file.fields ?? [], { collection: collection.name, file: file.name }, [])
  }
  // Two types of a list may have the same dates.
  return [...new Map(pairs.map(pair => [JSON.stringify(pair), pair])).values()]
}

const TEXTS = {
  es: { published: 'la fecha de publicación', start: 'la fecha de inicio', before: (what: string, when: string) => `Es anterior a ${what} (${when}). Cambia una de las dos.` },
  en: { published: 'the publication date', start: 'the start date', before: (what: string, when: string) => `It is before ${what} (${when}). Change one of the two.` }
}

const shown = (value: unknown, lang: Lang): string => {
  const [, day = '', hour] = DATE.exec(value instanceof Date ? value.toISOString().replace('T00:00:00.000Z', '') : String(value).trim()) ?? []
  return `${lang === 'es' ? day.split('-').reverse().join('/') : day}${hour ? ` ${hour.slice(0, 5)}` : ''}`
}

const dateRule = ({ within, start, end, of, ...at }: DatePair): CmsRule => ({
  ...at,
  check ({ data, lang }) {
    const errors: Record<string, string> = {}
    const visit = (value: any, [next, ...rest]: string[], path: string[]): void => {
      if (Array.isArray(value)) value.forEach((item, index) => visit(item, next === undefined ? [] : [next, ...rest], [...path, String(index)]))
      else if (typeof value !== 'object' || value === null) return
      else if (next !== undefined) visit(value[next], rest, [...path, next])
      else if (isBefore(value[end], value[start])) errors[[...path, end].join('.')] = TEXTS[lang].before(TEXTS[lang][of], shown(value[start], lang))
    }
    visit(data, within, [])
    return errors
  }
})

// Those of the package, only for the collections that need them.
export const ownRules = (pairs: DatePair[]): CmsRule[] => pairs.map(dateRule)

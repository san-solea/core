import type { AuditIssue } from '../../astro/seo/audit.ts'
import type { Fault, PublishIssue } from '../../server/publish/store.ts'
import { DATE_FIELDS, datePairs, ownRules, plainName } from '../../astro/admin/rules.ts'
import type { CmsRule } from '../../astro/admin/rules.ts'
import { bodyHasImageWithoutAlt, brokenRules, isEmpty, labelAt, labelOf, problems, texts, valueAt } from './content.ts'
import type { Content, Entry, Problem } from './content.ts'

// Turns what a build says (Astro's output, the SEO audit) into what a person who edits in the CMS
// needs: which entry, which field, what happens and what to do. Whatever cannot be put in those
// terms is not theirs to fix and goes to whoever maintains the site.

export interface Input {
  root: string
  content: Content | null
  // Findings of the SEO audit; empty if the build did not get that far.
  audit: AuditIssue[]
  // Files this publication changes, or null if unknown.
  changed: string[] | null
  // Rules of the project (`src/cms.ts`).
  rules?: CmsRule[]
}

export interface Explanation {
  fault: Fault | null
  issues: PublishIssue[]
}

const show = (value: unknown): string => {
  const text = typeof value === 'string' ? value : value instanceof Date ? value.toISOString().slice(0, 10) : JSON.stringify(value) ?? ''
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}
const fileName = (path: string): string => { const name = path.split(/[?#]/)[0]!.split('/').pop() || path; try { return decodeURIComponent(name) } catch { return name } }

type Text = Pick<PublishIssue, 'text' | 'fix' | 'minor'>

export function describe (problem: Pick<Problem, 'kind' | 'value' | 'detail'>): Text {
  const value = show(problem.value)
  switch (problem.kind) {
    case 'missing': return { text: 'Está vacío y es obligatorio.', fix: 'Rellénalo.' }
    case 'date': return { text: `«${value}» no es una fecha válida.`, fix: 'Elige la fecha en el calendario del campo.' }
    case 'number': return { text: `«${value}» no es un número.`, fix: 'Escribe solo el número, sin símbolos ni letras.' }
    case 'range': return { text: `${value} no está permitido: tiene que ser un número ${problem.detail ?? 'dentro de los límites'}.`, fix: 'Cámbialo.' }
    case 'option': return { text: `«${value}» no es una de las opciones.`, fix: `Elige una de la lista${problem.detail ? ` (${problem.detail})` : ''}.` }
    case 'image': return { text: `La imagen «${fileName(value)}» no existe: puede que se haya borrado o cambiado de nombre.`, fix: 'Vuelve a subirla o elige otra.' }
    case 'video': return { text: `El vídeo «${fileName(value)}» no existe: puede que se haya borrado o cambiado de nombre.`, fix: 'Vuelve a subirlo o elige otro.' }
    case 'format': return { text: `«${fileName(value)}» no tiene un formato de imagen que admita la web.`, fix: 'Súbela en JPG, PNG o WebP.' }
    case 'type': return { text: `«${value}» no es un valor válido para este campo.`, fix: 'Bórralo y escríbelo de nuevo.' }
  }
}

// ---- From the site to the entry ---------------------------------------------

// Page of a folder entry: its address ends in the slug, and the collection, its folder or its
// `preview_path` is before it (`/blog/hola/`), unless there is nothing before (`/hola/`) and only
// one entry has that slug. Without a clear one, nobody is blamed.
export function entryOf (content: Content | null, page: string): Entry | null {
  let segments: string[]
  try { segments = decodeURI(page).replace(/\.html$/, '').split('/').filter(Boolean) } catch { return null }
  const last = segments.at(-1)
  if (!content || !last) return null
  const candidates = content.entries.filter(entry => entry.slug === last)
  const before = segments.slice(0, -1).filter(segment => !content.config.i18n?.locales?.includes(segment))
  if (candidates.length <= 1 && !before.length) return candidates[0] ?? null
  const near = candidates.filter(entry => {
    const preview = content.config.collections?.find(collection => collection.name === entry.collection)?.preview_path ?? ''
    const names = [entry.collection, ...entry.file.split('/').slice(0, -1), ...preview.split('/')]
    return segments.slice(0, -1).some(segment => names.includes(segment))
  })
  const ids = new Set(near.map(entry => `${entry.collection}/${entry.id}`))
  if (ids.size !== 1) return null
  // Translations share the entry: the file of the page's language, if its folder tells.
  return near.find(entry => entry.file.split('/').some(part => part === segments[0])) ?? near[0]!
}

const at = (entry: Entry, field?: string | null): Partial<PublishIssue> => ({ collection: entry.collection, id: entry.id, kind: entry.kind, entry: entry.title, ...(field ? { field } : {}) })

// Candidates of the CMS for what the audit names; the first one the entry has.
const FIELDS: Record<string, string[]> = {
  ...DATE_FIELDS,
  title: ['seo_title', 'meta_title', 'title', 'titulo', 'name', 'nombre', 'headline'],
  description: ['seo_description', 'meta_description', 'description', 'descripcion', 'excerpt', 'extracto', 'resumen', 'summary'],
  image: ['image', 'imagen', 'foto', 'photo', 'cover', 'portada', 'thumbnail'],
  name: ['name', 'nombre', 'title', 'titulo'],
  headline: ['title', 'titulo', 'headline'],
  author: ['author', 'autor'],
  location: ['location', 'lugar', 'place', 'venue'],
  address: ['address', 'direccion'],
  offers: ['price', 'precio', 'offers', 'entradas'],
  price: ['price', 'precio'],
  availability: ['availability', 'disponibilidad', 'stock'],
  organizer: ['organizer', 'organizador'],
  performer: ['performer', 'artista', 'artist'],
  gtin: ['gtin', 'ean', 'barcode', 'codigo_barras'],
  sku: ['sku', 'reference', 'referencia'],
  brand: ['brand', 'marca'],
  duration: ['duration', 'duracion'],
  telephone: ['phone', 'telephone', 'telefono'],
  priceRange: ['price_range', 'priceRange', 'precios'],
  thumbnailUrl: ['thumbnail', 'miniatura', 'image', 'imagen'],
  uploadDate: ['date', 'fecha']
}

function fieldFor (entry: Entry, key: string): { name: string, label: string } | null {
  for (const name of [...(FIELDS[key] ?? []), key]) {
    const field = entry.fields.find(candidate => plainName(candidate.name) === plainName(name))
    if (field) return { name: field.name, label: labelOf(field) }
  }
  return null
}

const body = (entry: Entry) => entry.fields.find(field => ['markdown', 'richtext'].includes(field.widget ?? ''))

// Entry and field that contain a text (a link, an image), first in the entry of the page.
function holder (content: Content | null, first: Entry | null, needle: string): { entry: Entry, field: string | null } | null {
  if (!content || !needle) return null
  const boundary = /[\w\-/]/
  const has = (text: string) => {
    for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + 1)) {
      // `/hola` is not in `/hola-mundo`, nor in `/blog/hola`.
      if (!boundary.test(text[index + needle.length] ?? '') && !/[\w-]/.test(text[index - 1] ?? '')) return true
    }
    return false
  }
  for (const entry of [...(first ? [first] : []), ...content.entries.filter(candidate => candidate !== first)]) {
    const found = texts(entry.data).find(({ path, text }) => labelAt(entry.fields, path) && has(text))
    if (found) return { entry, field: labelAt(entry.fields, found.path) }
  }
  return null
}

// ---- What the audit found ---------------------------------------------------

const pageName = (page: string): string => page === '/' ? 'la portada' : `la página ${page}`

// Null: not something that can be changed from the CMS.
function fromAudit (issue: AuditIssue, content: Content | null): PublishIssue | null {
  const entry = entryOf(content, issue.page)
  const make = (target: Entry | null, field: string | null | undefined, text: Text): PublishIssue => ({ level: issue.level, ...(target ? at(target, field) : { page: issue.page }), ...text })
  const length = /de (\d+) caracteres/.exec(issue.text)?.[1]
  const other = / que (\S+)$/.exec(issue.text)?.[1]
  switch (issue.code) {
    case 'link':
    case 'anchor': {
      const target = issue.target ?? ''
      const from = holder(content, entry, target)
      const text = issue.code === 'link'
        ? `Hay un enlace a «${target}», una página que no existe en la web.`
        : `Hay un enlace a «${target}», un apartado que no existe en esa página.`
      if (from) return make(from.entry, from.field, { text, fix: 'Corrige el enlace o quítalo.' })
      // Written in a template: usually to an entry that has just been deleted or renamed.
      return { level: issue.level, page: issue.page, text: `En ${pageName(issue.page)} hay un enlace a «${target}», que no existe en la web.`, fix: 'Si acabas de borrar esa entrada o de cambiarle la dirección, recupérala. Si no, avisa a quien mantiene la web.' }
    }
    case 'title': case 'title-long': case 'title-repeated': case 'description': case 'description-long': case 'description-short': case 'description-repeated': {
      if (!entry) return null
      const field = fieldFor(entry, issue.code.startsWith('title') ? 'title' : 'description')
      if (!field) return null
      const what = issue.code.startsWith('title') ? 'título' : 'descripción'
      const texts: Record<string, Text> = {
        title: { text: 'La página se queda sin título en Google.', fix: 'Escribe uno de hasta 70 caracteres.' },
        'title-long': { text: `En Google el título queda en ${length} caracteres y se corta a partir de 70.`, fix: 'Acórtalo.' },
        'title-repeated': { text: `Otra página (${other}) tiene el mismo título y Google puede confundirlas.`, fix: 'Cambia uno de los dos.' },
        description: { text: 'La página se queda sin descripción en Google.', fix: 'Escribe una de entre 70 y 160 caracteres.' },
        'description-long': { text: `La descripción tiene ${length} caracteres y Google la corta a partir de 160.`, fix: 'Acórtala.' },
        'description-short': { text: `La descripción tiene ${length} caracteres: es demasiado corta para Google.`, fix: 'Amplíala hasta tener entre 70 y 160.' },
        'description-repeated': { text: `Otra página (${other}) tiene la misma ${what}.`, fix: 'Cambia una de las dos.' }
      }
      return make(entry, field.label, texts[issue.code]!)
    }
    case 'h1-many': {
      const field = entry && body(entry)
      return field ? make(entry, labelOf(field), { text: 'Hay un título principal dentro del texto, y la página ya tiene el suyo.', fix: 'Cámbialo a «Encabezado 2».' }) : null
    }
    case 'alt': {
      const field = entry && body(entry)
      if (!content || !field || !bodyHasImageWithoutAlt(content, String(entry.data?.[field.name] ?? ''))) return null
      return make(entry, labelOf(field), { text: 'Hay imágenes sin texto alternativo: Google y quien no ve la pantalla no saben qué muestran.', fix: 'Pulsa la imagen y describe en una frase lo que se ve.' })
    }
    case 'schema': {
      const key = issue.key?.split('.').pop() ?? ''
      const field = entry && fieldFor(entry, key)
      if (!field) return null
      if (/falta|exige|recomienda/.test(issue.text)) {
        // With a value in the CMS the gap is in the template.
        if (!isEmpty(entry.data?.[field.name])) return null
        return make(entry, field.label, issue.level === 'error'
          ? { text: 'Está vacío y Google lo exige para mostrar esta página con detalle en los resultados.', fix: 'Rellénalo.' }
          : { text: 'Está vacío. Google lo recomienda para mostrar mejor esta página en los resultados.', fix: 'Rellénalo si lo tienes.', minor: true })
      }
      if (/no es una fecha|anterior a|ya ha pasado/.test(issue.text)) return make(entry, field.label, { text: 'La fecha no es válida o no cuadra con las demás.', fix: 'Revísala.' })
      if (/no es un (número|precio)|es negativo/.test(issue.text)) return make(entry, field.label, { text: `«${show(entry.data?.[field.name])}» no vale como precio o número para Google.`, fix: 'Escribe solo el número, sin símbolos.' })
      return null
    }
    default:
      return null
  }
}

function unique (issues: PublishIssue[]): PublishIssue[] {
  const seen = new Set<string>()
  return issues.filter(issue => {
    const key = [issue.collection, issue.id, issue.field, issue.page, issue.text].join('|')
    return !seen.has(key) && seen.add(key)
  })
}

// What this publication changes first, and enough of the rest to act on it.
const LIMIT = 30
function finish (issues: PublishIssue[], input: Input): PublishIssue[] {
  const files = new Map(input.content?.entries.map(entry => [`${entry.collection}/${entry.id}`, entry.file]))
  const own = (issue: PublishIssue) => Boolean(input.changed?.includes(files.get(`${issue.collection}/${issue.id}`) ?? ''))
  return unique(issues)
    .map(issue => own(issue) ? { ...issue, own: true } : issue)
    .toSorted((a, b) => Number(b.level === 'error') - Number(a.level === 'error') || Number(b.own ?? false) - Number(a.own ?? false))
    .slice(0, LIMIT)
}

const fromProblem = (problem: Problem, level: PublishIssue['level']): PublishIssue => ({ level, ...at(problem.entry, problem.label), ...describe(problem) })
const isMediaProblem = ({ kind }: Problem): boolean => kind === 'image' || kind === 'format' || kind === 'video'

const rulesOf = ({ content, rules = [] }: Input): CmsRule[] => [...ownRules(datePairs(content?.config)), ...rules]

// What breaks a rule, in the same words the CMS uses before saving.
function fromRules (input: Input, level: PublishIssue['level'], only?: (entry: Entry) => boolean): PublishIssue[] {
  const { content } = input
  if (!content) return []
  const rules = rulesOf(input)
  // What only warns has not stopped anything.
  const stops = level === 'error' ? rules.filter(rule => !rule.warn) : rules
  return content.entries.filter(entry => only?.(entry) ?? true).flatMap(entry => brokenRules(content, entry, stops).map(({ label, text }) => ({ level, ...at(entry, label), text, fix: '' })))
}

// Of a build that went well: nothing here stops the publication.
export function explainWarnings (input: Input): Explanation {
  const { root, content } = input
  const media = content ? content.entries.flatMap(entry => problems(root, content, entry)).filter(isMediaProblem) : []
  const broken = fromRules(input, 'warning')
  // The audit sees the same dates on the page, without knowing which is the other one.
  const told = (issue: PublishIssue) => broken.some(other => other.text.startsWith('Es anterior a ') && other.collection === issue.collection && other.id === issue.id && other.field?.startsWith(issue.field ?? ' '))
  const audited = input.audit.flatMap(issue => { const found = fromAudit(issue, content); return !found || (issue.code === 'schema' && /es anterior a/.test(issue.text) && told(found)) ? [] : found })
  return {
    fault: null,
    issues: finish([...media.map(problem => fromProblem(problem, 'warning')), ...broken, ...audited].map(issue => ({ ...issue, level: 'warning' as const })), input)
  }
}

// ---- What stopped the build -------------------------------------------------

// eslint-disable-next-line no-control-regex
export const plain = (output: string): string => output.replace(/\u001B\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n')

interface SchemaError { id: string, collection: string, file: string, fields: Array<{ path: string, message: string }> }

// `[InvalidContentEntryDataError] blog → hola data does not match collection schema.` and one
// `  date**: **date: Expected type …` per field (Astro 7; Astro 5 and 6 print `**date**: …`).
export function schemaErrors (output: string): SchemaError[] {
  const text = plain(output)
  return [...text.matchAll(/^.*?(\S+) → (.+?)\*{0,2} data does not match collection schema\.?.*\n([\s\S]*?)(?=\n.*? data does not match collection schema|\n\s*Stack trace:|$(?![\s\S]))/gm)].map(match => {
    const [fields = '', rest = ''] = match[3]!.split(/^\s*Hint:/m)
    return {
      collection: match[1]!.replaceAll('*', ''),
      id: match[2]!.replaceAll('*', ''),
      file: /Location:\s*\n\s*(\S.*?)(?::\d+:\d+)?\s*$/m.exec(rest || match[3]!)?.[1]?.replaceAll('\\', '/') ?? '',
      fields: fields.split('\n').flatMap(line => {
        const found = /^\s*\**([^\s*:]+)\**\s*:\s*\**\s*(.*)$/.exec(line)
        return found ? [{ path: found[1]!, message: found[2]!.replaceAll('*', '') }] : []
      })
    }
  })
}

function fromSchema (error: SchemaError, input: Input): PublishIssue[] {
  const { root, content } = input
  const entry = content?.entries.find(candidate => error.file.endsWith(`/${candidate.file}`)) ??
    content?.entries.find(candidate => candidate.collection === error.collection && (candidate.id === error.id || candidate.slug === error.id))
  if (!content || !entry) return []
  const known = problems(root, content, entry)
  const broken = brokenRules(content, entry, rulesOf(input).filter(rule => !rule.warn))
  return error.fields.flatMap(({ path, message }) => {
    const label = labelAt(entry.fields, path)
    // Not in the CMS: the person has nowhere to write it.
    if (!label) return []
    const own = known.filter(problem => problem.path === path || problem.path.startsWith(`${path}.`))
    if (own.length) return own.map(problem => fromProblem(problem, 'error'))
    // The schema of the project says the same as one of its rules.
    const rule = broken.find(item => item.path === path)
    if (rule) return [{ level: 'error' as const, ...at(entry, label), text: rule.text, fix: '' }]
    const value = valueAt(entry.data, path)
    const kind: Problem['kind'] = isEmpty(value) ? 'missing' : /image/i.test(message) ? 'image' : /date/i.test(message) ? 'date' : /number/i.test(message) ? 'number' : 'type'
    return [{ level: 'error' as const, ...at(entry, label), ...describe({ kind, value }) }]
  })
}

// Media a failed build names (`Could not find requested image …`, metadata, unsupported format).
function fromMedia (output: string, { root, content }: Input): PublishIssue[] {
  if (!content) return []
  const lines = plain(output).split('\n').filter(line => !/^\s+at |node_modules/.test(line) && /could not|cannot|not found|unsupported|no such|unable|invalid|fail|does it exist|no existe|falta/i.test(line))
  const names = new Set(lines.flatMap(line => [...line.matchAll(/[^\s"'`«»()<>]+\.(?:avif|webp|png|jpe?g|gif|svg|heic|heif|tiff?|bmp|ico|pdf|mp4)\b/gi)].map(match => fileName(match[0]))))
  return [...names].flatMap(name => content.entries.flatMap(entry => {
    const known = problems(root, content, entry).filter(problem => isMediaProblem(problem) && fileName(String(problem.value)) === name)
    if (known.length) return known.map(problem => fromProblem(problem, 'error'))
    // An MP4 in the entry may be a valid video embed. Its name alone does not identify a bad image.
    if (content.markdownVideo && /\.mp4$/i.test(name)) return []
    // It is there, but the build cannot use it.
    const used = texts(entry.data).find(({ path, text }) => text.includes(name) && labelAt(entry.fields, path))
    return used ? [{ level: 'error' as const, ...at(entry, labelAt(entry.fields, used.path)), text: `La web no puede usar la imagen «${name}»: el archivo está dañado o su formato no se admite.`, fix: 'Súbela otra vez en JPG, PNG o WebP.' }] : []
  }))
}

// A date of `schedule` that cannot be read (astro/schedule.ts).
function fromDates (output: string, { content }: Input): PublishIssue[] {
  return [...plain(output).matchAll(/sansolea: (\S+): no se entiende la fecha de «([^»]+)»/g)].flatMap(([, file, field]) => {
    const entry = content?.entries.find(candidate => candidate.file === file)
    return entry ? [{ level: 'error' as const, ...at(entry, labelAt(entry.fields, field!)), text: 'No se entiende la fecha.', fix: 'Elígela otra vez en el calendario.' }] : []
  })
}

const BREAKS_WITH_DATA = /\b(TypeError|RangeError)\b|Cannot read propert|is not (a function|iterable)|Invalid (time value|date)/

export function explainFailure (output: string, input: Input): Explanation {
  const { root, content, changed } = input
  let issues = [...schemaErrors(output).flatMap(error => fromSchema(error, input)), ...fromMedia(output, input), ...fromDates(output, input)]
  // `seo.audit: 'error'` in the project: the audit is what stops it.
  if (!issues.length && /\d+ errores de SEO/.test(output)) issues = input.audit.filter(issue => issue.level === 'error').flatMap(issue => fromAudit(issue, content) ?? [])
  // A template that breaks with the data (`undefined.map`): the field this publication left wrong.
  // Not for types, network or anything else that the content does not cause.
  if (!issues.length && content && changed && BREAKS_WITH_DATA.test(plain(output))) {
    issues = content.entries.filter(entry => changed.includes(entry.file)).flatMap(entry => problems(root, content, entry)).map(problem => fromProblem(problem, 'error'))
    if (!issues.length) issues = fromRules(input, 'error', entry => changed.includes(entry.file))
  }
  return issues.length ? { fault: 'content', issues: finish(issues, input) } : { fault: 'system', issues: [] }
}

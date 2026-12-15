// One-off import of a legacy Google Sheets tab (exported as CSV) into the forms
// database, so the history shows in the CMS «Formularios» panel. It only writes
// SQL: apply it with `wrangler d1 execute <db> --remote --file <out>`.
//   node forms/scripts/import-sheet.js --csv tab.csv --form form-contacto --out import.sql [--tz Europe/Madrid]
// Rows are INSERT OR IGNORE keyed by the legacy `_submission_id` (or a stable id
// derived from form, timestamp and row text), so repeating it at cutover only
// adds the new rows. No jobs are created: nothing is sent, nothing is retried.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { formKey } from '../manifest.ts'
import type { ParsedSubmission } from '../../types.ts'

export const IMPORT_REASON = 'imported:sheets'
export const ESTIMATED_REASON = 'timestamp:estimated'
const DROP = new Set(['CC', 'URL', 'User Agent', 'IP', '_submission_id', 'Timestamp'])

export function parseCsv (text: string) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell); cell = ''
      rows.push(row); row = []
    } else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows.filter(r => r.some(value => value.trim()))
}

// "2025-12-16 3:53:17" (CSV export) or a serial day number such as
// 45849.5445 (XLSX export), both wall time in the sheet's time zone -> epoch ms.
export function sheetTime (text: string | number, timeZone: string) {
  const value = String(text).trim()
  let wall
  if (/^\d+(\.\d+)?$/.test(value)) {
    // Serial days since 1899-12-30, rounded to the second like Sheets shows it.
    wall = Math.round((Number(value) * 86400000 + Date.UTC(1899, 11, 30)) / 1000) * 1000
  } else {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2}):(\d{2})$/.exec(value)
    if (!m) throw new Error(`bad_timestamp:${text}`)
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number)
    wall = Date.UTC(y, mo - 1, d, h, mi, s)
  }
  const offset = (at: number) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(at)).map(p => [p.type, Number(p.value)]))
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - at
  }
  let at = wall - offset(wall)
  at = wall - offset(at)
  return at
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const sql = (value: string) => `'${String(value).replace(/'/g, "''")}'`

type SheetInput = ({ csv: string, rows?: string[][] } | { csv?: string, rows: string[][] }) & {
  form: string
  timeZone: string
  pageDefault?: string
  fixedPage?: boolean
  dropValues?: string[]
}

interface ImportedSubmission {
  id: string
  key: string
  page: string
  digest: string
  fields: ParsedSubmission['fields']
  createdAt: number
  estimated?: boolean
}

export function convert ({ csv, rows, form, timeZone, pageDefault = '/', fixedPage = false, dropValues = [] }: SheetInput): ImportedSubmission[] {
  const [header, ...body] = (rows || parseCsv(csv!)).filter(row => row.some(value => String(value ?? '').trim()))
  if (!header) throw new Error('empty_sheet')
  const col = (name: string) => header.indexOf(name)
  const iTs = col('Timestamp')
  if (iTs < 0) throw new Error('missing_timestamp_column')
  const iUrl = col('URL')
  const iId = col('_submission_id')
  // A row may have lost its Timestamp (hand edits): it takes the nearest earlier row's
  // time (or the next one's for the first row) and says so in its reasons.
  const times = body.map(row => String(row[iTs] ?? '').trim() ? sheetTime(row[iTs], timeZone) : null)
  if (times.length && times.every(time => time === null)) throw new Error('bad_timestamp:')
  const out = []
  const seen = new Set<string>()
  for (const [index, row] of body.entries()) {
    const estimated = times[index] === null
    const createdAt = (estimated
      ? (times.slice(0, index).reverse().find(time => time !== null) ?? times.slice(index + 1).find(time => time !== null))
      : times[index])!
    let page = pageDefault
    let origin = ''
    try { if (iUrl >= 0 && row[iUrl]) origin = new URL(row[iUrl]).pathname } catch { /* keep the default */ }
    if (origin && !fixedPage) page = origin
    const fields = header.map<ParsedSubmission['fields'][number]>((name, i) => [name, String(row[i] ?? '').replace(/\r\n?/g, '\n')]).filter(([name, value]) => !DROP.has(name) && value.trim() !== '' && !dropValues.includes(value.trim()))
    // One panel entry for a retired form that lived on many pages: keep where it came from as a field.
    if (fixedPage && origin) fields.push(['Página de origen', origin])
    const key = formKey(page, form)
    const legacy = iId >= 0 ? String(row[iId] ?? '').trim() : ''
    const id = /^[A-Za-z0-9-]{16,64}$/.test(legacy) ? legacy : `legacy-${sha(`${form}\n${row.join('\u0001')}`).slice(0, 24)}`
    if (seen.has(id)) continue // duplicated id in the sheet: the first row wins
    seen.add(id)
    const digest = sha(JSON.stringify({ key, fields, files: [] }))
    out.push({ id, key, page, digest, fields, createdAt, ...(estimated ? { estimated: true } : {}) })
  }
  return out
}

export function toSql (items: ImportedSubmission[]) {
  return items.map(item =>
    `INSERT OR IGNORE INTO forms_submissions (id, form_key, page, digest, status, reasons, fields, files, created_at) VALUES (${sql(item.id)}, ${sql(item.key)}, ${sql(item.page)}, ${sql(item.digest)}, 'accepted', ${sql(JSON.stringify(item.estimated ? [IMPORT_REASON, ESTIMATED_REASON] : [IMPORT_REASON]))}, ${sql(JSON.stringify(item.fields))}, '[]', ${item.createdAt});`
  ).join('\n') + '\n'
}

function main (argv: string[]) {
  const args = Object.fromEntries(argv.map<[string, string] | null>((a, i) => a.startsWith('--') && !a.startsWith('--fixed') ? [a.slice(2), argv[i + 1]] : null).filter(Boolean) as [string, string][])
  if (!args.csv || !args.form || !args.out || !args.tz) throw new Error('usage: --csv FILE --form ID --tz ZONE --out FILE.sql [--page /] [--fixed-page] [--drop-values ❌]')
  const items = convert({ csv: readFileSync(args.csv, 'utf8'), form: args.form, timeZone: args.tz, pageDefault: args.page || '/', fixedPage: argv.includes('--fixed-page'), dropValues: args['drop-values'] ? args['drop-values'].split(',') : [] })
  writeFileSync(args.out, toSql(items), { mode: 0o600 })
  const times = items.map(i => i.createdAt)
  console.log(JSON.stringify({ form: args.form, rows: items.length, legacyIds: items.filter(i => !i.id.startsWith('legacy-')).length, from: times.length ? new Date(Math.min(...times)).toISOString() : null, to: times.length ? new Date(Math.max(...times)).toISOString() : null, keys: [...new Set(items.map(i => i.key))] }))
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main(process.argv.slice(2))

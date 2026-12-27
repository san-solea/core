import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cloudflare, CliError, FILES, LOCAL_D1 } from './project.ts'
import type { Project } from './project.ts'

// `solea import-forms`: what the forms of the previous site received, copied
// from its D1 (SanSoul's forms module, same tables) so it shows in the panel.
// - The old database is only read.
// - Nothing is sent again: notices (`forms_jobs`) are not copied.
// - Rows keep their id and `forms_imported` remembers the ones already copied: repeating it adds
//   the new ones and what was deleted here in between stays deleted.
// - File bytes stay behind (KV): names are kept, and the Drive link when there is one.

type Row = Record<string, string | number | null>
type Statement = { sql: string, params: Array<string | number | null> }

export const IMPORT_REASON = 'imported:d1'
const BATCH = 50

export interface History {
  submissions: Row[]
  drive: Row[]
  labels: Row[]
  annotations: Row[]
  tagged: Row[]
}

// The ids are read from the text of src/forms.ts, without running it.
const known = (declared: string[]): string => `${declared.length ? `hay: ${declared.join(', ')}` : "no hay ningún `id: '…'` escrito"}; si los crea una función, anótalos ahí en un comentario: // id: 'contacto'`

const formOf = (key: string): string => key.slice(key.lastIndexOf('#') + 1)

// `old=new` pairs. Every form of the old site has to end in one of the new one, or be kept on
// purpose with `old=old`: a form nobody declares would be a group of its own in the panel.
export function formMap (used: string[], declared: string[], pairs: string[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const pair of pairs) {
    const [from, to, ...rest] = pair.split('=')
    if (!from || !to || rest.length || !/^[A-Za-z0-9_-]{1,128}$/.test(to)) throw new CliError(`--form ${pair}: usa antiguo=nuevo`)
    if (!declared.includes(to) && to !== from) throw new CliError(`--form ${pair}: «${to}» no está en src/forms.ts (${known(declared)})`)
    map.set(from, to)
  }
  const missing = used.filter(id => !map.has(id) && !declared.includes(id))
  if (missing.length) throw new CliError(`formularios antiguos sin equivalente: ${missing.join(', ')}. Indica cada uno con --form antiguo=nuevo (antiguo=antiguo lo deja aparte). En src/forms.ts ${known(declared)}`)
  return new Map(used.map(id => [id, map.get(id) ?? id]))
}

// Only the submissions not copied before, with what hangs from them.
export function unseen (history: History, copied: Set<unknown>): History {
  const submissions = history.submissions.filter(row => !copied.has(row.id))
  const ids = new Set(submissions.map(row => row.id))
  const kept = (rows: Row[]): Row[] => rows.filter(row => ids.has(row.submission_id!))
  const tagged = kept(history.tagged)
  const annotations = kept(history.annotations)
  const used = new Set([...tagged, ...annotations].map(row => row.label_id))
  return { submissions, drive: kept(history.drive), labels: history.labels.filter(row => used.has(row.id!)), annotations, tagged }
}

export function statements (history: History, map: Map<string, string>, now: number): Statement[] {
  const insert = (table: string, row: Row): Statement => {
    const names = Object.keys(row)
    return { sql: `INSERT OR IGNORE INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, params: Object.values(row) }
  }
  return [
    ...history.submissions.map(row => {
      const id = formOf(String(row.form_key))
      const reasons = JSON.parse(String(row.reasons || '[]')) as string[]
      return insert('forms_submissions', {
        id: row.id,
        form_key: `${row.page}#${map.get(id) ?? id}`,
        page: row.page,
        digest: row.digest,
        status: row.status,
        reasons: JSON.stringify([...reasons.filter(reason => reason !== IMPORT_REASON), IMPORT_REASON]),
        fields: row.fields,
        files: row.files,
        created_at: row.created_at,
        files_purged_at: row.files === '[]' ? row.files_purged_at : row.files_purged_at ?? now
      })
    }),
    ...history.drive.map(row => insert('forms_drive_files', row)),
    ...history.labels.map(row => insert('forms_labels', row)),
    ...history.annotations.map(row => insert('forms_annotations', row)),
    ...history.tagged.map(row => insert('forms_submission_labels', row)),
    // Last: a copy cut halfway is repeated whole.
    ...history.submissions.map(row => insert('forms_imported', { submission_id: row.id! }))
  ]
}

export interface ImportOptions {
  from: string
  // Account of the old database (default: the project's).
  fromAccount?: string
  forms?: string[]
  apply?: boolean
  // Also what an earlier import already saw (and may have been deleted here since).
  all?: boolean
}

export async function importForms (project: Project, { from, fromAccount = project.account, forms = [], apply = false, all: again = false }: ImportOptions): Promise<void> {
  if (!/^[0-9a-f-]{36}$/.test(from ?? '')) throw new CliError('falta --from <ID de la D1 antigua>')
  if (!project.d1 || project.d1 === LOCAL_D1) throw new CliError('la D1 del proyecto aún no existe: ejecuta `solea provision --apply`')
  if (!/^[0-9a-f]{32}$/.test(fromAccount ?? '')) throw new CliError('--from-account no es un ID de cuenta de Cloudflare')
  if (from === project.d1) throw new CliError('--from es la D1 de este proyecto')
  const query = async (account: string, database: string, body: unknown) => await cloudflare<Array<{ results: Row[], meta?: { changes?: number } }>>(`/accounts/${account}/d1/database/${database}/query`, { method: 'POST', body })
  const read = async (sql: string, params: Statement['params'] = []): Promise<Row[]> => (await query(fromAccount, from, { sql, params }))[0]!.results
  const tables = new Set((await read("SELECT name FROM sqlite_master WHERE type = 'table'")).map(row => String(row.name)))
  if (!tables.has('forms_submissions')) throw new CliError('la D1 de --from no tiene formularios de SanSoul ni de Soleá (falta forms_submissions)')
  // By rowid: a long history does not fit in one answer.
  const all = async (table: string, columns: string): Promise<Row[]> => {
    if (!tables.has(table)) return []
    const rows: Row[] = []
    for (let last = 0; ;) {
      const page = await read(`SELECT rowid AS n_, ${columns} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 200`, [last])
      rows.push(...page.map(({ n_, ...row }) => { last = Number(n_); return row }))
      if (page.length < 200) return rows
    }
  }
  const history: History = {
    submissions: await all('forms_submissions', 'id, form_key, page, digest, status, reasons, fields, files, created_at, files_purged_at'),
    drive: (await all('forms_drive_files', 'submission_id, idx, drive_id, folder_id, link, verified_at')).filter(row => row.verified_at),
    labels: await all('forms_labels', 'id, name, color'),
    annotations: await all('forms_annotations', 'submission_id, note, label_id'),
    tagged: await all('forms_submission_labels', 'submission_id, label_id')
  }
  const used = [...new Set(history.submissions.map(row => formOf(String(row.form_key))))]
  const declared = [...readFileSync(join(project.root, FILES.forms), 'utf8').matchAll(/\bid:\s*['"]([A-Za-z0-9_-]+)['"]/g)].map(match => match[1]!)
  const map = formMap(used, declared, forms)

  const dates = history.submissions.map(row => Number(row.created_at)).sort((a, b) => a - b)
  const day = (time: number | undefined) => time === undefined ? '' : new Date(time).toISOString().slice(0, 10)
  console.log(`Histórico: ${history.submissions.length} envíos${dates.length ? ` (${day(dates[0])} a ${day(dates.at(-1))})` : ''}.`)
  for (const [old, id] of map) console.log(`  ${old} → ${id}: ${history.submissions.filter(row => formOf(String(row.form_key)) === old).length}`)
  const one = async (table: string, sql: string) => tables.has(table) ? Number((await read(sql))[0]?.n ?? 0) : 0
  const unsent = await one('forms_jobs', "SELECT COUNT(*) AS n FROM forms_jobs WHERE state <> 'sent' AND IFNULL(last_error, '') <> 'discarded'")
  if (unsent) console.log(`  ! ${unsent} aviso(s) sin entregar en la web antigua: no se copian; revísalos en su panel.`)
  const inDrive = new Set(history.drive.map(row => row.submission_id))
  const stranded = history.submissions.filter(row => row.files !== '[]' && !row.files_purged_at && !inDrive.has(row.id)).length
  if (stranded) console.log(`  ! ${stranded} envío(s) con adjuntos solo en la KV antigua: descárgalos de su panel antes de retirarla.`)
  const accounts = await one('mail_accounts', 'SELECT COUNT(*) AS n FROM mail_accounts') + await one('forms_grants', 'SELECT COUNT(*) AS n FROM forms_grants')
  if (accounts) console.log(`  ! ${accounts} cuenta(s) de correo conectadas en la web antigua: hay que volver a conectarlas en /admin/mail/ (se guardan cifradas con su propia clave).`)

  const own = async (sql: string): Promise<Row[]> => (await query(project.account, project.d1!, { sql }))[0]!.results
  if (!(await own("SELECT name FROM sqlite_master WHERE name = 'forms_imported'")).length) throw new CliError('a la D1 del proyecto le faltan migraciones: ejecuta `solea migrate` (o publica) y repite')
  const copied = new Set((await own('SELECT submission_id FROM forms_imported')).map(row => row.submission_id))
  const pending = again ? history : unseen(history, copied)
  const seen = history.submissions.length - pending.submissions.length
  if (seen) console.log(`  ${seen} ya copiados antes: quedan ${pending.submissions.length} (--all lo repasa todo; lo que se haya borrado aquí volvería).`)
  if (!apply) return console.log('Sin cambios; con --apply se copia.')

  const count = async () => Number((await own('SELECT COUNT(*) AS n FROM forms_submissions'))[0]?.n ?? 0)
  const before = await count()
  const list = statements(pending, map, Date.now())
  for (let index = 0; index < list.length; index += BATCH) {
    try {
      await query(project.account, project.d1, { batch: list.slice(index, index + BATCH) })
    } catch (error) {
      throw new CliError(`copia a medias (${index} de ${list.length} filas): repite la orden y sigue donde se quedó. ${(error as Error).message}`)
    }
  }
  const added = await count() - before
  console.log(`Copiados ${added} envíos nuevos.`)
}

import { ROLES, normalEmail } from '../server/access/people.ts'
import type { Role } from '../server/access/people.ts'
import { validAddress } from '../server/forms/mime.ts'
import { cloudflare, CliError, LOCAL_D1 } from './project.ts'
import type { Project } from './project.ts'

// Who enters /admin/ with Google or a code by mail. The list lives in the site's D1, never in the
// repository: it is personal data, and removing someone must take effect at once.

const ROLE_NAMES: Record<Role, string> = { editor: 'todo el panel', forms: 'solo formularios' }

type Row = Record<string, string | number | null>
type Query = (sql: string, params?: unknown[]) => Promise<{ results: Row[], meta?: { changes?: number } }>

export interface AccessOptions { role?: string, name?: string, query?: Query, now?: () => number }

export async function access (project: Project, action = 'list', emails: string[] = [], { role = 'editor', name = '', query, now = Date.now }: AccessOptions = {}): Promise<void> {
  if (!query && (!project.d1 || project.d1 === LOCAL_D1)) throw new CliError('la D1 del proyecto aún no existe: ejecuta `solea provision --apply`')
  const send: Query = query ?? (async (sql, params = []) => (await cloudflare<Array<{ results: Row[], meta?: { changes?: number } }>>(`/accounts/${project.account}/d1/database/${project.d1}/query`, { method: 'POST', body: { sql, params } }))[0]!)
  if (!['list', 'add', 'remove'].includes(action)) throw new CliError('usa `solea access list`, `solea access add <correo>` o `solea access remove <correo>`')
  const people = emails.map(normalEmail)
  if (action !== 'list' && (!people.length || !people.every(validAddress))) throw new CliError(`falta el correo o no es válido: solea access ${action} ana@ejemplo.com`)
  if (!(await send("SELECT name FROM sqlite_master WHERE name = 'admin_people'")).results.length) throw new CliError('a la D1 del proyecto le faltan migraciones: ejecuta `solea migrate` (o publica) y repite')

  if (action === 'add') {
    if (!ROLES.includes(role as Role)) throw new CliError(`--role es ${ROLES.join(' o ')}`)
    if (name && people.length > 1) throw new CliError('--name vale para una sola persona')
    for (const email of people) {
      await send("INSERT INTO admin_people (email, name, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO UPDATE SET role = excluded.role, name = CASE WHEN excluded.name = '' THEN name ELSE excluded.name END", [email, name, role, now()])
      console.log(`${email}: ${ROLE_NAMES[role as Role]}.`)
    }
    return
  }
  if (action === 'remove') {
    for (const email of people) {
      await send('DELETE FROM admin_sessions WHERE email = ?', [email])
      await send('DELETE FROM admin_codes WHERE email = ?', [email])
      const { meta } = await send('DELETE FROM admin_people WHERE email = ?', [email])
      console.log(meta?.changes ? `${email}: ya no entra, tampoco con la sesión que tuviera abierta.` : `${email}: no estaba.`)
    }
    return
  }
  const { results } = await send('SELECT p.email, p.name, p.role, COUNT(s.hash) AS sessions FROM admin_people p LEFT JOIN admin_sessions s ON s.email = p.email AND s.expires_at > ? GROUP BY p.email ORDER BY p.role, p.email', [now()])
  if (!results.length) return console.log('Nadie entra todavía sin GitHub. Añade a alguien con `solea access add <correo>`.')
  for (const row of results) console.log(`${row.email}${row.name ? ` (${row.name})` : ''}: ${ROLE_NAMES[row.role as Role]}, ${row.sessions} ${row.sessions === 1 ? 'sesión abierta' : 'sesiones abiertas'}.`)
}

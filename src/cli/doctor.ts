import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configOf, editable, panelOf } from '../astro/panel.ts'
import { warnMediaSizes } from '../astro/media.ts'
import { cloudflare, FILES, formRecipients, hasBinding, LOCAL_D1, PACKAGE_ROOT, PACKAGE_VERSION, run } from './project.ts'
import type { Project } from './project.ts'
import { planUpdate } from './template.ts'
import { compareVersions } from './upgrade.ts'

// `solea doctor`: what a site needs before it is handed over. It only reads. What cannot be looked
// at from here (no token, no network) is said, never taken for good.

export type State = 'ok' | 'missing' | 'unknown'
export interface Check { name: string, state: State, text: string }

export interface DoctorOptions {
  env?: Record<string, string | undefined>
  latest?: () => Promise<string>
  query?: (sql: string) => Promise<Array<Record<string, string | number | null>>>
  fetch?: typeof globalThis.fetch
  gh?: (args: string[]) => { status: number, stdout: string }
}

// The same mail that /admin/forms/ marks as needing a person: not the review queue, nor what was discarded.
const ATTENTION = `((j.state = 'failed' AND IFNULL(j.last_error, '') <> 'discarded')
  OR (j.state = 'held' AND IFNULL(j.last_error, '') NOT IN ('review', 'delivery_disabled')))`

const reason = (error: unknown): string => (error as Error).message.split('\n')[0]!.slice(0, 160)

export async function doctor (project: Project, options: DoctorOptions = {}): Promise<Check[]> {
  const { root } = project
  const env = options.env ?? process.env
  const get = options.fetch ?? globalThis.fetch
  const checks: Check[] = []
  const add = (name: string, state: State, text: string) => { checks.push({ name, state, text }) }
  const text = (file: string) => existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : ''
  const code = (file: string) => text(file).replace(/^\s*\/\/.*$/gm, '')
  const request = (url: string, init: RequestInit = {}) => get(url, { ...init, signal: AbortSignal.timeout(20_000) })
  const latest = options.latest ?? (async () => (await (await request('https://registry.npmjs.org/sansolea/latest')).json() as { version: string }).version)
  const query = options.query ?? (async (sql: string) => (await cloudflare<Array<{ results: Array<Record<string, string | number | null>> }>>(`/accounts/${project.account}/d1/database/${project.d1}/query`, { method: 'POST', body: { sql }, signal: AbortSignal.timeout(20_000) }))[0]!.results)
  const gh = options.gh ?? ((args: string[]) => run('gh', args, { capture: true, allowFail: true }))
  const forms = code(FILES.forms)
  const config = configOf(join(root, 'public'))
  const editing = editable(config)
  const d1 = Boolean(options.query) || Boolean(env.CLOUDFLARE_API_TOKEN && project.account && project.d1 && project.d1 !== LOCAL_D1)

  // Engine
  try {
    const last = await latest()
    if (PACKAGE_ROOT.startsWith(join(root, 'vendor'))) add('Motor', 'ok', `${PACKAGE_VERSION}, copiado en vendor/: se actualiza a mano`)
    else if (compareVersions(PACKAGE_VERSION, last) < 0) add('Motor', 'missing', `${PACKAGE_VERSION}; la última es la ${last}. Ejecuta: pnpm exec solea upgrade`)
    else add('Motor', 'ok', PACKAGE_VERSION)
  } catch (error) { add('Motor', 'unknown', `${PACKAGE_VERSION}; no se ha podido leer la última de npm (${reason(error)})`) }
  if (planUpdate(root).length) add('Workflow', 'missing', 'deploy.yml no es el del motor. Si nadie lo ha cambiado a propósito: pnpm exec solea update')
  else add('Workflow', 'ok', 'deploy.yml al día')

  // Panel
  try {
    const { notices } = await panelOf(root)
    if (notices.length) for (const notice of notices) add('Logo del panel', 'missing', notice)
    else add('Logo del panel', 'ok', 'icono propio, visible sobre claro y oscuro')
  } catch (error) { add('Logo del panel', 'unknown', reason(error)) }
  if (/\bpanel:\s*\{[^}]*\bcontact:\s*['"`][^'"`]+/.test(forms)) add('Ayuda', 'ok', 'dice a quién escribir')
  else add('Ayuda', 'missing', 'no dice a quién escribir. En src/forms.ts: panel: { contact: \'ayuda@…\' }')

  // Who gets in
  const relay = typeof config?.backend?.base_url === 'string' ? config.backend.base_url : ''
  if (/\baccess:\s*true\b/.test(forms)) {
    if (!d1) add('Acceso', 'unknown', 'entra quien esté en la lista. Mírala con CLOUDFLARE_API_TOKEN: pnpm exec solea access list')
    else {
      try {
        const people = Number((await query('SELECT COUNT(*) AS n FROM admin_people'))[0]?.n ?? 0)
        if (people) add('Acceso', 'ok', `${people} ${people === 1 ? 'persona entra' : 'personas entran'} sin GitHub`)
        else add('Acceso', 'missing', 'nadie en la lista. Ejecuta: pnpm exec solea access add <correo>')
      } catch (error) { add('Acceso', 'unknown', reason(error)) }
    }
  } else if (!relay) add('Acceso', 'missing', 'nadie puede entrar en /admin/: falta access: true en src/forms.ts o base_url en config.yml')
  else add('Acceso', 'ok', `solo con GitHub, por ${relay.replace(/^https?:\/\//, '')}`)
  if (relay.includes('sansoul')) add('Acceso', 'missing', 'usa la dirección antigua. Cambia base_url por https://acceso.seacomoseo.com cuando la web esté dada de alta (docs/migracion.md, 0.15.0)')

  // Mail
  const chain = ['MAIL_CLOUDFLARE', 'MAIL_SHARED', 'FORMS_GMAIL_DEFAULT', 'MAIL_ACCOUNTS'].filter(name => hasBinding(root, name))
  const cloudflareConfig = code(FILES.cloudflare)
  if (!formRecipients(root).length && /defineForm\(/.test(forms)) add('Correo', 'unknown', 'no se leen destinatarios en src/forms.ts: compruébalos')
  if (d1) {
    try {
      const own = Number((await query("SELECT COUNT(*) AS n FROM mail_accounts"))[0]?.n ?? 0)
      if (own) add('Correo', 'ok', `${own} ${own === 1 ? 'cuenta conectada' : 'cuentas conectadas'} en el panel${chain.length ? `; detrás, ${chain.join(', ')}` : ''}`)
      else if (chain.length) add('Correo', 'ok', chain.join(' → '))
      else add('Correo', 'missing', 'sin remitente: los avisos se guardan, pero no salen. Conecta uno en /admin/mail/')
      const stuck = Number((await query(`SELECT COUNT(*) AS n FROM forms_jobs j WHERE ${ATTENTION}`))[0]?.n ?? 0)
      const sent = Number((await query("SELECT COUNT(*) AS n FROM forms_jobs WHERE state = 'sent'"))[0]?.n ?? 0)
      if ((own || chain.length) && !sent) add('Correo', 'unknown', 'hay remitente, pero aún no ha salido ningún aviso: envía uno de prueba')
      if (stuck) add('Correo', 'missing', `${stuck} ${stuck === 1 ? 'aviso no ha salido' : 'avisos no han salido'}: míralos en /admin/forms/`)
    } catch (error) { add('Correo', 'unknown', reason(error)) }
  } else if (chain.length) add('Correo', 'ok', chain.join(' → '))
  else add('Correo', 'unknown', 'sin remitente en cloudflare.config.ts. Comprueba si hay uno en /admin/mail/')
  if (/FORMS_PROVIDER:[^,\n]*hold/.test(cloudflareConfig)) add('Correo', 'missing', 'FORMS_PROVIDER es hold: los avisos se guardan y no salen')
  if (/FORMS_GMAIL_DEFAULT:\s*bindings\.text\('sansoulsend'\)/.test(cloudflareConfig)) add('Correo', 'missing', 'el último recurso es sansoulsend: pásalo a MAIL_SHARED')
  if (/\bpublish:\s*\{[^}]*\bmaintenance:/.test(forms)) add('Avisos de publicación', 'ok', 'van a mantenimiento')
  else add('Avisos de publicación', 'missing', 'falta publish.maintenance en src/forms.ts: los fallos llegarían al cliente')

  // Media
  if (editing) {
    const limits = JSON.stringify(config?.media_libraries ?? null)
    if (/"max_file_size":\d+/.test(limits) && /"raster_image":\{/.test(limits)) add('Medios', 'ok', 'el panel limita el tamaño y convierte las fotos')
    else add('Medios', 'missing', 'copia media_libraries de template/public/admin/config.yml en tu config.yml')
  }
  const heavy: string[] = []
  warnMediaSizes(root, [join(root, 'src'), join(root, 'public')], '', { warn: message => { heavy.push(message) } })
  if (heavy.length) add('Medios', 'missing', `${heavy.length} ${heavy.length === 1 ? 'archivo pesa' : 'archivos pesan'} demasiado: pnpm build dice cuáles`)
  else if (!editing) add('Medios', 'ok', 'ninguno pesa demasiado')

  // Guide for whoever works on the site
  const guide = text('AGENTS.md')
  if (!guide.includes('sansolea/docs/index.md')) add('Guía para agentes', 'missing', 'AGENTS.md no enlaza a node_modules/sansolea/docs/index.md')
  else if (!text('CLAUDE.md').includes('AGENTS.md')) add('Guía para agentes', 'missing', 'falta CLAUDE.md con «Lee y sigue [AGENTS.md](AGENTS.md).»')
  else add('Guía para agentes', 'ok', 'AGENTS.md y CLAUDE.md')

  // GitHub: backup and last publication
  if (!project.repo) add('Repositorio', 'missing', 'falta repo en src/forms.ts')
  else {
    const list = gh(['variable', 'list', '-R', project.repo, '--json', 'name,value'])
    if (list.status !== 0) add('Copia en GitLab', 'unknown', `sin acceso con gh a ${project.repo}`)
    else {
      const target = (JSON.parse(list.stdout || '[]') as Array<{ name: string, value: string }>).find(item => item.name === 'GITLAB_REPO')?.value
      if (!target) add('Copia en GitLab', 'missing', 'falta la variable GITLAB_REPO: pnpm exec solea provision --agency --only gitlab')
      const last = gh(['run', 'list', '-R', project.repo, '--workflow', 'deploy.yml', '--limit', '1', '--json', 'databaseId,status,conclusion,createdAt'])
      const found = last.status === 0 ? (JSON.parse(last.stdout || '[]') as Array<{ databaseId: number, status: string, conclusion: string, createdAt: string }>)[0] : undefined
      if (!found) add('Última publicación', 'unknown', 'no hay ninguna de GitHub Actions')
      else if (found.status !== 'completed') add('Última publicación', 'unknown', 'en marcha')
      else add('Última publicación', found.conclusion === 'success' ? 'ok' : 'missing', `${found.conclusion === 'success' ? 'correcta' : 'ha fallado'} (${found.createdAt.slice(0, 10)})`)
      if (target) {
        // The copy never turns the run red. Its last step only runs when the copy or the mirror has failed.
        const view = found?.status === 'completed' ? gh(['run', 'view', String(found.databaseId), '-R', project.repo, '--json', 'jobs']) : undefined
        const steps = view?.status === 0 ? (JSON.parse(view.stdout || '{}') as { jobs?: Array<{ steps?: Array<{ name: string, conclusion: string }> }> }).jobs?.[0]?.steps ?? [] : []
        const reported = steps.find(step => step.name.includes('solea report'))?.conclusion
        const copied = steps.find(step => step.name.includes('mktemp'))?.conclusion
        if (reported === 'skipped' && copied === 'success') add('Copia en GitLab', 'ok', `la última publicación se copió en ${target}`)
        else if (reported === 'success' && found?.conclusion === 'success') add('Copia en GitLab', 'missing', `la última publicación acabó con un aviso: mira en Actions si falló la copia en ${target}`)
        else add('Copia en GitLab', 'unknown', `configurada en ${target}; la última publicación no dice si se hizo`)
      }
    }
  }

  // Published site
  if (!project.site || /\.workers\.dev/.test(project.site)) add('Dominio', 'missing', `site es ${project.site || '(vacío)'}: falta el dominio definitivo`)
  else add('Dominio', 'ok', new URL(project.site).host)
  if (project.site) {
    for (const [path, what] of [['/', 'Portada'], ['/admin/', 'Panel']] as const) {
      const url = new URL(path, project.site).href
      try {
        const { status } = await request(url)
        add(what, status === 200 ? 'ok' : 'missing', `${url} responde ${status}`)
      } catch (error) { add(what, 'unknown', `${url}: ${reason(error)}`) }
    }
  }
  // What is fine about something with a fault only gets in the way of reading the fault.
  return checks.filter(({ name, state }) => state !== 'ok' || !checks.some(other => other.name === name && other.state !== 'ok'))
}

const MARKS: Record<State, string> = { ok: '✓', missing: '✗', unknown: '?' }

export function explainDoctor (checks: Check[]): string {
  const count = (state: State) => checks.filter(check => check.state === state).length
  const width = Math.max(...checks.map(check => check.name.length))
  const missing = count('missing')
  const unknown = count('unknown')
  return [
    ...checks.map(({ name, state, text }) => `${MARKS[state]} ${name.padEnd(width)}  ${text}`), '',
    `${missing ? `${missing === 1 ? 'Falta 1 cosa' : `Faltan ${missing} cosas`}` : unknown ? 'Nada que arreglar en lo comprobado' : 'Lista para entregar'}${unknown ? ` · ${unknown} sin comprobar` : ''}.`
  ].join('\n')
}

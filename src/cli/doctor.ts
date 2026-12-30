import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configOf, editable, panelOf } from '../astro/panel.ts'
import { warnMediaSizes } from '../astro/media.ts'
import { readAnalytics } from './agency.ts'
import { cloudflare, FILES, formRecipients, hasBinding, LOCAL_D1, PACKAGE_ROOT, PACKAGE_VERSION, run } from './project.ts'
import type { Project } from './project.ts'
import { planUpdate } from './template.ts'
import { compareVersions } from './upgrade.ts'
import { PASS_PATH } from '../server/access/pass.ts'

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
  git?: (args: string[]) => { status: number, stdout: string }
}

// The same mail that /admin/forms/ marks as needing a person: not the review queue, nor what was discarded.
const ATTENTION = `((j.state = 'failed' AND IFNULL(j.last_error, '') <> 'discarded')
  OR (j.state = 'held' AND IFNULL(j.last_error, '') NOT IN ('review', 'delivery_disabled')))`

// What each binding sends with, as `forms_jobs` writes it down.
const SENDS: Record<string, string> = { MAIL_CLOUDFLARE: 'cloudflare', MAIL_SHARED: 'resend', FORMS_GMAIL_DEFAULT: 'gmail' }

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
  // Never asks for a password: without access, it is said.
  const git = options.git ?? ((args: string[]) => run('git', args, { cwd: root, capture: true, allowFail: true, env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' } }))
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

  const analytics = readAnalytics(root)
  if (analytics.leadContact || analytics.consentMode) {
    if (!analytics.ga4) add('Analítica', 'missing', 'falta analytics.ga4 en src/site.ts para usar leadContact o consentMode')
    else {
      if (analytics.leadContact) add('Analítica', 'unknown', `${analytics.ga4}: lead_contact activado en src/site.ts. Confirma el evento clave y que ningún flujo lo deriva ya de contact`)
      if (analytics.consentMode) add('Consentimiento de Google', 'unknown', `${analytics.ga4}: Consent Mode v2 (${analytics.consentMode}). Comprueba la elección del aviso y los cuatro estados en Tag Assistant`)
    }
  }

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
    const shared = hasBinding(root, 'ACCESS_GOOGLE_REDIRECT')
    if (shared ? !(code(FILES.cloudflare).includes(PASS_PATH) && hasBinding(root, 'CMS_TOKEN_KEY') && hasBinding(root, 'CMS_TOKEN_URL')) : hasBinding(root, 'FORMS_GOOGLE_REDIRECT') && !hasBinding(root, 'ACCESS_GOOGLE_CLIENT_ID')) {
      add('Acceso', 'missing', `no se ofrece entrar con Google. En cloudflare.config.ts: ACCESS_GOOGLE_CLIENT_ID, ACCESS_GOOGLE_REDIRECT terminado en ${PASS_PATH}, CMS_TOKEN_URL y CMS_TOKEN_KEY (los dos juntos, o el CMS no guarda)`)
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
      const accounts = (await query('SELECT id AS ref, updated_at AS at FROM mail_accounts UNION ALL SELECT ref, created_at FROM forms_grants')).map(row => ({ ref: String(row.ref), at: Number(row.at) }))
      const own = accounts.length
      if (own) add('Correo', 'ok', `${own} ${own === 1 ? 'cuenta conectada' : 'cuentas conectadas'} en el panel${chain.length ? `; detrás, ${chain.join(', ')}` : ''}`)
      else if (chain.length) add('Correo', 'ok', chain.join(' → '))
      else add('Correo', 'missing', 'sin remitente: los avisos se guardan, pero no salen. Conecta uno en /admin/mail/')
      const stuck = Number((await query(`SELECT COUNT(*) AS n FROM forms_jobs j WHERE ${ATTENTION}`))[0]?.n ?? 0)
      // An old delivery says nothing about an account chosen later, nor about a sender that is no longer there.
      const last = (await query("SELECT COALESCE(json_extract(sent_via, '$.ref'), json_extract(authority, '$.ref')) AS ref, COALESCE(json_extract(sent_via, '$.provider'), json_extract(authority, '$.provider')) AS provider, updated_at AS at FROM forms_jobs WHERE state = 'sent' AND channel = 'owner' ORDER BY updated_at DESC LIMIT 1"))[0]
      const routes = await query("SELECT kind, account, updated_at AS at FROM mail_routes WHERE kind IN ('forms.owner', 'default') ORDER BY kind DESC")
      const chosen = routes[0]?.account
      const changed = Math.max(0, ...accounts.map(({ at }) => at), ...routes.map(({ at }) => Number(at)))
      if (!own && !chain.length) { /* already said */ }
      else if (!last?.at) add('Correo', 'unknown', 'hay remitente, pero aún no ha salido ningún aviso: envía uno de prueba')
      else if (changed > Number(last.at)) add('Correo', 'unknown', 'las cuentas han cambiado después del último aviso enviado: envía uno de prueba')
      else if (chosen ? last.ref !== chosen : !accounts.some(({ ref }) => ref === last.ref) && !chain.some(name => SENDS[name] === last.provider)) add('Correo', 'unknown', `el último aviso salió por ${last.ref ?? last.provider}, que no es la cuenta de ahora${chosen ? ` (${chosen})` : ''}: envía uno de prueba`)
      if (stuck) add('Correo', 'missing', `${stuck} ${stuck === 1 ? 'aviso no ha salido' : 'avisos no han salido'}: míralos en /admin/forms/`)
    } catch (error) { add('Correo', 'unknown', reason(error)) }
  } else if (chain.length) add('Correo', 'unknown', `${chain.join(' → ')}, sin comprobar que salga: con CLOUDFLARE_API_TOKEN se mira el último aviso`)
  else add('Correo', 'unknown', 'sin remitente en cloudflare.config.ts. Comprueba si hay uno en /admin/mail/')
  if (/FORMS_PROVIDER:[^,]*?['"`]hold['"`]/.test(cloudflareConfig)) add('Correo', 'missing', 'FORMS_PROVIDER es hold: los avisos se guardan y no salen')
  if (/FORMS_GMAIL_DEFAULT:\s*bindings\.text\('sansoulsend'\)/.test(cloudflareConfig)) add('Correo', 'missing', 'el último recurso es sansoulsend: pásalo a MAIL_SHARED')
  if (/\bpublish:\s*\{[^}]*\bmaintenance:/.test(forms)) add('Avisos de publicación', 'ok', 'van a mantenimiento')
  else add('Avisos de publicación', 'missing', 'falta publish.maintenance en src/forms.ts: los fallos llegarían al cliente')

  // Dates: without a frequent cron or a way to ask for it, nothing comes out on time.
  if (/\bschedule:\s*\{/.test(code(FILES.astro))) {
    const token = (hasBinding(root, 'CMS_TOKEN_URL') && hasBinding(root, 'CMS_TOKEN_KEY')) || hasBinding(root, 'CMS_GITHUB_TOKEN')
    const [, every, step] = /\bschedule:\s*['"`]\*(\/(\d+))? \* \* \* \*['"`]/.exec(cloudflareConfig) ?? [undefined, undefined, '0']
    const minutes = every ? Number(step) : step === '0' ? 0 : 1
    if (!token) add('Fechas', 'missing', 'no puede pedir la publicación a su hora: falta CMS_TOKEN_URL y CMS_TOKEN_KEY, o CMS_GITHUB_TOKEN, en cloudflare.config.ts')
    if (!minutes) add('Fechas', 'missing', "sin cron, nada sale a su hora. En cloudflare.config.ts: triggers.scheduled({ schedule: '*/5 * * * *' })")
    else if (minutes > 10) add('Fechas', 'missing', `el cron pasa cada ${minutes} minutos y puede salir tarde: pon '*/5 * * * *'`)
    if (token && minutes && minutes <= 10) add('Fechas', 'ok', `el cron mira cada ${minutes} min si algo tiene que salir o retirarse`)
  }

  // Media
  if (editing) {
    // The library Sveltia uses: the same settings anywhere else do nothing.
    const library = config?.media_libraries?.default?.config
    const photo = library?.transformations?.raster_image
    if ([library?.max_file_size, photo?.width, photo?.height].every(size => typeof size === 'number' && size > 0) && photo.format === 'webp') add('Medios', 'ok', 'el panel limita el tamaño y convierte las fotos')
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
      const last = gh(['run', 'list', '-R', project.repo, '--workflow', 'deploy.yml', '--limit', '20', '--json', 'headSha,status,conclusion,createdAt'])
      const runs = last.status === 0 ? JSON.parse(last.stdout || '[]') as Array<{ headSha: string, status: string, conclusion: string, createdAt: string }> : []
      const found = runs[0]
      // A failed one is copied too, but it is not what visitors see.
      const live = runs.find(item => item.conclusion === 'success')?.headSha
      if (!found) add('Última publicación', 'unknown', 'no hay ninguna de GitHub Actions')
      else if (found.status !== 'completed') add('Última publicación', 'unknown', 'en marcha')
      else add('Última publicación', found.conclusion === 'success' ? 'ok' : 'missing', `${found.conclusion === 'success' ? 'correcta' : 'ha fallado'} (${found.createdAt.slice(0, 10)})`)
      if (target) {
        // Asked to GitLab: the run does not say where it copied to, nor turns red if the copy fails.
        const remote = git(['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=20', 'ls-remote', `https://gitlab.com/${target}.git`, 'refs/heads/main'])
        const tip = remote.status === 0 ? /^[0-9a-f]{40}/.exec(remote.stdout)?.[0] : undefined
        // The copy takes whatever is in GitHub by then: it can be ahead of what was published.
        const known = (sha: string) => git(['cat-file', '-e', `${sha}^{commit}`]).status === 0
        if (remote.status === 0 && !tip) add('Copia en GitLab', 'missing', `${target} no tiene la rama main`)
        else if (!tip) add('Copia en GitLab', 'unknown', `configurada en ${target}; sin acceso desde aquí para mirarla`)
        else if (!live) add('Copia en GitLab', 'unknown', `${target} va por ${tip.slice(0, 7)}; no hay una publicación correcta con la que compararla`)
        else if (tip === live) add('Copia en GitLab', 'ok', `${target} tiene la última publicación correcta`)
        else if (!known(tip) || !known(live)) add('Copia en GitLab', 'unknown', `${target} va por ${tip.slice(0, 7)} y lo publicado es ${live.slice(0, 7)}: haz git fetch y repite`)
        else if (git(['merge-base', '--is-ancestor', live, tip]).status === 0) add('Copia en GitLab', 'ok', `${target} tiene la última publicación correcta`)
        else add('Copia en GitLab', 'missing', `${target} va por ${tip.slice(0, 7)} y le falta lo publicado (${live.slice(0, 7)}): mira el paso de la copia en Actions`)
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

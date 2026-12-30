import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CliError, cloudflare, FILES, hasBinding, run, setBinding } from './project.ts'
import type { Context } from './provision.ts'
import { bearer, googleToken, hasSecret, http, secret } from './settings.ts'
import type { AgencyConfig } from './settings.ts'

// Agency steps (`solea provision --agency`): what an agency adds to a client's
// site with its own accounts, configured in ~/.config/solea/agency.json. Each
// step looks its resources up by name or ID before creating anything, so
// repeating it never duplicates; a missing config section skips the step.

const gh = (args: string[], input?: string) => run('gh', args, { capture: true, allowFail: true, input })
const ghJson = <T = any>(args: string[]): T | null => {
  const out = gh(args)
  return out.status === 0 && out.stdout.trim() ? JSON.parse(out.stdout) as T : null
}
const owner = (ctx: Context) => ctx.project.repo.split('/')[0] ?? ''
// One name per client: <owner> when the repository is `site`, else <owner>-<repo>.
export const clientName = (repo: string) => { const [org, name] = repo.split('/'); return name === 'site' ? org : `${org}-${name}` }
const agencyOf = (ctx: Context): AgencyConfig => {
  if (!ctx.agency) throw new CliError('falta la configuración de agencia')
  return ctx.agency
}

// ── GitHub organization: owners, teams and client members ──────────────────
export async function team (ctx: Context) {
  const config = agencyOf(ctx).github
  if (!config) return ctx.done('sin sección github: no se tocan permisos')
  const org = owner(ctx)
  const account = ghJson<{ type: string }>(['api', `users/${org}`])
  if (!account) return ctx.todo(`permisos en ${org}: la cuenta aún no existe`)
  if (account.type !== 'Organization') return ctx.done(`${org} es una cuenta personal: sin equipos`)
  const me = ghJson<{ login: string }>(['api', 'user'])?.login ?? ''

  for (const user of config.owners) {
    const state = ghJson<{ role?: string, state?: string }>(['api', `orgs/${org}/memberships/${user}`]) ?? {}
    if (state.role === 'admin') { ctx.done(`${user} owner${state.state === 'pending' ? ' (invitación pendiente)' : ''}`); continue }
    if (!ctx.apply) { ctx.todo(`${user} como owner de ${org}${state.role ? ` (ahora ${state.role})` : ''}`); continue }
    gh(['api', '-X', 'PUT', `orgs/${org}/memberships/${user}`, '-f', 'role=admin'])
    ctx.done(`${user} invitado como owner`)
  }

  const settings = ghJson<{ default_repository_permission?: string, members_can_create_repositories?: boolean }>(['api', `orgs/${org}`]) ?? {}
  if (settings.default_repository_permission === 'none' && settings.members_can_create_repositories === false) ctx.done('miembros sin acceso por defecto ni creación de repos')
  else if (!ctx.apply) ctx.todo('organización: miembros sin acceso por defecto y sin crear repos')
  else {
    gh(['api', '-X', 'PATCH', `orgs/${org}`, '-f', 'default_repository_permission=none', '-F', 'members_can_create_repositories=false'])
    ctx.done('organización: miembros sin acceso por defecto y sin crear repos')
  }

  const repoExists = Boolean(ghJson(['api', `repos/${ctx.project.repo}`]))
  for (const t of config.teams) {
    if (!ghJson(['api', `orgs/${org}/teams/${t.slug}`])) {
      if (!ctx.apply) { ctx.todo(`equipo ${t.slug} (${t.permission} en el repositorio)`); continue }
      gh(['api', '-X', 'POST', `orgs/${org}/teams`, '-f', `name=${t.slug}`, '-f', `description=${t.description}`, '-f', 'privacy=closed'])
      ctx.done(`equipo ${t.slug} creado`)
    }
    if (!repoExists) { ctx.todo(`${t.slug}: ${t.permission} en ${ctx.project.repo} cuando exista`); continue }
    const role = ghJson<{ role_name?: string }>(['api', '-H', 'Accept: application/vnd.github.v3.repository+json', `orgs/${org}/teams/${t.slug}/repos/${ctx.project.repo}`])?.role_name
    if (role === t.permission) ctx.done(`${t.slug}: ${t.permission}`)
    else if (!ctx.apply) ctx.todo(`${t.slug}: ${t.permission} en ${ctx.project.repo}${role ? ` (ahora ${role})` : ''}`)
    else { gh(['api', '-X', 'PUT', `orgs/${org}/teams/${t.slug}/repos/${ctx.project.repo}`, '-f', `permission=${t.permission}`]); ctx.done(`${t.slug}: ${t.permission}`) }
  }

  // First team: the agency's operators (whoever runs this); second: the client.
  const [operations, clients] = config.teams.map(t => t.slug)
  if (operations && me) membership(ctx, org, operations, [me])
  const members = ctx.settings.agency?.members ?? []
  if (clients) {
    membership(ctx, org, clients, members)
    if (!members.length) ctx.need(`Pedir al cliente su usuario de GitHub y repetir con --members <usuario> (equipo ${clients} de ${org})`)
  }
}

function membership (ctx: Context, org: string, slug: string, users: string[]) {
  for (const user of users) {
    const state = ghJson<{ state?: string }>(['api', `orgs/${org}/teams/${slug}/memberships/${user}`])?.state
    if (state === 'active' || state === 'pending') { ctx.done(`${user} en ${slug}${state === 'pending' ? ' (invitación pendiente)' : ''}`); continue }
    if (!ctx.apply) { ctx.todo(`invitar a ${user} al equipo ${slug}`); continue }
    gh(['api', '-X', 'PUT', `orgs/${org}/teams/${slug}/memberships/${user}`, '-f', 'role=member'])
    ctx.done(`${user} invitado al equipo ${slug}`)
  }
}

// ── GitLab backup: project + deploy key; the CI mirrors on every push ───────
const GL = 'https://gitlab.com/api/v4'
const KEY_TITLE = 'backup-deploy'

export async function gitlab (ctx: Context) {
  const agency = agencyOf(ctx)
  if (!agency.gitlab) return ctx.done('sin sección gitlab: sin copia')
  const { repo } = ctx.project
  const target = `${agency.gitlab.namespace}/${clientName(repo)}`
  const headers = { 'private-token': secret(agency, 'gitlab') }
  const get = async <T = any>(path: string) => { const r = await http<T>(`${GL}${path}`, { headers, ok: [200, 404] }); return r.status === 200 ? r.data : null }
  let project = await get<{ id: number }>(`/projects/${encodeURIComponent(target)}`)
  if (project) ctx.done(`gitlab.com/${target}`)
  else if (!ctx.apply) return ctx.todo(`crear gitlab.com/${target} (privado), su clave de despliegue, el secreto GL_DEPLOY_KEY y la variable GITLAB_REPO`)
  else {
    const namespace = await get<{ id: number }>(`/namespaces/${encodeURIComponent(agency.gitlab.namespace)}`)
    if (!namespace) throw new CliError(`GitLab: no existe el grupo ${agency.gitlab.namespace}`)
    const name = target.split('/')[1]
    project = (await http(`${GL}/projects`, { method: 'POST', headers, body: { name, path: name, namespace_id: namespace.id, visibility: 'private', initialize_with_readme: false } })).data
    ctx.done(`gitlab.com/${target} creado`)
  }
  if (!project) return

  const keys = ((await get<Array<{ id: number, title: string }>>(`/projects/${project.id}/deploy_keys`)) ?? []).filter(k => k.title.startsWith(KEY_TITLE))
  const secrets = ghJson<Array<{ name: string }>>(['secret', 'list', '-R', repo, '--json', 'name']) ?? []
  if (keys.length && secrets.some(s => s.name === 'GL_DEPLOY_KEY') && !ctx.rotate) ctx.done('clave de despliegue y secreto GL_DEPLOY_KEY')
  else if (!ctx.apply) ctx.todo(`${keys.length ? 'regenerar' : 'crear'} la clave de despliegue y el secreto GL_DEPLOY_KEY`)
  else {
    const { publicKey, privateKey } = keypair(repo)
    const added = (await http<{ id: number }>(`${GL}/projects/${project.id}/deploy_keys`, { method: 'POST', headers, body: { title: `${KEY_TITLE} ${repo}`, key: publicKey, can_push: true } })).data
    const set = gh(['secret', 'set', 'GL_DEPLOY_KEY', '-R', repo], privateKey)
    if (set.status !== 0) {
      await http(`${GL}/projects/${project.id}/deploy_keys/${added.id}`, { method: 'DELETE', headers })
      throw new CliError(`gh secret set: ${set.stderr.trim().slice(0, 300)}; clave nueva retirada`)
    }
    for (const key of keys) await http(`${GL}/projects/${project.id}/deploy_keys/${key.id}`, { method: 'DELETE', headers })
    ctx.done(`clave de despliegue y secreto GL_DEPLOY_KEY${keys.length ? ` (${keys.length} anterior(es) retirada(s))` : ''}`)
  }

  const variables = ghJson<Array<{ name: string, value: string }>>(['variable', 'list', '-R', repo, '--json', 'name,value']) ?? []
  if (variables.some(v => v.name === 'GITLAB_REPO' && v.value === target)) ctx.done(`variable GITLAB_REPO = ${target} (el CI copia cada push)`)
  else if (!ctx.apply) ctx.todo(`variable de Actions GITLAB_REPO = ${target}`)
  else { gh(['variable', 'set', 'GITLAB_REPO', '-R', repo, '--body', target]); ctx.done(`variable GITLAB_REPO = ${target} (el CI copia cada push)`) }
}

// ed25519 pair in a private temp dir removed at once; the private half only goes to the secret.
function keypair (repo: string) {
  const dir = mkdtempSync(join(tmpdir(), 'solea-key-'))
  try {
    const file = join(dir, 'key')
    run('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-C', `gitlab-backup ${repo}`, '-f', file], { capture: true })
    return { publicKey: readFileSync(`${file}.pub`, 'utf8').trim(), privateKey: readFileSync(file, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── Analytics: GA4 in the agency account, the client's own, or none ────────
const GA = 'https://analyticsadmin.googleapis.com'
export const DIMENSIONS: Array<[string, string]> = [['id', 'ID'], ['label', 'Label'], ['type', 'Type']]
const ACK = 'I acknowledge that I have the necessary privacy disclosures and rights from my end users for the collection and processing of their data, including the association of such data with the visitation information Google Analytics collects from my site and/or app property.'

// `export const analytics… = { … }` in src/site.ts.
const ANALYTICS = /export const analytics\b[^=]*=\s*\{((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^}"'`])*)\}/d
const GA4_FIELD = /(?:^|,)\s*ga4:\s*(['"])([^'"]*)\1(?=\s*(?:as\s+const\s*)?(?:,|$))/d
const withoutComments = (source: string) => source.replace(
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
  (token, string: string | undefined) => string ?? token.replace(/[^\r\n]/g, ' ')
)

export function readAnalytics (root: string) {
  const file = join(root, FILES.site)
  const block = existsSync(file) ? ANALYTICS.exec(withoutComments(readFileSync(file, 'utf8')))?.[1] : undefined
  const body = block ?? ''
  const id = GA4_FIELD.exec(body)?.[2] ?? ''
  return {
    ga4: block === undefined ? null : /^G-[A-Z0-9]+$/.test(id) ? id : '',
    leadContact: /(?:^|,)\s*leadContact:\s*true\s*(?:as\s+const\s*)?(?:,|$)/.test(body),
    consentMode: /(?:^|,)\s*consentMode:\s*['"](ads|analytics-and-ads)['"]\s*(?:as\s+const\s*)?(?:,|$)/.exec(body)?.[1]
  }
}

export function writeMeasurementId (root: string, id: string) {
  const file = join(root, FILES.site)
  const text = readFileSync(file, 'utf8')
  const block = ANALYTICS.exec(withoutComments(text))
  if (!block) {
    writeFileSync(file, `${text.trimEnd()}\n\n// Analítica (solo en producción): ver <Analytics> de sansolea.\nexport const analytics = { ga4: '${id}' }\n`)
    return
  }
  const [offset] = block.indices![1]!
  const body = block[1]
  const value = GA4_FIELD.exec(body)?.indices?.[2]
  if (value) writeFileSync(file, text.slice(0, offset + value[0]) + id + text.slice(offset + value[1]))
  else writeFileSync(file, text.slice(0, offset) + ` ga4: '${id}'${body.trim() ? ',' : ''} ` + text.slice(offset))
}

export async function ga4 (ctx: Context) {
  const agency = agencyOf(ctx)
  const mode = ctx.settings.agency?.analytics ?? 'agency'
  const { ga4: configured, leadContact } = readAnalytics(ctx.project.root)
  const keyEvent = leadContact ? 'lead_contact' : 'contact'
  if (mode === 'none') return ctx.done(`sin analítica (provision.json)${configured ? `; ojo: src/site.ts aún tiene ${configured}` : ''}`)
  if (configured === null) ctx.warn('src/site.ts no exporta `analytics` ni el layout usa <Analytics>: se añadirá el bloque; falta <Analytics {...analytics} /> en el <head>')
  if (mode === 'client') {
    if (!configured) return ctx.need('GA4 del cliente: poner su ID de medición (G-…) en src/site.ts → analytics.ga4')
    ctx.done(`GA4 del cliente ${configured}: no se crea nada`)
    return ctx.need(`GA4 ${configured} (cuenta del cliente): revisar retención de 14 meses, evento clave ${keyEvent}, dimensiones id/label/type y acceso de lectura para la agencia`)
  }
  if (!agency.ga4) return ctx.need('GA4: falta la sección ga4 en la configuración de agencia')
  if (!ctx.domain) return ctx.todo('GA4: falta el dominio (--domain) para nombrar la propiedad')
  const headers = bearer(await googleToken(agency, 'googleAnalytics'))
  const api = async <T = any>(path: string, options: { method?: string, body?: unknown } = {}) => (await http<T>(`${GA}${path}`, { ...options, headers })).data ?? ({} as T)
  const list = async <T = any>(path: string, key: string): Promise<T[]> => ((await api<Record<string, T[]>>(`${path}${path.includes('?') ? '&' : '?'}pageSize=200`))[key] ?? [])
  const parent = `accounts/${agency.ga4.account}`
  const properties = await list<{ name: string, displayName: string }>(`/v1beta/properties?filter=${encodeURIComponent(`parent:${parent}`)}`, 'properties')

  let property: { name: string, displayName: string } | undefined
  if (configured) {
    for (const candidate of properties) {
      const streams = await list<{ webStreamData?: { measurementId?: string } }>(`/v1beta/${candidate.name}/dataStreams`, 'dataStreams')
      if (streams.some(s => s.webStreamData?.measurementId === configured)) { property = candidate; break }
    }
    if (!property) {
      ctx.done(`src/site.ts usa ${configured}, fuera de la cuenta GA4 ${agency.ga4.account}: no se toca`)
      return ctx.need(`GA4 ${configured}: si es del cliente, poner analytics: "client" en provision.json; revisar retención, evento clave ${keyEvent} y dimensiones en su cuenta`)
    }
  } else {
    const zone = ctx.domain.replace(/^www\./, '')
    property = properties.find(p => p.displayName === ctx.domain || p.displayName === zone)
    // Never a second property for the same site: a similar name stops the creation.
    const similar = properties.filter(p => p !== property && p.displayName.toLowerCase().includes(zone.split('.')[0]))
    if (!property && similar.length) {
      return ctx.need(`GA4: ya hay propiedades parecidas en la cuenta (${similar.map(p => `«${p.displayName}» ${p.name}`).join(', ')}). Si una es la de este sitio, poner su ID de medición en src/site.ts; si no, renombrarla o crear la nueva a mano`)
    }
  }
  if (property) ctx.done(`propiedad «${property.displayName}» (${property.name})`)
  else if (!ctx.apply) return ctx.todo(`crear la propiedad GA4 «${ctx.domain}» (${agency.ga4.timeZone}, ${agency.ga4.currency}) con flujo web, retención de 14 meses, evento clave ${keyEvent} y dimensiones id/label/type`)
  else {
    property = await api('/v1beta/properties', { method: 'POST', body: { parent, displayName: ctx.domain, timeZone: agency.ga4.timeZone, currencyCode: agency.ga4.currency } })
    await api(`/v1beta/${property!.name}:acknowledgeUserDataCollection`, { method: 'POST', body: { acknowledgement: ACK } })
    ctx.done(`propiedad «${ctx.domain}» creada (${property!.name})`)
  }
  const p = property!.name
  ctx.ga4Property = p

  let stream = (await list<{ type: string, webStreamData?: { measurementId?: string } }>(`/v1beta/${p}/dataStreams`, 'dataStreams')).find(s => s.type === 'WEB_DATA_STREAM')
  if (stream) ctx.done(`flujo web ${stream.webStreamData?.measurementId}`)
  else if (!ctx.apply) ctx.todo(`flujo web https://${ctx.domain}`)
  else {
    stream = await api(`/v1beta/${p}/dataStreams`, { method: 'POST', body: { type: 'WEB_DATA_STREAM', displayName: ctx.domain, webStreamData: { defaultUri: `https://${ctx.domain}` } } })
    ctx.done(`flujo web ${stream!.webStreamData?.measurementId}`)
  }

  const retention = await api<{ eventDataRetention?: string }>(`/v1beta/${p}/dataRetentionSettings`)
  if (retention.eventDataRetention === 'FOURTEEN_MONTHS') ctx.done('retención de 14 meses')
  else if (!ctx.apply) ctx.todo('retención de eventos a 14 meses')
  else { await api(`/v1beta/${p}/dataRetentionSettings?updateMask=eventDataRetention`, { method: 'PATCH', body: { eventDataRetention: 'FOURTEEN_MONTHS' } }); ctx.done('retención a 14 meses') }

  const keyEvents = await list<{ eventName: string }>(`/v1beta/${p}/keyEvents`, 'keyEvents')
  if (keyEvents.some(e => e.eventName === keyEvent)) ctx.done(`evento clave ${keyEvent}`)
  else if (!ctx.apply) ctx.todo(`evento clave ${keyEvent}`)
  else {
    await api(`/v1beta/${p}/keyEvents`, { method: 'POST', body: { eventName: keyEvent, countingMethod: 'ONCE_PER_EVENT' } })
    ctx.done(`evento clave ${keyEvent}`)
  }

  const present = (await list<{ parameterName: string }>(`/v1beta/${p}/customDimensions`, 'customDimensions')).map(d => d.parameterName)
  const missing = DIMENSIONS.filter(([param]) => !present.includes(param))
  if (!missing.length) ctx.done('dimensiones id, label y type')
  else if (!ctx.apply) ctx.todo(`dimensiones ${missing.map(([param]) => param).join(', ')}`)
  else {
    for (const [parameterName, displayName] of missing) await api(`/v1beta/${p}/customDimensions`, { method: 'POST', body: { parameterName, displayName, scope: 'EVENT' } })
    ctx.done(`dimensiones ${missing.map(([param]) => param).join(', ')}`)
  }

  await readers(ctx, p)

  const measurement = stream?.webStreamData?.measurementId
  if (!measurement) return
  if (configured === measurement) ctx.done(`src/site.ts analytics.ga4 = ${measurement}`)
  else if (!ctx.apply) ctx.todo(`src/site.ts analytics.ga4 = ${measurement}`)
  else { writeMeasurementId(ctx.project.root, measurement); ctx.done(`src/site.ts analytics.ga4 = ${measurement}`) }
}

async function readers (ctx: Context, property: string) {
  const agency = agencyOf(ctx)
  const mails = ctx.settings.agency?.mails ?? []
  if (!mails.length) return
  if (!hasSecret(agency, 'googleAgency')) return ctx.need(`Dar lectura en GA4 a ${mails.join(', ')} (falta el permiso googleAgency)`)
  const headers = bearer(await googleToken(agency, 'googleAgency'))
  const bindings = (await http<{ accessBindings?: Array<{ user?: string }> }>(`${GA}/v1alpha/${property}/accessBindings?pageSize=200`, { headers })).data.accessBindings ?? []
  const users = bindings.map(b => (b.user ?? '').toLowerCase())
  const missing = mails.filter(m => !users.includes(m.toLowerCase()))
  if (!missing.length) return ctx.done(`lectura en GA4: ${mails.join(', ')}`)
  if (!ctx.apply) return ctx.todo(`lectura en GA4 para ${missing.join(', ')}`)
  for (const user of missing) await http(`${GA}/v1alpha/${property}/accessBindings`, { method: 'POST', headers, body: { user, roles: ['predefinedRoles/viewer'] } })
  ctx.done(`lectura en GA4 para ${missing.join(', ')}`)
}

// ── Search Console: domain property; DNS verification and sitemap only in production ──
const SC = 'https://www.googleapis.com/webmasters/v3/sites'
const SV = 'https://www.googleapis.com/siteVerification/v1'

export async function gsc (ctx: Context) {
  const agency = agencyOf(ctx)
  if (!hasSecret(agency, 'googleAgency')) return ctx.need('Search Console: falta el permiso googleAgency')
  if (!ctx.domain) return ctx.todo('Search Console: falta el dominio (--domain)')
  const zone = ctx.domain.replace(/^www\./, '')
  const headers = bearer(await googleToken(agency, 'googleAgency'))
  const site = `sc-domain:${zone}`
  const sites = (await http<{ siteEntry?: Array<{ siteUrl: string, permissionLevel: string }> }>(SC, { headers })).data.siteEntry ?? []
  const entry = sites.find(s => s.siteUrl === site)
  const verified = Boolean(entry && entry.permissionLevel !== 'siteUnverifiedUser')
  if (entry) ctx.done(`${site}${verified ? ' verificada' : ' (sin verificar)'}`)
  else if (!ctx.apply) ctx.todo(`añadir ${site}`)
  else { await http(`${SC}/${encodeURIComponent(site)}`, { method: 'PUT', headers }); ctx.done(`${site} añadida`) }

  if (!verified) {
    if (!ctx.production || !ctx.zoneId) return ctx.need(`Verificar ${site} (con la zona activa: --production --apply)`)
    if (!ctx.apply) return ctx.todo(`verificar ${site} con un TXT en Cloudflare`)
    const identifier = { type: 'INET_DOMAIN', identifier: zone }
    const { token } = (await http<{ token: string }>(`${SV}/token`, { method: 'POST', headers, body: { site: identifier, verificationMethod: 'DNS_TXT' } })).data
    const records = await cloudflare<Array<{ content: string }>>(`/zones/${ctx.zoneId}/dns_records?type=TXT&name=${zone}`)
    if (!records.some(r => r.content.replace(/"/g, '') === token)) await cloudflare(`/zones/${ctx.zoneId}/dns_records`, { method: 'POST', body: { type: 'TXT', name: zone, content: token, ttl: 1 } })
    await http(`${SV}/webResource?verificationMethod=DNS_TXT`, { method: 'POST', headers, body: { site: identifier } })
    ctx.done(`${site} verificada por DNS`)
    // The GA4 ↔ Search Console link has no API.
    if (ctx.ga4Property) ctx.need(`Vincular Search Console en GA4 (Administrar → Vinculaciones de productos → Search Console → ${site})`)
  }
  if (!ctx.production || !ctx.domainLive) return
  const sitemap = `https://${ctx.domain}/sitemap.xml`
  const sitemaps = (await http<{ sitemap?: Array<{ path: string }> }>(`${SC}/${encodeURIComponent(site)}/sitemaps`, { headers })).data.sitemap ?? []
  if (sitemaps.some(s => s.path === sitemap)) return ctx.done(`sitemap ${sitemap}`)
  if (!ctx.apply) return ctx.todo(`enviar ${sitemap}`)
  await http(`${SC}/${encodeURIComponent(site)}/sitemaps/${encodeURIComponent(sitemap)}`, { method: 'PUT', headers })
  ctx.done(`sitemap ${sitemap} enviado`)
}

// ── Drive: client notes and access sheet from the agency templates ─────────
const DRIVE = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const FIELDS = 'id,name,parents,webViewLink'
const esc = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

// Placeholders of the templates; passwords are never filled in.
export function fill (text: string, values: { domain: string, owner: string, name: string, mails: string[] }) {
  return text
    .replaceAll('var_domain', values.domain)
    .replaceAll('var_owner', values.owner)
    .replaceAll('var_name', values.name)
    .replaceAll('var_members', values.mails.join(', '))
    .replaceAll('var_pw', '')
    .replaceAll('var_cf_email', '')
}

export async function drive (ctx: Context) {
  const agency = agencyOf(ctx)
  if (!agency.drive) return ctx.done('sin sección drive')
  if (!hasSecret(agency, 'googleAgency')) return ctx.need('Drive: falta el permiso googleAgency')
  const name = ctx.settings.agency?.project
  if (!name) return ctx.need('Drive: falta el nombre del cliente (--project "Nombre")')
  const headers = bearer(await googleToken(agency, 'googleAgency'))
  const call = async <T = any>(url: string, options: { method?: string, body?: unknown } = {}) => (await http<T>(url, { ...options, headers })).data
  const find = async (q: string) => (await call<{ files: Array<{ id: string, name: string, parents?: string[] }> }>(`${DRIVE}?q=${encodeURIComponent(`${q} and trashed = false`)}&fields=${encodeURIComponent(`files(${FIELDS})`)}&pageSize=10`)).files

  const templates: Partial<Record<'md' | 'tsv', { id: string, parents?: string[] }>> = {}
  for (const kind of ['md', 'tsv'] as const) {
    const [found] = await find(`name = '${esc(agency.drive.templates[kind])}'`)
    if (found) templates[kind] = found
    else ctx.need(`Drive: falta la plantilla «${agency.drive.templates[kind]}» (sin ella no se crea ese archivo)`)
  }
  const folder = (templates.md ?? templates.tsv)?.parents?.[0]
  const names = { md: `${name}.md`, tsv: `${name} accesos.tsv` }
  const mails = ctx.settings.agency?.mails ?? []
  let sheet: { id: string } | undefined
  for (const kind of ['md', 'tsv'] as const) {
    const byUrl = kind === 'tsv' ? /\/d\/([\w-]+)/.exec(ctx.settings.agency?.driveUrl ?? '')?.[1] : undefined
    let file: { id: string } | undefined = byUrl ? await call(`${DRIVE}/${byUrl}?fields=${FIELDS}`).catch(() => undefined) : undefined
    file ??= (await find(`name = '${esc(names[kind])}'${folder ? ` and '${folder}' in parents` : ''}`))[0]
    const template = templates[kind]
    if (file) ctx.done(`«${names[kind]}»`)
    else if (!template) continue
    else if (!ctx.apply) ctx.todo(`crear «${names[kind]}» desde «${agency.drive.templates[kind]}»`)
    else {
      file = await call<{ id: string }>(`${DRIVE}/${template.id}/copy?fields=${FIELDS}`, { method: 'POST', body: { name: names[kind], parents: folder ? [folder] : undefined } })
      const text = await (await fetch(`${DRIVE}/${file.id}?alt=media`, { headers })).text()
      const filled = fill(text, { domain: ctx.domain || ctx.project.site, owner: ctx.project.repo.split('/')[0], name, mails })
      const upload = await fetch(`${UPLOAD}/${file.id}?uploadType=media`, { method: 'PATCH', headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' }, body: filled })
      if (!upload.ok) throw new CliError(`Drive: subida de «${names[kind]}»: HTTP ${upload.status}`)
      ctx.done(`«${names[kind]}» creado`)
    }
    if (kind === 'tsv') sheet = file
  }
  if (!sheet) return

  const shared = (await call<{ permissions: Array<{ emailAddress?: string }> }>(`${DRIVE}/${sheet.id}/permissions?fields=permissions(emailAddress,role)`)).permissions
  const missing = mails.filter(m => !shared.some(p => (p.emailAddress ?? '').toLowerCase() === m.toLowerCase()))
  if (!mails.length) ctx.need('Compartir la hoja de accesos: faltan los correos del cliente (--mails)')
  else if (!missing.length) ctx.done(`hoja compartida con ${mails.join(', ')}`)
  else if (!ctx.apply) ctx.todo(`compartir la hoja de accesos con ${missing.join(', ')} (Google les avisa por correo)`)
  else {
    const message = agency.drive.shareMessage ? `&emailMessage=${encodeURIComponent(agency.drive.shareMessage)}` : ''
    for (const emailAddress of missing) await call(`${DRIVE}/${sheet.id}/permissions?sendNotificationEmail=true${message}`, { method: 'POST', body: { type: 'user', role: 'writer', emailAddress } })
    ctx.done(`hoja compartida con ${missing.join(', ')}`)
  }
  const url = `https://drive.google.com/file/d/${sheet.id}`
  if (ctx.settings.agency?.driveUrl === url) return
  ctx.settings.agency = { ...ctx.settings.agency, driveUrl: url }
  ctx.settingsChanged = true
  ctx.done(`provision.json driveUrl = ${url}`)
}

// ── Worker secrets: shared Google OAuth client (Gmail) and shared mail fallback ──
async function workerSecrets (ctx: Context): Promise<string[] | null> {
  try {
    return (await cloudflare<Array<{ name: string }>>(`/accounts/${ctx.project.account}/workers/scripts/${ctx.project.name}/secrets`)).map(s => s.name)
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null
    throw error
  }
}

// Comment written above each secret the first time it is declared.
const SECRET_NOTES: Record<string, string> = {
  FORMS_GOOGLE_CLIENT_ID: 'Cliente OAuth compartido para «Conectar Gmail» en /admin/mail/. Lo guarda `solea provision --agency`.',
  FORMS_GOOGLE_CLIENT_SECRET: 'Secreto del cliente OAuth compartido. Lo guarda `solea provision --agency`.',
  MAIL_SHARED: 'Cuenta de correo de respaldo de la agencia (Resend). La guarda `solea provision --agency`.'
}

async function putSecret (ctx: Context, name: string, text: string) {
  await cloudflare(`/accounts/${ctx.project.account}/workers/scripts/${ctx.project.name}/secrets`, { method: 'PUT', body: { name, text, type: 'secret_text' } })
  // Declared so the next deploy keeps and type-checks it.
  setBinding(ctx.project.root, name, 'bindings.secret()', SECRET_NOTES[name])
}

export const GMAIL_SECRETS = ['FORMS_GOOGLE_CLIENT_ID', 'FORMS_GOOGLE_CLIENT_SECRET']

export async function gmail (ctx: Context) {
  const agency = agencyOf(ctx)
  if (!agency.secrets.gmailClient) return ctx.done('sin cliente OAuth compartido: «Conectar Gmail» queda sin activar')
  const present = await workerSecrets(ctx)
  if (!present) return ctx.todo(`Gmail: el Worker ${ctx.project.name} aún no existe; repetir tras el primer despliegue`)
  const missing = GMAIL_SECRETS.filter(name => !present.includes(name) || ctx.rotate || !hasBinding(ctx.project.root, name))
  if (!missing.length) ctx.done(`secretos ${GMAIL_SECRETS.join(', ')}`)
  else if (!ctx.apply) ctx.todo(`guardar en el Worker ${missing.join(', ')} (cliente OAuth compartido)`)
  else {
    const web = (JSON.parse(secret(agency, 'gmailClient')) as { web?: { client_id?: string, client_secret?: string } }).web ?? {}
    if (!web.client_id || !web.client_secret) throw new CliError('cliente OAuth sin client_id/client_secret')
    const values: Record<string, string> = { FORMS_GOOGLE_CLIENT_ID: web.client_id, FORMS_GOOGLE_CLIENT_SECRET: web.client_secret }
    for (const name of missing) await putSecret(ctx, name, values[name])
    ctx.done(`secretos guardados: ${missing.join(', ')}`)
  }
  const host = ctx.domain || new URL(ctx.project.site).host
  ctx.warn(`URI de retorno en el cliente OAuth, si falta: https://${host}/api/forms/admin/google/callback`)
}

const RESEND = 'https://api.resend.com'

export async function sharedMail (ctx: Context) {
  const agency = agencyOf(ctx)
  if (!agency.mail) return ctx.done('sin cuenta de correo compartida')
  const sender = `forms@${agency.mail.sharedDomain}`
  const present = await workerSecrets(ctx)
  if (!present) return ctx.todo(`correo compartido: el Worker ${ctx.project.name} aún no existe; repetir tras el primer despliegue`)
  if (present.includes('MAIL_SHARED') && hasBinding(ctx.project.root, 'MAIL_SHARED') && !ctx.rotate) return ctx.done(`secreto MAIL_SHARED (respaldo ${sender})`)
  if (!hasSecret(agency, 'resend')) return ctx.need(`Resend de la agencia: falta la clave para crear el respaldo ${sender}`)
  if (!ctx.apply) return ctx.todo(`${present.includes('MAIL_SHARED') ? 'rotar' : 'crear'} la clave de envío de Resend del proyecto y guardarla como MAIL_SHARED`)
  const resend = bearer(secret(agency, 'resend'))
  const domains = (await http<{ data?: Array<{ id: string, name: string, status: string }> }>(`${RESEND}/domains`, { headers: resend })).data.data ?? []
  const domain = domains.find(d => d.name === agency.mail!.sharedDomain)
  if (!domain) return ctx.need(`Resend: falta el dominio ${agency.mail.sharedDomain} en la cuenta de la agencia`)
  if (domain.status !== 'verified') ctx.warn(`Resend: ${agency.mail.sharedDomain} está «${domain.status}»`)
  const name = `solea ${ctx.project.repo}`.slice(0, 50)
  const created = (await http<{ id: string, token: string }>(`${RESEND}/api-keys`, { method: 'POST', headers: resend, body: { name, permission: 'sending_access', domain_id: domain.id } })).data
  await putSecret(ctx, 'MAIL_SHARED', JSON.stringify({ [agency.mail.sharedId]: { provider: 'resend', sender, api_key: created.token } }))
  // Older keys of the same project go only after the new secret is stored.
  const keys = (await http<{ data?: Array<{ id: string, name: string }> }>(`${RESEND}/api-keys`, { headers: resend })).data.data ?? []
  for (const key of keys.filter(k => k.name === name && k.id !== created.id)) await http(`${RESEND}/api-keys/${key.id}`, { method: 'DELETE', headers: resend })
  ctx.done(`secreto MAIL_SHARED (Resend, clave de envío «${name}» limitada a ${agency.mail.sharedDomain})`)
}

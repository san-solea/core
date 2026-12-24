import { cloudflare, FILES, setValue } from './project.ts'
import { ownsDomain } from './netlify.ts'
import type { Context } from './provision.ts'

// Own domain on the Worker. Canonical host = `domain` (apex or www); the other
// one and every alias answer 301 to it (proxied AAAA 100:: + one zone redirect
// rule keeping path and query). Never two hosts on the Worker (both would
// answer 200). Without --production it only looks, and what is missing becomes
// a manual item: it touches DNS, so it runs on purpose.

export function hosts (domain: string, aliases: string[] = []) {
  const zone = domain.replace(/^www\./, '')
  const other = domain === zone ? `www.${zone}` : zone
  return { zone, canonical: domain, aliases: [other, ...aliases.filter(alias => alias !== domain && alias !== other)] }
}

export const REDIRECT_REF = 'sansolea_canonical_host'
const PHASE = 'http_request_dynamic_redirect'

export interface Rule {
  id?: string
  ref?: string
  description?: string
  expression?: string
  action?: string
  action_parameters?: { from_value?: { status_code?: number, target_url?: { expression?: string }, preserve_query_string?: boolean } }
  enabled?: boolean
}

export function redirectRule (canonical: string, aliases: string[]): Rule {
  return {
    ref: REDIRECT_REF,
    description: `sansolea: ${aliases.join(', ')} → ${canonical} (301)`,
    expression: `(http.host in {${aliases.map(alias => `"${alias}"`).join(' ')}})`,
    action: 'redirect',
    action_parameters: { from_value: { status_code: 301, target_url: { expression: `concat("https://${canonical}", http.request.uri.path)` }, preserve_query_string: true } },
    enabled: true
  }
}

export function sameRedirect (a: Rule, b: Rule): boolean {
  const from = (rule: Rule) => rule.action_parameters?.from_value ?? {}
  return a.expression === b.expression && a.enabled !== false &&
    from(a).status_code === from(b).status_code &&
    from(a).target_url?.expression === from(b).target_url?.expression &&
    Boolean(from(a).preserve_query_string) === Boolean(from(b).preserve_query_string)
}

const missing = (error: unknown) => (error as { status?: number }).status === 404 || /"code":10003/.test((error as Error).message)

// Most sites that move here already have their domain on Netlify, and it stays there: the Worker is
// behind (`solea mirror`) and what changes is the publication, never the DNS. Null: no answer, so
// nobody knows. A domain without DNS yet is a plain no.
export async function servedByNetlify (domain: string, fetch = globalThis.fetch): Promise<boolean | null> {
  try {
    const { headers } = await fetch(`https://${domain}/`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10_000) })
    // Behind Cloudflare's proxy the server is Cloudflare, but Netlify's own header stays.
    return /netlify/i.test(headers.get('server') ?? '') || headers.has('x-nf-request-id')
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code === 'ENOTFOUND' ? false : null
  }
}

export async function production (ctx: Context) {
  const { project } = ctx
  if (!ctx.domain) return ctx.done('sin dominio propio (provision.json → domain, o --domain)')
  const onNetlify = await servedByNetlify(ctx.domain)
  const mirror = ctx.settings.netlify?.site
  if (mirror && onNetlify === null) return ctx.need(`${ctx.domain} no responde y no se sabe si lo sirve Netlify: no se toca nada; repite cuando responda`)
  if (mirror && onNetlify) {
    const own = await ownsDomain(ctx, ctx.domain)
    if (own === null) return ctx.need(`${ctx.domain} lo sirve Netlify: falta NETLIFY_AUTH_TOKEN para saber si es el sitio ${mirror}`)
    if (!own) return ctx.need(`${ctx.domain} lo sirve otro sitio de Netlify, no ${mirror}: pon en provision.json (netlify.site) el que tiene el dominio, o pasa el dominio a ${mirror} en el panel de Netlify`)
    ctx.done(`${ctx.domain} sigue en Netlify, sin tocar DNS: la web cambia al publicar con solea mirror`)
    ctx.domainLive = true
    ctx.zoneId = (await cloudflare<Array<{ id: string }>>(`/zones?name=${hosts(ctx.domain).zone}&account.id=${project.account}&status=active`))[0]?.id
    return follow(ctx)
  }
  if (onNetlify && !ctx.production) ctx.need(`${ctx.domain} lo sirve hoy Netlify. Para dejarlo ahí, sin tocar DNS: --netlify <sitio que tiene el dominio>. Lo de abajo es para pasarlo al Worker`)
  if (!ctx.production) {
    // Look only: what is missing becomes one approval item.
    const pending: string[] = []
    await apply({ ...ctx, apply: false, todo: item => { pending.push(item) }, need: item => { pending.push(item) }, done: () => {} })
    if (pending.length) ctx.need(`Producción de ${ctx.domain} (con aprobación: solea provision --production --apply): ${pending.join('; ')}`)
    else ctx.done(`${ctx.domain} en producción`)
    return
  }
  await apply(ctx)
  follow(ctx)
}

// The site follows the domain only once this project answers there.
function follow (ctx: Context) {
  const { project } = ctx
  const url = `https://${ctx.domain}/`
  if (ctx.domainLive && project.site !== url) {
    if (!ctx.apply || !ctx.production) return ctx.todo(`site → ${url} (con --production --apply)`)
    setValue(project.root, FILES.astro, /\bsite:\s*'([^']+)'/, url)
    setValue(project.root, FILES.forms, /\bsite:\s*'([^']+)'/, ctx.domain)
    setValue(project.root, FILES.cms, /^site_url:\s*(\S+)/m, url)
    project.site = url
    ctx.done(`site ${url}`)
  }
}

async function apply (ctx: Context) {
  const { project } = ctx
  const { zone: name, canonical, aliases } = hosts(ctx.domain, ctx.settings.aliases)
  let [zone] = await cloudflare<Array<{ id: string, status: string, name_servers?: string[] }>>(`/zones?name=${name}&account.id=${project.account}`)
  if (!zone) {
    if (!ctx.apply) return ctx.todo(`crear la zona ${name} (Free) y apuntar sus DNS a Cloudflare`)
    zone = await cloudflare('/zones', { method: 'POST', body: { name, account: { id: project.account }, type: 'full' } })
    ctx.done(`zona ${name} creada`)
  }
  ctx.zoneId = zone.id
  if (zone.status !== 'active') return ctx.need(`En el registrador de ${name}, poner los DNS de Cloudflare: ${(zone.name_servers ?? []).join(', ')}; después repetir con --production`)
  ctx.done(`zona ${name} activa`)
  const z = `/zones/${zone.id}`

  // 1. The 301 first: harmless until the aliases are proxied by Cloudflare.
  const rule = redirectRule(canonical, aliases)
  const entry = await cloudflare<{ id: string, rules?: Rule[] }>(`${z}/rulesets/phases/${PHASE}/entrypoint`).catch(error => { if (missing(error)) return null; throw error })
  const current = entry?.rules?.find(r => r.ref === REDIRECT_REF)
  if (current && sameRedirect(current, rule)) ctx.done(`301 ${aliases.join(', ')} → ${canonical}`)
  else if (!ctx.apply) ctx.todo(`regla 301 ${aliases.join(', ')} → https://${canonical} (ruta y query)${current ? ' (corregir la existente)' : ''}`)
  else {
    if (!entry) await cloudflare(`${z}/rulesets/phases/${PHASE}/entrypoint`, { method: 'PUT', body: { rules: [rule] } })
    else if (current) await cloudflare(`${z}/rulesets/${entry.id}/rules/${current.id}`, { method: 'PATCH', body: rule })
    else await cloudflare(`${z}/rulesets/${entry.id}/rules`, { method: 'POST', body: rule })
    ctx.done(`301 ${aliases.join(', ')} → ${canonical}`)
  }

  // 2. Canonical host → Worker custom domain; an alias must not be one.
  const domains = await cloudflare<Array<{ id: string, hostname: string, service: string }>>(`/accounts/${project.account}/workers/domains?zone_id=${zone.id}`)
  const main = domains.find(d => d.hostname === canonical)
  if (main?.service === project.name) { ctx.done(`${canonical} → Worker ${project.name}`); ctx.domainLive = true }
  else if (!ctx.apply) ctx.todo(`${canonical} → Worker ${project.name}${main ? ` (ahora ${main.service})` : ''}`)
  else {
    await cloudflare(`/accounts/${project.account}/workers/domains`, { method: 'PUT', body: { hostname: canonical, service: project.name, zone_id: zone.id, environment: 'production' } })
    ctx.done(`${canonical} → Worker ${project.name}${main ? ` (antes ${main.service}: para volver, reasígnalo a ese Worker)` : ''}`)
    ctx.domainLive = true
  }
  for (const alias of aliases) {
    const old = domains.find(d => d.hostname === alias)
    if (old) {
      if (!ctx.apply) ctx.todo(`quitar ${alias} como dominio del Worker ${old.service} (pasa a 301)`)
      else { await cloudflare(`/accounts/${project.account}/workers/domains/${old.id}`, { method: 'DELETE' }); ctx.done(`${alias} ya no es dominio de ${old.service}`) }
    }
    // 3. Each alias needs a proxied record so the rule sees it.
    const records = await cloudflare<Array<{ type: string, content: string, proxied?: boolean }>>(`${z}/dns_records?name=${alias}`)
    const record = records.find(r => ['A', 'AAAA', 'CNAME'].includes(r.type))
    if (record?.proxied) ctx.done(`${alias} con proxy (${record.type} ${record.content})`)
    else if (record) ctx.need(`${alias} tiene ${record.type} ${record.content} sin proxy: activar el proxy o cambiarlo por AAAA 100:: con proxy, para que responda 301`)
    else if (!ctx.apply) ctx.todo(`${alias} AAAA 100:: con proxy`)
    else {
      await cloudflare(`${z}/dns_records`, { method: 'POST', body: { type: 'AAAA', name: alias, content: '100::', proxied: true, comment: `sansolea: 301 a ${canonical}` } })
      ctx.done(`${alias} AAAA 100:: con proxy`)
    }
  }
}

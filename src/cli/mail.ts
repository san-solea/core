import { CliError, cloudflare, formRecipients, hasBinding, setBinding } from './project.ts'
import type { Context } from './provision.ts'

// Cloudflare Email Sending from the site's own domain (zone in the project's
// account): sending enabled on the zone (Cloudflare adds its cf-bounce records),
// MAIL_SEND + MAIL_CLOUDFLARE (forms@<zone>) in cloudflare.config.ts, and the
// form recipients compared with the account's verified addresses (on Workers
// Free only those receive Cloudflare mail; the rest go through a fallback
// account). Cloudflare publishes _dmarc p=reject when the zone has none, so a
// zone with other mail gets p=none first. Sending verification mails is mail to the client: only with
// --verify-mails. Without the zone in the account nothing changes.

// Permissions of the short-lived token, when a token manager is available.
const PERMISSIONS = {
  account: [
    '2d5b4b1f6c89487bb7184c2c1dcd3bf1', // Email Sending Read
    '5df633d6b41c42bcaf5b4a62b9d14b64', // Email Sending Write
    '5272e56105d04b5897466995b9bd4643', // Email Routing Addresses Read
    'e4589eb09e63436686cd64252a3aebeb' // Email Routing Addresses Write
  ],
  zone: ['82e64a83756745bbbb1c9c2701bf816b'] // DNS Read
}

export const senderFor = (zone: string) => `forms@${zone}`

export function recipientsReport (recipients: string[], addresses: Array<{ email: string, verified?: string | null }>) {
  const state = new Map(addresses.map(a => [a.email.toLowerCase(), Boolean(a.verified)]))
  return {
    verified: recipients.filter(r => state.get(r) === true),
    waiting: recipients.filter(r => state.get(r) === false),
    missing: recipients.filter(r => !state.has(r))
  }
}

export const DMARC_NONE = 'v=DMARC1; p=none;'
const DMARC_CHECKS = 5
interface DnsRecord { id: string, type: string, name: string, content?: string }
const plain = (record: DnsRecord) => String(record.content ?? '').replace(/"/g, '').trim()

// What to do with _dmarc before enabling Email Sending: `keep` an existing one
// (of any type), `create` p=none when the zone has other mail, or leave it to
// Cloudflare (`none`: its p=reject is right for a domain nobody else sends from).
export function dmarcPlan (zone: string, records: DnsRecord[]): { action: 'keep' | 'create' | 'none', existing: DnsRecord[], reasons: string[] } {
  const existing = records.filter(r => r.name.toLowerCase() === `_dmarc.${zone}`)
  if (existing.length) return { action: 'keep', existing, reasons: [] }
  const reasons: string[] = []
  // A null MX (".") or an SPF of only «-all» declares that there is no mail.
  if (records.some(r => r.type === 'MX' && r.name.toLowerCase() === zone && plain(r).replace(/\.$/, ''))) reasons.push('MX')
  if (records.some(r => r.type === 'TXT' && r.name.toLowerCase() === zone && /^v=spf1(\s|$)/i.test(plain(r)) && !/^v=spf1\s+-all$/i.test(plain(r)))) reasons.push('SPF')
  // DKIM of subdomains counts: the root policy also applies to them.
  if (records.some(r => r.name.toLowerCase().includes('._domainkey.') && !r.name.toLowerCase().startsWith('cf-bounce._domainkey.'))) reasons.push('DKIM')
  return { action: reasons.length ? 'create' : 'none', existing, reasons }
}

// DNS goes with the environment's token, like the production step: the
// short-lived one only reads it.
async function dnsRecords (zoneId: string, query = ''): Promise<DnsRecord[]> {
  const all: DnsRecord[] = []
  for (let page = 1; ; page++) {
    const batch = await cloudflare<DnsRecord[]>(`/zones/${zoneId}/dns_records?per_page=100&page=${page}${query}`)
    all.push(...batch)
    if (batch.length < 100) return all
  }
}

// Creates p=none when needed and reads it back: without it, nothing is enabled.
async function prepareDmarc (ctx: Context, zone: string, zoneId: string) {
  const plan = dmarcPlan(zone, await dnsRecords(zoneId))
  if (plan.action === 'keep') ctx.done(`_dmarc.${zone} ya existe (${plan.existing.map(r => r.type).join(', ')}): se respeta`)
  if (plan.action !== 'create') return plan
  const why = `la zona ya tiene otro correo: ${plan.reasons.join(', ')}`
  if (!ctx.apply) {
    ctx.todo(`crear TXT _dmarc.${zone} = ${DMARC_NONE} antes de activar el envío (${why})`)
    return plan
  }
  await cloudflare(`/zones/${zoneId}/dns_records`, { method: 'POST', body: { type: 'TXT', name: `_dmarc.${zone}`, content: `"${DMARC_NONE}"`, ttl: 1 } })
  const saved = await dnsRecords(zoneId, `&type=TXT&name=_dmarc.${zone}`)
  if (!saved.some(r => plain(r) === DMARC_NONE)) throw new CliError(`_dmarc.${zone}: el TXT p=none no aparece tras crearlo; no se activa Email Sending`)
  ctx.done(`TXT _dmarc.${zone} = ${DMARC_NONE} (${why})`)
  return plan
}

// Cloudflare does not count a CNAME as an existing _dmarc and adds its TXT
// p=reject beside it: only that new record is removed.
async function removeAddedDmarc (ctx: Context, zone: string, zoneId: string, existing: DnsRecord[]) {
  if (!existing.length || existing.some(r => r.type === 'TXT')) return
  for (let check = 0; check < DMARC_CHECKS; check++) {
    if (check) await new Promise(resolve => setTimeout(resolve, Number(process.env.SOLEA_DMARC_WAIT_MS ?? 3000)))
    const added = await dnsRecords(zoneId, `&type=TXT&name=_dmarc.${zone}`)
    if (!added.length) continue
    for (const record of added) {
      if (!/^v=DMARC1;\s*p=reject;?$/i.test(plain(record))) {
        ctx.warn(`_dmarc.${zone}: ha aparecido un TXT junto al ${existing[0]!.type} (${plain(record)}); revisar a mano`)
        continue
      }
      await cloudflare(`/zones/${zoneId}/dns_records/${record.id}`, { method: 'DELETE' })
      ctx.done(`_dmarc.${zone}: quitado el TXT p=reject que añadió Cloudflare; manda el ${existing[0]!.type} anterior`)
    }
    return
  }
  ctx.warn(`_dmarc.${zone} es ${existing[0]!.type}: Cloudflare aún no ha añadido un TXT p=reject; repetir el paso mail en unos minutos para comprobarlo`)
}

async function temporaryToken (ctx: Context, zoneId: string, manager: string | undefined): Promise<{ token?: string, revoke: () => Promise<unknown> }> {
  if (!manager) return { revoke: async () => {} }
  const base = `/accounts/${ctx.project.account}/tokens`
  const expires = new Date(Date.now() + 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
  const created = await cloudflare<{ id: string, value: string }>(base, {
    method: 'POST',
    token: manager,
    body: {
      name: `solea mail ${ctx.project.name} (temporal)`,
      expires_on: expires,
      policies: [
        { effect: 'allow', resources: { [`com.cloudflare.api.account.${ctx.project.account}`]: '*' }, permission_groups: PERMISSIONS.account.map(id => ({ id })) },
        { effect: 'allow', resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: '*' }, permission_groups: PERMISSIONS.zone.map(id => ({ id })) }
      ]
    }
  })
  // A new token can take a few seconds to be accepted everywhere.
  await new Promise(resolve => setTimeout(resolve, Number(process.env.SOLEA_TOKEN_WAIT_MS ?? 3000)))
  return { token: created.value, revoke: () => cloudflare(`${base}/${created.id}`, { method: 'DELETE', token: manager }).catch(() => {}) }
}

export async function mail (ctx: Context, manager: string | undefined) {
  const { project } = ctx
  if (!ctx.domain) return ctx.done('correo de Cloudflare: sin dominio propio todavía (avisos por la cuenta de /admin/mail/ o la compartida)')
  if (!ctx.production) return ctx.need('Correo del dominio: --production --apply puede añadir MX, TXT y DKIM')
  const zone = ctx.domain.replace(/^www\./, '')
  const [found] = await cloudflare<Array<{ id: string }>>(`/zones?name=${zone}&account.id=${project.account}`)
  if (!found) return ctx.warn(`correo de Cloudflare: la zona ${zone} aún no está en la cuenta del proyecto (paso de producción)`)
  const temporary = await temporaryToken(ctx, found.id, ctx.apply ? manager : undefined)
  const token = temporary.token
  try {
    const subdomains = await cloudflare<Array<{ name: string, enabled: boolean }>>(`/zones/${found.id}/email/sending/subdomains`, { token })
    if (subdomains.some(item => item.name === zone && item.enabled)) {
      ctx.done(`Email Sending activo en ${zone}`)
      const dmarc = await dnsRecords(found.id, `&name=_dmarc.${zone}`)
      if (dmarc.some(r => r.type === 'TXT') && dmarc.some(r => r.type !== 'TXT')) ctx.warn(`_dmarc.${zone} tiene un TXT junto a otro tipo de registro (se contradicen); revisar a mano: ${dmarc.map(r => `${r.type} ${plain(r)}`).join(' | ')}`)
    } else {
      const dmarc = await prepareDmarc(ctx, zone, found.id)
      if (!ctx.apply) ctx.todo(`activar Cloudflare Email Sending en ${zone} (añade cf-bounce MX/TXT y DKIM${dmarc.action === 'none' ? '; y _dmarc p=reject, porque no hay otro correo' : ''})`)
      else {
        await cloudflare(`/zones/${found.id}/email/sending/subdomains`, { method: 'POST', token, body: { name: zone } })
        ctx.done(`Email Sending activado en ${zone} (tarda unos minutos)`)
        await removeAddedDmarc(ctx, zone, found.id, dmarc.existing)
      }
    }

    const sender = senderFor(zone)
    if (hasBinding(project.root, 'MAIL_SEND') && hasBinding(project.root, 'MAIL_CLOUDFLARE')) ctx.done('MAIL_SEND y MAIL_CLOUDFLARE en cloudflare.config.ts')
    else if (!ctx.apply) ctx.todo(`cloudflare.config.ts: MAIL_SEND y MAIL_CLOUDFLARE = ${sender}`)
    else {
      setBinding(project.root, 'MAIL_CLOUDFLARE', `bindings.text('${sender}')`)
      setBinding(project.root, 'MAIL_SEND', 'bindings.sendEmail()', 'Avisos de formularios por Cloudflare Email Sending desde el dominio propio.')
      ctx.done(`MAIL_SEND y MAIL_CLOUDFLARE = ${sender} (en el próximo despliegue)`)
    }

    const recipients = formRecipients(project.root)
    if (!recipients.length) return ctx.done('formularios sin destinatarios')
    const addresses = await cloudflare<Array<{ email: string, verified?: string | null }>>(`/accounts/${project.account}/email/routing/addresses?per_page=50`, { token })
    const report = recipientsReport(recipients, addresses)
    if (report.verified.length) ctx.done(`reciben por Cloudflare: ${report.verified.join(', ')}`)
    if (report.waiting.length) ctx.warn(`verificación sin confirmar (mientras, la cuenta de respaldo): ${report.waiting.join(', ')}`)
    if (!report.missing.length) return
    if (!ctx.apply || !ctx.verifyMails) return ctx.todo(`verificación de Cloudflare (es un correo al cliente: --apply --verify-mails) para ${report.missing.join(', ')}; mientras, la cuenta de respaldo`)
    for (const email of report.missing) await cloudflare(`/accounts/${project.account}/email/routing/addresses`, { method: 'POST', token, body: { email } })
    ctx.done(`verificación enviada a ${report.missing.join(', ')}`)
  } finally {
    await temporary.revoke()
  }
}

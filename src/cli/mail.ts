import { cloudflare, formRecipients, hasBinding, setBinding } from './project.ts'
import type { Context } from './provision.ts'

// Cloudflare Email Sending from the site's own domain (zone in the project's
// account): sending enabled on the zone (Cloudflare adds its cf-bounce records),
// MAIL_SEND + MAIL_CLOUDFLARE (forms@<zone>) in cloudflare.config.ts, and the
// form recipients compared with the account's verified addresses (on Workers
// Free only those receive Cloudflare mail; the rest go through a fallback
// account). Sending verification mails is mail to the client: only with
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
    if (subdomains.some(item => item.name === zone && item.enabled)) ctx.done(`Email Sending activo en ${zone}`)
    else if (!ctx.apply) ctx.todo(`activar Cloudflare Email Sending en ${zone} (añade cf-bounce MX/TXT y DKIM; _dmarc solo si no existe)`)
    else {
      await cloudflare(`/zones/${found.id}/email/sending/subdomains`, { method: 'POST', token, body: { name: zone } })
      ctx.done(`Email Sending activado en ${zone} (tarda unos minutos)`)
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

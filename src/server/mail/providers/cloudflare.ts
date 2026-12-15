// Cloudflare Email Sending through the Worker's `send_email` binding
// (MAIL_SEND). The sender domain must be onboarded for sending in the same
// Cloudflare account; on Workers Free only verified destination addresses of
// the account receive mail (others: E_RECIPIENT_PLAN_RESTRICTED).
//
// Outcomes follow forms/providers/errors.js. The binding throws an Error with a
// string `code`. Rejections before acceptance (validation, sender, recipient,
// plan, limits) sent nothing: `retry` for limits and onboarding in progress,
// `fatal` otherwise, so the job can move to the next account of its chain. An
// internal error, an error without a code or a lost connection is `ambiguous`.
import { validAddress } from '../../forms/mime.ts'
import { DeliveryError } from '../../forms/providers/errors.ts'
import type { MailProvider } from '../../types.ts'
import { accountFor, checkSize, recipients } from './http.ts'

export const CLOUDFLARE_BINDING = 'MAIL_SEND'

const RETRY = new Set(['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED', 'E_EMAIL_SENDING_NOT_READY'])
const FATAL = new Set([
  'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_TOO_MANY_RECIPIENTS', 'E_TOO_MANY_ATTACHMENTS', 'E_CONTENT_TOO_LARGE',
  'E_SENDER_NOT_VERIFIED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_SENDER_DOMAIN_NOT_CONFIGURED',
  'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_PLAN_RESTRICTED', 'E_RECIPIENT_SUPPRESSED', 'E_ACCOUNT_SUSPENDED',
  'E_DELIVERY_FAILED', 'E_HEADER_NOT_ALLOWED', 'E_HEADER_USE_API_FIELD', 'E_HEADER_VALUE_INVALID',
  'E_HEADER_VALUE_TOO_LONG', 'E_HEADER_NAME_INVALID', 'E_HEADERS_TOO_LARGE', 'E_HEADERS_TOO_MANY'
])

const cleanName = (name: unknown) => String(name || '').replace(/[\r\n"\\<>]/g, ' ').trim().slice(0, 80)

export function classifyCloudflareError (error: unknown) {
  const code = typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : ''
  const slug = code.replace(/^E_/, '').toLowerCase()
  if (RETRY.has(code)) return new DeliveryError(`cloudflare_${slug}`, 'retry')
  if (FATAL.has(code)) return new DeliveryError(`cloudflare_${slug}`, 'fatal')
  // A malformed call is rejected locally before anything leaves the Worker.
  if (error instanceof TypeError && !code) return new DeliveryError('cloudflare_invalid_call', 'fatal')
  return new DeliveryError(code ? `cloudflare_send_ambiguous_${slug}` : 'cloudflare_send_ambiguous', 'ambiguous')
}

export function createCloudflareProvider (): MailProvider {
  return {
    name: 'cloudflare',
    async send ({ env, authority, message, beforeSend }) {
      const binding = env[CLOUDFLARE_BINDING]
      if (typeof binding?.send !== 'function') throw new DeliveryError('cloudflare_binding_missing', 'fatal')
      const account = await accountFor(env, authority)
      const { to, bcc } = recipients(message, account.sender)
      checkSize('cloudflare', message.attachments)
      const name = cleanName(account.senderName || message.fromName)
      const body: EmailMessageBuilder = {
        from: name ? { email: account.sender, name } : account.sender,
        to,
        ...(bcc.length ? { bcc } : {}),
        ...(message.replyTo && validAddress(message.replyTo) ? { replyTo: message.replyTo } : {}),
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.attachments?.length
          ? { attachments: message.attachments.map(file => ({ content: file.bytes, filename: file.name, type: file.type || 'application/octet-stream', disposition: 'attachment' as const })) }
          : {})
      }
      await beforeSend()
      let result
      try {
        result = await binding.send(body)
      } catch (error) {
        throw classifyCloudflareError(error)
      }
      if (typeof result?.messageId === 'string' && result.messageId) return { ref: result.messageId.slice(0, 200) }
      throw new DeliveryError('cloudflare_send_ambiguous', 'ambiguous')
    }
  }
}

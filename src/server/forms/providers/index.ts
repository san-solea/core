// Compatibility entry: forms now send through the site mailer (mail/index.js),
// which owns every provider (hold, gmail, brevo, smtp2go, smtp, resend, cloudflare).
import type { Connect, Env, Fetch, FormSpec } from '../../types.ts'
import type { Mailer } from '../../mail/index.ts'
import { FormsError } from '../http.ts'
import { createMailer } from '../../mail/index.ts'
import { DeliveryError } from './errors.ts'

export { DeliveryError }

export function createProviders ({ fetch = globalThis.fetch, connect }: { fetch?: Fetch, connect?: Connect } = {}) {
  return createMailer({ fetch, connect })
}

// Authority of the owner channel for one form spec; throws 503 without one.
export async function resolveAuthority (env: Env, spec: Pick<FormSpec, 'account'>, mailer: Mailer) {
  if (env.FORMS_PROVIDER === 'hold') return { provider: 'hold', fingerprint: 'hold' }
  const authority = await mailer.resolve(env, 'forms.owner', { account: spec.account || '' })
  if (!authority) throw new FormsError('forms_unavailable', 503)
  return authority
}

// `retry`: nothing was delivered, try later. `ambiguous`: the provider may have
// accepted it, so hold for a human (never resend automatically). `hold`: keep
// the job durable without effects. `fatal`: will not succeed as configured.
import type { DeliveryKind } from '../../types.ts'

export class DeliveryError extends Error {
  code: string
  kind: DeliveryKind
  // Set by Drive calls that the token no longer authorizes.
  unauthorized?: boolean

  constructor (code: string, kind: DeliveryKind) {
    super(code)
    this.code = code
    this.kind = kind
  }
}

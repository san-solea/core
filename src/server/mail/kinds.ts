// Kinds of site mail. Each kind can be routed to its own account from the
// panel («Correo»); unrouted kinds use the default account. A new feature that
// sends mail registers its kind here (id stable: it is stored in D1).
export const DEFAULT_ROUTE = 'default'
// Explicit Gmail account for form files and invoice copies.
export const DRIVE_KIND = 'drive'

export interface MailKind {
  id: string
  label: { es: string, en: string }
  group: string
  gmailOnly: boolean
}

const kinds = new Map<string, Readonly<MailKind>>()

export function registerMailKind ({ id, es, en, group = 'other', gmailOnly = false }: { id: string, es: string, en: string, group?: string, gmailOnly?: boolean }): void {
  if (!/^[a-z][a-z0-9_.-]{1,40}$/.test(id) || id === DEFAULT_ROUTE) throw new Error(`mail_kind_invalid:${id}`)
  kinds.set(id, Object.freeze({ id, label: { es, en }, group, gmailOnly }))
}

export function mailKinds (): Readonly<MailKind>[] {
  return [...kinds.values()]
}

export function isMailKind (id: string): boolean {
  return kinds.has(id)
}

registerMailKind({ id: 'forms.owner', group: 'forms', es: 'Avisos de formularios (a ti)', en: 'Form notices (to you)' })
registerMailKind({ id: 'forms.visitor', group: 'forms', es: 'Confirmación a quien envía el formulario', en: 'Confirmation to the visitor' })
registerMailKind({ id: 'commerce.merchant', group: 'commerce', es: 'Avisos de pedidos (a la tienda)', en: 'Order notices (to the shop)' })
registerMailKind({ id: 'commerce.buyer', group: 'commerce', es: 'Correos al comprador (confirmación, envío, factura)', en: 'Buyer mail (confirmation, shipping, invoice)' })
registerMailKind({ id: DRIVE_KIND, group: 'files', gmailOnly: true, es: 'Archivos en Drive (formularios y copia de facturas)', en: 'Files in Drive (form files and invoice copies)' })
registerMailKind({ id: 'publish.notice', es: 'Avisos del CMS: un cambio que no se ha publicado', en: 'CMS notices: a change that was not published' })
registerMailKind({ id: 'access.code', es: 'Códigos para entrar en el panel', en: 'Codes to sign in to the panel' })

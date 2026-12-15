// Interface texts of `<Form>`; the project can override any of them per form.
export interface Messages {
  send: string
  sending: string
  ok: string
  wrong: string
  required: string
  email: string
  phone: string
  consent: string
  consentRequired: string
  fileSize: string
  filesSize: string
  fileCount: string
  remove: string
}

export const messages: Record<string, Messages> = {
  es: {
    send: 'Enviar',
    sending: 'Enviando',
    ok: 'Enviado correctamente',
    wrong: 'No se pudo enviar',
    required: 'Campo obligatorio',
    email: 'Correo no válido',
    phone: 'Teléfono no válido',
    consent: 'Acepto la política de privacidad',
    consentRequired: 'Debes aceptar la política de privacidad',
    fileSize: 'Archivo demasiado grande (máximo {s} MB)',
    filesSize: 'Los archivos superan el total permitido ({s} MB)',
    fileCount: 'Demasiados archivos (máximo {s})',
    remove: 'Quitar'
  },
  en: {
    send: 'Send',
    sending: 'Sending',
    ok: 'Sent successfully',
    wrong: 'It could not be sent',
    required: 'Required field',
    email: 'Invalid email',
    phone: 'Invalid phone number',
    consent: 'I accept the privacy policy',
    consentRequired: 'You must accept the privacy policy',
    fileSize: 'File too large (maximum {s} MB)',
    filesSize: 'Files exceed the allowed total ({s} MB)',
    fileCount: 'Too many files (maximum {s})',
    remove: 'Remove'
  }
}

export function messagesFor (lang: string, overrides: Partial<Messages> = {}): Messages {
  return { ...(messages[lang.split('-')[0]] ?? messages.en), ...overrides }
}

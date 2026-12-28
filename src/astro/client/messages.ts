// Interface texts of `<Form>`; the project can override any of them per form.
export interface Messages {
  send: string
  sending: string
  ok: string
  wrong: string
  // Why it could not be sent: no connection (the copy will be sent later / nothing is kept),
  // too many in a row, a file the server refuses, anything else.
  offline: string
  network: string
  busy: string
  fileRejected: string
  retry: string
  // Sent without the script: the text arrived, the file did not.
  fileUnsent: string
  required: string
  // `requireOneOf` without its own text; `{s}` are the labels.
  oneOf: string
  email: string
  phone: string
  consent: string
  consentRequired: string
  fileSize: string
  filesSize: string
  fileCount: string
  remove: string
  // Link of the page that answers when the script did not run.
  back: string
  // Same page, when the visitor has to complete the form.
  goBack: string
}

export const messages: Record<string, Messages> = {
  es: {
    send: 'Enviar',
    sending: 'Enviando',
    ok: 'Enviado correctamente',
    wrong: 'No se pudo enviar',
    offline: 'Parece que no hay conexión. El mensaje queda guardado en este dispositivo y se enviará solo en cuanto la recuperes con esta página abierta, o la próxima vez que la abras.',
    network: 'Parece que no hay conexión. Compruébala y vuelve a intentarlo.',
    busy: 'Has hecho varios envíos seguidos. Espera unos minutos y vuelve a intentarlo.',
    fileRejected: 'El archivo es demasiado grande o de un tipo que no se admite.',
    retry: 'Vuelve a intentarlo en unos minutos.',
    fileUnsent: 'El archivo no se ha podido enviar desde este navegador: solo ha llegado su nombre.',
    required: 'Campo obligatorio',
    oneOf: 'Rellena al menos uno de estos campos: {s}',
    email: 'Correo no válido',
    phone: 'Teléfono no válido',
    consent: 'Acepto la política de privacidad',
    consentRequired: 'Debes aceptar la política de privacidad',
    fileSize: 'Archivo demasiado grande (máximo {s} MB)',
    filesSize: 'Los archivos superan el total permitido ({s} MB)',
    fileCount: 'Demasiados archivos (máximo {s})',
    remove: 'Quitar',
    back: 'Volver a la web',
    goBack: 'Tu mensaje no se ha enviado: vuelve atrás en el navegador, complétalo y envíalo otra vez.'
  },
  en: {
    send: 'Send',
    sending: 'Sending',
    ok: 'Sent successfully',
    wrong: 'It could not be sent',
    offline: 'There seems to be no connection. Your message is saved on this device and will be sent as soon as you are back online with this page open, or the next time you open it.',
    network: 'There seems to be no connection. Check it and try again.',
    busy: 'You have sent several messages in a row. Wait a few minutes and try again.',
    fileRejected: 'The file is too large or of a type that is not accepted.',
    retry: 'Try again in a few minutes.',
    fileUnsent: 'The file could not be sent from this browser: only its name arrived.',
    required: 'Required field',
    oneOf: 'Fill in at least one of these fields: {s}',
    email: 'Invalid email',
    phone: 'Invalid phone number',
    consent: 'I accept the privacy policy',
    consentRequired: 'You must accept the privacy policy',
    fileSize: 'File too large (maximum {s} MB)',
    filesSize: 'Files exceed the allowed total ({s} MB)',
    fileCount: 'Too many files (maximum {s})',
    remove: 'Remove',
    back: 'Back to the website',
    goBack: 'Your message has not been sent: go back in your browser, complete it and send it again.'
  },
  de: {
    send: 'Senden',
    sending: 'Wird gesendet',
    ok: 'Erfolgreich gesendet',
    wrong: 'Senden nicht möglich',
    offline: 'Es besteht offenbar keine Verbindung. Ihre Nachricht ist auf diesem Gerät gespeichert und wird gesendet, sobald Sie mit dieser Seite wieder online sind oder sie das nächste Mal öffnen.',
    network: 'Es besteht offenbar keine Verbindung. Bitte prüfen Sie sie und versuchen Sie es erneut.',
    busy: 'Sie haben mehrere Nachrichten hintereinander gesendet. Bitte warten Sie einige Minuten und versuchen Sie es erneut.',
    fileRejected: 'Die Datei ist zu groß oder der Dateityp ist nicht erlaubt.',
    retry: 'Bitte versuchen Sie es in einigen Minuten erneut.',
    fileUnsent: 'Die Datei konnte von diesem Browser nicht gesendet werden: Nur ihr Name ist angekommen.',
    required: 'Pflichtfeld',
    oneOf: 'Bitte füllen Sie mindestens eines dieser Felder aus: {s}',
    email: 'Ungültige E-Mail-Adresse',
    phone: 'Ungültige Telefonnummer',
    consent: 'Ich akzeptiere die Datenschutzerklärung',
    consentRequired: 'Bitte akzeptieren Sie die Datenschutzerklärung',
    fileSize: 'Datei zu groß (maximal {s} MB)',
    filesSize: 'Die Dateien überschreiten die erlaubte Gesamtgröße ({s} MB)',
    fileCount: 'Zu viele Dateien (maximal {s})',
    remove: 'Entfernen',
    back: 'Zurück zur Website',
    goBack: 'Ihre Nachricht wurde nicht gesendet: Gehen Sie im Browser zurück, ergänzen Sie sie und senden Sie sie erneut.'
  },
  ca: {
    send: 'Envia',
    sending: 'S’està enviant',
    ok: 'Enviat correctament',
    wrong: 'No s’ha pogut enviar',
    offline: 'Sembla que no hi ha connexió. El missatge queda desat en aquest dispositiu i s’enviarà tot sol quan la recuperis amb aquesta pàgina oberta, o la propera vegada que l’obris.',
    network: 'Sembla que no hi ha connexió. Comprova-la i torna-ho a provar.',
    busy: 'Has fet diversos enviaments seguits. Espera uns minuts i torna-ho a provar.',
    fileRejected: 'El fitxer és massa gran o d’un tipus que no s’admet.',
    retry: 'Torna-ho a provar d’aquí a uns minuts.',
    fileUnsent: 'El fitxer no s’ha pogut enviar des d’aquest navegador: només n’ha arribat el nom.',
    required: 'Camp obligatori',
    oneOf: 'Omple almenys un d’aquests camps: {s}',
    email: 'Correu no vàlid',
    phone: 'Telèfon no vàlid',
    consent: 'Accepto la política de privacitat',
    consentRequired: 'Has d’acceptar la política de privacitat',
    fileSize: 'Fitxer massa gran (màxim {s} MB)',
    filesSize: 'Els fitxers superen el total permès ({s} MB)',
    fileCount: 'Massa fitxers (màxim {s})',
    remove: 'Treu',
    back: 'Torna al web',
    goBack: 'El missatge no s’ha enviat: torna enrere al navegador, completa’l i envia’l un altre cop.'
  },
  fr: {
    send: 'Envoyer',
    sending: 'Envoi en cours',
    ok: 'Message envoyé',
    wrong: 'L’envoi a échoué',
    offline: 'Il semble que vous soyez hors connexion. Le message est conservé sur cet appareil et partira dès le retour de la connexion, avec cette page ouverte ou à votre prochaine visite.',
    network: 'Il semble que vous soyez hors connexion. Vérifiez-la et réessayez.',
    busy: 'Vous avez envoyé plusieurs messages de suite. Attendez quelques minutes et réessayez.',
    fileRejected: 'Le fichier est trop volumineux ou d’un type non accepté.',
    retry: 'Réessayez dans quelques minutes.',
    fileUnsent: 'Le fichier n’a pas pu être envoyé depuis ce navigateur : seul son nom est arrivé.',
    required: 'Champ obligatoire',
    oneOf: 'Remplissez au moins un de ces champs : {s}',
    email: 'E-mail non valide',
    phone: 'Téléphone non valide',
    consent: 'J’accepte la politique de confidentialité',
    consentRequired: 'Vous devez accepter la politique de confidentialité',
    fileSize: 'Fichier trop volumineux (maximum {s} Mo)',
    filesSize: 'Les fichiers dépassent la taille totale autorisée ({s} Mo)',
    fileCount: 'Trop de fichiers (maximum {s})',
    remove: 'Supprimer',
    back: 'Retour au site',
    goBack: 'Votre message n’a pas été envoyé : revenez en arrière dans le navigateur, complétez-le et renvoyez-le.'
  }
}

export function messagesFor (lang: string, overrides: Partial<Messages> = {}): Messages {
  return { ...(messages[lang.split('-')[0]] ?? messages.en), ...overrides }
}

// Texts of the engine on Stripe's page. The rest of what the buyer reads belongs to each site.
const PAYMENT_PAGE = {
  es: { tax: 'IVA', quote: 'Presupuesto', shipping: 'Envío', recipientPhone: 'Teléfono de quien recibe (si no eres tú)', deliveryNotes: 'Indicaciones para el repartidor', phoneNote: 'Te pedimos el teléfono para que la empresa de reparto pueda contactarte si lo necesita para la entrega.', idDocument: 'DNI, NIE o NIF (lo pide la aduana)', postalNote: 'El envío está calculado para el código postal {postal}. Con otro, revisaremos el pedido antes de enviarlo.' },
  en: { tax: 'VAT', quote: 'Quote', shipping: 'Shipping', recipientPhone: 'Recipient phone (if not you)', deliveryNotes: 'Notes for the courier', phoneNote: 'We ask for your phone number so the courier can contact you if needed for delivery.', idDocument: 'DNI, NIE or NIF (customs ask for it)', postalNote: 'Shipping was calculated for postcode {postal}. With another one, we will review the order before sending it.' },
  de: { tax: 'MwSt.', quote: 'Angebot', shipping: 'Versand', recipientPhone: 'Telefon des Empfängers (falls nicht du)', deliveryNotes: 'Hinweise für den Zusteller', phoneNote: 'Wir fragen nach deiner Telefonnummer, damit der Zusteller dich bei Bedarf für die Lieferung kontaktieren kann.', idDocument: 'DNI, NIE oder NIF (für den Zoll)', postalNote: 'Der Versand wurde für die Postleitzahl {postal} berechnet. Bei einer anderen prüfen wir die Bestellung vor dem Versand.' },
  fr: { tax: 'TVA', quote: 'Devis', shipping: 'Livraison', recipientPhone: 'Téléphone du destinataire (si ce n’est pas vous)', deliveryNotes: 'Instructions pour le livreur', phoneNote: 'Nous demandons votre téléphone pour que le transporteur puisse vous contacter si nécessaire pour la livraison.', idDocument: 'DNI, NIE ou NIF (demandé par la douane)', postalNote: 'La livraison est calculée pour le code postal {postal}. Avec un autre, nous vérifierons la commande avant l’envoi.' },
  it: { tax: 'IVA', quote: 'Preventivo', shipping: 'Spedizione', recipientPhone: 'Telefono di chi riceve (se non sei tu)', deliveryNotes: 'Indicazioni per il corriere', phoneNote: 'Ti chiediamo il telefono perché il corriere possa contattarti, se serve, per la consegna.', idDocument: 'DNI, NIE o NIF (lo chiede la dogana)', postalNote: 'La spedizione è calcolata per il codice postale {postal}. Con un altro, controlleremo l’ordine prima di spedirlo.' },
  pt: { tax: 'IVA', quote: 'Orçamento', shipping: 'Envio', recipientPhone: 'Telefone de quem recebe (se não fores tu)', deliveryNotes: 'Indicações para o estafeta', phoneNote: 'Pedimos o teu telefone para que a transportadora te possa contactar, se for preciso, para a entrega.', idDocument: 'DNI, NIE ou NIF (pedido pela alfândega)', postalNote: 'O envio está calculado para o código postal {postal}. Com outro, vamos rever a encomenda antes de a enviar.' }
}

export type ShopLocale = keyof typeof PAYMENT_PAGE
export const LOCALES: readonly string[] = Object.keys(PAYMENT_PAGE)

export function supportedLocale (value: unknown): ShopLocale | null {
  return typeof value === 'string' && Object.hasOwn(PAYMENT_PAGE, value) ? value as ShopLocale : null
}

export function paymentPageText (locale: ShopLocale | null) {
  return PAYMENT_PAGE[locale ?? 'en']
}

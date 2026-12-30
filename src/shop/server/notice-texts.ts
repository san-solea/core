import type { NoticeKind } from '../types.ts'

// What the engine writes in its mails when the project has no text of its own (`notices.texts`).

export interface BuyerText {
  greeting: (name: string) => string
  subject: Record<NoticeKind, string>
  intro: Record<NoticeKind, string>
  reply: string
  items: string
  shipping: string
  tax: string
  taxIncluded: string
  total: string
  shipTo: string
  carrier: string
  tracking: string
  refunded: string
  order: string
  // The mail that carries a document: subject, before its number, and what it says.
  document: Record<'invoice' | 'credit', [string, string]>
  number: string
  discount: string
  quote: string
  // Reminder of an unfinished purchase (recovery.ts).
  recovery: Record<'subject' | 'intro' | 'button' | 'help' | 'why', string>
}

const BUYER: Record<string, BuyerText> = {
  es: {
    greeting: name => name ? `Hola, ${name}:` : 'Hola:',
    subject: { paid: 'Hemos recibido tu pedido', shipped: 'Tu pedido está en camino', refunded: 'Hemos devuelto dinero de tu pedido' },
    intro: { paid: 'Gracias por tu compra. Hemos recibido el pago de tu pedido.', shipped: 'Hemos enviado tu pedido.', refunded: 'Te hemos devuelto dinero de tu pedido. Llegará al mismo medio de pago en unos días.' },
    reply: 'Si necesitas algo, responde a este correo.',
    items: 'Artículos', shipping: 'Envío', tax: 'IVA', taxIncluded: 'IVA incluido', total: 'Total', shipTo: 'Dirección de envío', carrier: 'Transportista', tracking: 'Seguimiento', refunded: 'Devuelto', order: 'Pedido',
    document: { invoice: ['Factura', 'Te enviamos la factura de tu pedido en el archivo adjunto.'], credit: ['Factura de la devolución', 'Te enviamos la factura de la devolución de tu pedido en el archivo adjunto.'] }, number: 'Número',
    discount: 'Descuento', quote: 'Presupuesto',
    recovery: {
      subject: '¿Te ayudamos a terminar tu compra?',
      intro: 'Te quedaste a medias con tu compra. Te hemos guardado el carrito: puedes terminarla con el botón de abajo.',
      button: 'Terminar la compra',
      help: '¿Tienes alguna duda sobre el pedido, el envío o el pago? Responde a este correo y te ayudamos.',
      why: 'Te escribimos porque dejaste tu correo para que te avisáramos si no terminabas la compra. Es el único aviso que recibirás sobre este carrito.'
    }
  },
  en: {
    greeting: name => name ? `Hello ${name},` : 'Hello,',
    subject: { paid: 'We received your order', shipped: 'Your order is on its way', refunded: 'We have refunded part of your order' },
    intro: { paid: 'Thank you for your purchase. We have received the payment for your order.', shipped: 'We have shipped your order.', refunded: 'We have refunded money from your order. It will reach the same payment method within a few days.' },
    reply: 'If you need anything, reply to this email.',
    items: 'Items', shipping: 'Shipping', tax: 'VAT', taxIncluded: 'VAT included', total: 'Total', shipTo: 'Shipping address', carrier: 'Carrier', tracking: 'Tracking', refunded: 'Refunded', order: 'Order',
    document: { invoice: ['Invoice', 'The invoice of your order is attached.'], credit: ['Refund document', 'The document for the refund of your order is attached.'] }, number: 'Number',
    discount: 'Discount', quote: 'Quote',
    recovery: {
      subject: 'Can we help you finish your order?',
      intro: 'You did not finish your order. We have saved your cart: you can complete it with the button below.',
      button: 'Finish my order',
      help: 'Any questions about the order, shipping or payment? Reply to this email and we will help.',
      why: 'We are writing because you left your email so we could remind you if you did not finish your order. This is the only reminder you will get about this cart.'
    }
  },
  de: {
    greeting: name => name ? `Hallo ${name},` : 'Hallo,',
    subject: { paid: 'Wir haben deine Bestellung erhalten', shipped: 'Deine Bestellung ist unterwegs', refunded: 'Erstattung zu deiner Bestellung' },
    intro: { paid: 'Danke für deinen Einkauf. Wir haben die Zahlung für deine Bestellung erhalten.', shipped: 'Wir haben deine Bestellung verschickt.', refunded: 'Wir haben dir Geld aus deiner Bestellung erstattet. Es geht in einigen Tagen auf demselben Zahlungsmittel ein.' },
    reply: 'Wenn du etwas brauchst, antworte einfach auf diese E-Mail.',
    items: 'Artikel', shipping: 'Versand', tax: 'MwSt.', taxIncluded: 'Inkl. MwSt.', total: 'Gesamt', shipTo: 'Lieferadresse', carrier: 'Versanddienst', tracking: 'Sendungsverfolgung', refunded: 'Erstattet', order: 'Bestellung',
    document: { invoice: ['Rechnung', 'Im Anhang findest du die Rechnung zu deiner Bestellung.'], credit: ['Beleg zur Erstattung', 'Im Anhang findest du den Beleg zur Erstattung deiner Bestellung.'] }, number: 'Nummer',
    discount: 'Rabatt', quote: 'Angebot',
    recovery: {
      subject: 'Können wir dir helfen, deinen Einkauf abzuschließen?',
      intro: 'Du hast deinen Einkauf nicht abgeschlossen. Wir haben deinen Warenkorb gespeichert: Du kannst ihn mit dem Button unten abschließen.',
      button: 'Einkauf abschließen',
      help: 'Hast du Fragen zur Bestellung, zum Versand oder zur Zahlung? Antworte auf diese E-Mail und wir helfen dir.',
      why: 'Wir schreiben dir, weil du deine E-Mail-Adresse hinterlassen hast, damit wir dich erinnern, falls du den Einkauf nicht abschließt. Das ist die einzige Erinnerung zu diesem Warenkorb.'
    }
  },
  fr: {
    greeting: name => name ? `Bonjour ${name},` : 'Bonjour,',
    subject: { paid: 'Nous avons reçu votre commande', shipped: 'Votre commande est en route', refunded: 'Remboursement de votre commande' },
    intro: { paid: 'Merci pour votre achat. Nous avons bien reçu le paiement de votre commande.', shipped: 'Nous avons expédié votre commande.', refunded: 'Nous vous avons remboursé une somme de votre commande. Elle arrivera sur le même moyen de paiement d’ici quelques jours.' },
    reply: 'Pour toute question, répondez à cet e-mail.',
    items: 'Articles', shipping: 'Livraison', tax: 'TVA', taxIncluded: 'TVA incluse', total: 'Total', shipTo: 'Adresse de livraison', carrier: 'Transporteur', tracking: 'Suivi', refunded: 'Remboursé', order: 'Commande',
    document: { invoice: ['Facture', 'Vous trouverez en pièce jointe la facture de votre commande.'], credit: ['Document de remboursement', 'Vous trouverez en pièce jointe le document relatif au remboursement de votre commande.'] }, number: 'Numéro',
    discount: 'Remise', quote: 'Devis',
    recovery: {
      subject: 'Pouvons-nous vous aider à finaliser votre achat ?',
      intro: 'Vous n’avez pas terminé votre achat. Nous avons conservé votre panier : vous pouvez le finaliser avec le bouton ci-dessous.',
      button: 'Finaliser mon achat',
      help: 'Une question sur la commande, la livraison ou le paiement ? Répondez à cet e-mail et nous vous aiderons.',
      why: 'Nous vous écrivons parce que vous avez laissé votre adresse pour être prévenu si vous ne terminiez pas votre achat. C’est le seul rappel que vous recevrez pour ce panier.'
    }
  },
  it: {
    greeting: name => name ? `Ciao ${name},` : 'Ciao,',
    subject: { paid: 'Abbiamo ricevuto il tuo ordine', shipped: 'Il tuo ordine è in viaggio', refunded: 'Rimborso del tuo ordine' },
    intro: { paid: 'Grazie per il tuo acquisto. Abbiamo ricevuto il pagamento del tuo ordine.', shipped: 'Abbiamo spedito il tuo ordine.', refunded: 'Ti abbiamo rimborsato una somma del tuo ordine. Arriverà sullo stesso metodo di pagamento entro qualche giorno.' },
    reply: 'Se hai bisogno di qualcosa, rispondi a questa email.',
    items: 'Articoli', shipping: 'Spedizione', tax: 'IVA', taxIncluded: 'IVA inclusa', total: 'Totale', shipTo: 'Indirizzo di spedizione', carrier: 'Corriere', tracking: 'Tracciamento', refunded: 'Rimborsato', order: 'Ordine',
    document: { invoice: ['Fattura', 'In allegato trovi la fattura del tuo ordine.'], credit: ['Documento di rimborso', 'In allegato trovi il documento relativo al rimborso del tuo ordine.'] }, number: 'Numero',
    discount: 'Sconto', quote: 'Preventivo',
    recovery: {
      subject: 'Ti aiutiamo a completare l’acquisto?',
      intro: 'Non hai completato l’acquisto. Abbiamo salvato il tuo carrello: puoi completarlo con il pulsante qui sotto.',
      button: 'Completa l’acquisto',
      help: 'Hai domande sull’ordine, sulla spedizione o sul pagamento? Rispondi a questa email e ti aiutiamo.',
      why: 'Ti scriviamo perché hai lasciato la tua email per ricevere un avviso se non completavi l’acquisto. È l’unico avviso che riceverai per questo carrello.'
    }
  },
  pt: {
    greeting: name => name ? `Olá ${name},` : 'Olá,',
    subject: { paid: 'Recebemos a tua encomenda', shipped: 'A tua encomenda está a caminho', refunded: 'Reembolso da tua encomenda' },
    intro: { paid: 'Obrigado pela tua compra. Recebemos o pagamento da tua encomenda.', shipped: 'Enviámos a tua encomenda.', refunded: 'Devolvemos-te dinheiro da tua encomenda. Chega ao mesmo meio de pagamento dentro de alguns dias.' },
    reply: 'Se precisares de alguma coisa, responde a este e-mail.',
    items: 'Artigos', shipping: 'Envio', tax: 'IVA', taxIncluded: 'IVA incluído', total: 'Total', shipTo: 'Morada de envio', carrier: 'Transportadora', tracking: 'Seguimento', refunded: 'Reembolsado', order: 'Encomenda',
    document: { invoice: ['Fatura', 'Enviamos em anexo a fatura da tua encomenda.'], credit: ['Documento de reembolso', 'Enviamos em anexo o documento do reembolso da tua encomenda.'] }, number: 'Número',
    discount: 'Desconto', quote: 'Orçamento',
    recovery: {
      subject: 'Podemos ajudar-te a terminar a compra?',
      intro: 'Não terminaste a tua compra. Guardámos o teu carrinho: podes concluí-la com o botão abaixo.',
      button: 'Terminar a compra',
      help: 'Tens alguma dúvida sobre a encomenda, o envio ou o pagamento? Responde a este e-mail e ajudamos-te.',
      why: 'Escrevemos-te porque deixaste o teu e-mail para te avisarmos se não terminasses a compra. É o único aviso que vais receber sobre este carrinho.'
    }
  }
}

export const buyerText = (language: string): BuyerText => Object.hasOwn(BUYER, language) ? BUYER[language] : BUYER.en

export interface MerchantText {
  // By event: subject and what to do.
  events: Record<string, [string, string]>
  buyer: string
  name: string
  email: string
  phone: string
  company: string
  taxId: string
  taxAddress: string
  idDocument: string
  // Things to do by hand before sending the order.
  reserve: string
  wrongDocument: string
  face: string
  recipientPhone: string
  notes: string
  place: string
  payment: string
  transfer: string
  noDetails: string
  panel: string
}

const MERCHANT: Record<string, MerchantText> = {
  es: {
    events: {
      'payment.paid': ['Nuevo pedido', 'El pago está hecho. Ya puedes prepararlo.'],
      'payment.awaiting_address': ['Pedido pagado sin dirección', 'El pago está hecho, pero no ha llegado la dirección. Mírala en Stripe antes de prepararlo.'],
      'payment.destination_review': ['Pedido pagado: revisa el destino', 'La dirección no es la que se usó para calcular el envío. Revísalo en el panel antes de prepararlo.'],
      'payment.inventory_exception': ['Pedido pagado: revisa las existencias', 'El pago llegó cuando ya no había unidades reservadas, o se ha devuelto una parte desde Stripe. Revísalo en el panel antes de prepararlo.'],
      'payment.partially_refunded': ['Reembolso parcial', 'Se ha devuelto una parte del importe de este pedido.'],
      'payment.refunded': ['Pedido reembolsado', 'Se ha devuelto todo el importe de este pedido.']
    },
    buyer: 'Comprador', name: 'Nombre', email: 'Correo', phone: 'Teléfono', company: 'Empresa', taxId: 'NIF', taxAddress: 'Dirección fiscal', idDocument: 'DNI, NIE o NIF', recipientPhone: 'Teléfono de entrega', notes: 'Indicaciones', place: 'Destino', payment: 'Pago en Stripe', transfer: 'Forma de pago',
    reserve: 'El transportista no dio su precio y se cobró la tarifa de reserva. Mira cuánto cuesta el envío antes de contratarlo.',
    wrongDocument: 'El DNI, NIE o NIF falta o no es correcto. Pídeselo al comprador antes de enviar: lo exige la aduana.',
    face: 'Es para una administración pública y necesita la factura por FACe. Se presenta a mano: pídele los códigos DIR3.',
    noDetails: 'El nombre, el contacto y la dirección están en el panel.',
    panel: 'Abrir el pedido'
  },
  en: {
    events: {
      'payment.paid': ['New order', 'It is paid. You can prepare it.'],
      'payment.awaiting_address': ['Paid order without an address', 'It is paid, but the address has not arrived. Look it up in Stripe before preparing it.'],
      'payment.destination_review': ['Paid order: check the destination', 'The address is not the one its shipping was calculated for. Check it in the panel before preparing it.'],
      'payment.inventory_exception': ['Paid order: check the stock', 'The payment arrived when its units were no longer reserved, or part of it was refunded from Stripe. Check it in the panel before preparing it.'],
      'payment.partially_refunded': ['Partial refund', 'Part of the amount of this order has been refunded.'],
      'payment.refunded': ['Order refunded', 'The whole amount of this order has been refunded.']
    },
    buyer: 'Buyer', name: 'Name', email: 'Email', phone: 'Phone', company: 'Company', taxId: 'Tax ID', taxAddress: 'Tax address', idDocument: 'DNI, NIE or NIF', recipientPhone: 'Delivery phone', notes: 'Delivery notes', place: 'Destination', payment: 'Payment in Stripe', transfer: 'Payment method',
    reserve: 'The carrier gave no price and the fallback rate was charged. Check what the shipping costs before booking it.',
    wrongDocument: 'The DNI, NIE or NIF is missing or wrong. Ask the buyer before shipping: customs require it.',
    face: 'It is for a public body that needs the invoice through FACe. It is sent by hand: ask for its DIR3 codes.',
    noDetails: 'Name, contact and address are in the panel.',
    panel: 'Open the order'
  }
}

export const merchantText = (language: string): MerchantText => Object.hasOwn(MERCHANT, language) ? MERCHANT[language] : MERCHANT.es

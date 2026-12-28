// Texts of the cart. A site changes any of them, or adds its language, in `initCart(storefront, { messages })`.
export interface CartMessages {
  added: string
  removed: string
  updated: string
  emptied: string
  free: string
  onRequest: string
  unavailable: string
  tax: string
  taxIncluded: string
  taxRemoved: string
  quantityOf: string
  remove: string
  more: string
  less: string
  quoting: string
  preparing: string
  destinationMissing: string
  postalCode: string
  country: string
  askForQuote: string
  termsRequired: string
  quoteChanged: string
  outOfStock: string
  productGone: string
  quantity: string
  busy: string
  inProgress: string
  closed: string
  offline: string
  failed: string
  checking: string
  paid: string
  pending: string
  unverified: string
  cancelled: string
  alreadyPaid: string
  taxId: string
  taxIdValid: string
  taxIdNotValid: string
  taxIdUnavailable: string
  companyMissing: string
  reminderEmail: string
  restored: string
}

export const messages: Record<string, CartMessages> = {
  es: {
    added: '{name}: añadido al carrito.',
    removed: '{name}: quitado del carrito.',
    updated: '{name}: {n} en el carrito.',
    emptied: 'El carrito está vacío.',
    free: 'Gratis',
    onRequest: 'A presupuesto',
    unavailable: 'Ya no está a la venta',
    tax: 'Impuestos',
    taxIncluded: 'IVA incluido',
    taxRemoved: 'IVA descontado',
    quantityOf: 'Cantidad de {name}',
    remove: 'Quitar {name}',
    more: 'Una unidad más de {name}',
    less: 'Una unidad menos de {name}',
    quoting: 'Calculando el total…',
    preparing: 'Preparando el pago…',
    destinationMissing: 'Escribe tu código postal para calcular el envío.',
    postalCode: 'Ese código postal no parece correcto.',
    country: 'No vendemos directamente en ese país.',
    askForQuote: 'Este pedido necesita un presupuesto. Escríbenos y te lo preparamos.',
    termsRequired: 'Acepta las condiciones de compra para continuar.',
    quoteChanged: 'El total ha cambiado. Revísalo y vuelve a pulsar para pagar.',
    outOfStock: 'No quedan unidades suficientes. Baja la cantidad o quita el producto.',
    productGone: 'Un producto del carrito ya no se puede comprar aquí. Quítalo para continuar.',
    quantity: 'La cantidad va de 1 a 10.',
    busy: 'Has hecho varios intentos seguidos. Espera unos minutos.',
    inProgress: 'Ya estamos preparando este pago. Vuelve a pulsar en unos segundos.',
    closed: 'Ahora mismo no se puede comprar. Tu carrito se queda guardado.',
    offline: 'Parece que no hay conexión. Tu carrito se queda guardado.',
    failed: 'No se ha podido abrir el pago. No te hemos cobrado; vuelve a intentarlo.',
    checking: 'Comprobando el pago…',
    paid: 'Pago confirmado. ¡Gracias por tu compra!',
    pending: 'Hemos recibido tu pedido y el pago aún se está confirmando. No hace falta que pagues otra vez.',
    unverified: 'No hemos podido comprobar el pago desde este navegador. Si has pagado, tu pedido está registrado.',
    cancelled: 'No has terminado el pago y no te hemos cobrado. Tu carrito sigue aquí.',
    alreadyPaid: 'Ese pedido ya estaba pagado. Si quieres hacer otra compra igual, vuelve a pulsar para pagar.',
    taxId: 'Ese NIF no parece correcto. Si es de otro país, empieza por sus dos letras (DE123456789).',
    taxIdValid: 'NIF-IVA comprobado: el total va sin IVA.',
    taxIdNotValid: 'Ese NIF-IVA no figura en el registro europeo (VIES), así que el total lleva IVA. Revísalo, paga con IVA o pídenos un presupuesto.',
    taxIdUnavailable: 'El registro europeo (VIES) no responde y no podemos quitar el IVA. Prueba en unos minutos, paga con IVA o pídenos un presupuesto.',
    companyMissing: 'Escribe el nombre y la dirección fiscal para la factura, o quita el NIF.',
    reminderEmail: 'Escribe tu correo para poder avisarte, o quita la casilla.',
    restored: 'Aquí tienes el carrito que dejaste a medias.'
  },
  en: {
    added: '{name}: added to the cart.',
    removed: '{name}: removed from the cart.',
    updated: '{name}: {n} in the cart.',
    emptied: 'The cart is empty.',
    free: 'Free',
    onRequest: 'On request',
    unavailable: 'No longer for sale',
    tax: 'Tax',
    taxIncluded: 'VAT included',
    taxRemoved: 'VAT removed',
    quantityOf: 'Quantity of {name}',
    remove: 'Remove {name}',
    more: 'One more {name}',
    less: 'One less {name}',
    quoting: 'Working out the total…',
    preparing: 'Preparing the payment…',
    destinationMissing: 'Enter your postcode to work out the shipping.',
    postalCode: 'That postcode does not look right.',
    country: 'We do not sell directly to that country.',
    askForQuote: 'This order needs a quote. Write to us and we will prepare it.',
    termsRequired: 'Accept the terms of sale to continue.',
    quoteChanged: 'The total has changed. Check it and press again to pay.',
    outOfStock: 'There are not enough units left. Lower the quantity or remove the product.',
    productGone: 'A product in the cart can no longer be bought here. Remove it to continue.',
    quantity: 'The quantity goes from 1 to 10.',
    busy: 'Too many attempts in a row. Wait a few minutes.',
    inProgress: 'We are already preparing this payment. Press again in a few seconds.',
    closed: 'You cannot buy right now. Your cart is saved.',
    offline: 'You seem to be offline. Your cart is saved.',
    failed: 'The payment page could not be opened. You have not been charged; try again.',
    checking: 'Checking the payment…',
    paid: 'Payment confirmed. Thank you!',
    pending: 'We have your order and the payment is still being confirmed. You do not need to pay again.',
    unverified: 'We could not check the payment from this browser. If you have paid, your order is registered.',
    cancelled: 'You did not finish the payment and have not been charged. Your cart is still here.',
    alreadyPaid: 'That order was already paid. To buy the same again, press once more to pay.',
    taxId: 'That tax ID does not look right. If it is from another country, start with its two letters (DE123456789).',
    taxIdValid: 'VAT number checked: the total has no VAT.',
    taxIdNotValid: 'That VAT number is not in the European register (VIES), so the total includes VAT. Check it, pay with VAT or ask us for a quote.',
    taxIdUnavailable: 'The European register (VIES) is not answering and we cannot take the VAT out. Try in a few minutes, pay with VAT or ask us for a quote.',
    companyMissing: 'Write the name and tax address for the invoice, or remove the tax ID.',
    reminderEmail: 'Write your email so we can remind you, or untick the box.',
    restored: 'Here is the cart you left unfinished.'
  }
}

export function messagesFor (lang: string, overrides: Partial<CartMessages> = {}): CartMessages {
  return { ...(messages[lang.slice(0, 2).toLowerCase()] ?? messages.en), ...overrides }
}

// What the server answers, in words. Anything unknown is «failed».
const ERRORS: Record<string, keyof CartMessages> = {
  invalid_postal_code: 'postalCode',
  invalid_destination: 'postalCode',
  destination_not_supported: 'country',
  destination_quote_required: 'askForQuote',
  shipping_quote_required: 'askForQuote',
  quote_only: 'askForQuote',
  terms_required: 'termsRequired',
  quote_changed: 'quoteChanged',
  out_of_stock: 'outOfStock',
  product_unavailable: 'productGone',
  invalid_quantity: 'quantity',
  rate_limited: 'busy',
  checkout_in_progress: 'inProgress',
  checkout_not_approved: 'closed',
  offline: 'offline',
  invalid_tax_id: 'taxId',
  invalid_name: 'companyMissing',
  invalid_address: 'companyMissing',
  invalid_email: 'reminderEmail'
}
export const errorMessage = (code: string): keyof CartMessages => Object.hasOwn(ERRORS, code) ? ERRORS[code] : 'failed'

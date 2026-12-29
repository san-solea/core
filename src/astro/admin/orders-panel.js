// Orders panel of the shop. Runs at /admin/orders/, normally inside Sveltia CMS (CMS.registerCustomPage).
// The Worker checks every request with the session of the CMS: this page only shows and asks.
const API = '/api/commerce/admin/'
const NEXT_ORDER = 'solea.order'
const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function pageLang () {
  let value = document.documentElement.lang
  try {
    if (window.parent !== window && window.parent.location.origin === location.origin) value = window.parent.document.documentElement.lang || value
  } catch {}
  return value.toLowerCase().startsWith('es') ? 'es' : 'en'
}
const lang = pageLang()

const T = {
  es: {
    title: 'Pedidos', stock: 'Existencias', refresh: 'Actualizar', loading: 'Cargando…', more: 'Cargar más', back: 'Volver', close: 'Cerrar',
    view: 'Qué pedidos se ven', search: 'Buscar por nombre, correo, número o seguimiento', csv: 'Descargar CSV',
    views: { todo: 'Por hacer', review: 'Por revisar', ready: 'Por preparar', manufacturing: 'En fabricación', shipped: 'Enviados', refunded: 'Con reembolso', documents: 'Sin documentos', all: 'Todos los pagados', unpaid: 'Sin pagar' },
    empty: { todo: 'No hay nada por hacer.', unpaid: 'No hay pagos sin terminar.', other: 'No hay pedidos aquí.' },
    unpaidHint: 'Son pagos que se abrieron y no se terminaron. No hay que hacer nada con ellos.',
    date: 'Fecha', buyer: 'Comprador', items: 'Artículos', state: 'Estado', total: 'Total', noBuyer: 'Sin datos del comprador',
    states: { pending: 'Sin pagar', failed: 'Pago fallido', expired: 'Pago caducado', paid: 'Pagado', partially_refunded: 'Reembolso parcial', refunded: 'Reembolsado', awaiting_payment: 'Falta la dirección', ready: 'Por preparar', manufacturing: 'En fabricación', shipped: 'Enviado', cancelled: 'Cancelado', inventory_exception: 'Por revisar' },
    order: 'Pedido', select: 'Elige un pedido para ver el detalle.', placed: 'Comprado',
    test: 'Tienda de prueba: los cobros no son reales y los correos del comprador llegan a la dirección de la tienda.',
    held: n => n === 1 ? 'Hay 1 aviso sin enviar.' : `Hay ${n} avisos sin enviar.`,
    heldDoubtful: n => `${n === 1 ? 'Uno pudo llegar' : `${n} pudieron llegar`}: se ${n === 1 ? 'decide' : 'deciden'} en su pedido.`,
    sendHeld: 'Enviar ahora', openMail: 'Configurar el correo',
    sent: n => n === 1 ? '1 aviso enviado.' : `${n} avisos enviados.`,
    manufacture: 'Empezar a fabricar', ship: 'Marcar como enviado', shipForm: 'Transportista y seguimiento', carrier: 'Transportista', tracking: 'Enlace o código de seguimiento', optional: 'opcional',
    shipNote: 'Al guardarlo, el comprador recibe un correo con estos datos.', saveShip: 'Guardar y avisar', editTracking: 'Corregir el seguimiento', saveTracking: 'Guardar', trackingNote: 'Se corrige aquí. El comprador no recibe otro correo.',
    cancel: 'Cancelar pedido', cancelForm: 'Dejar de editar', cancelConfirm: '¿Cancelar este pedido? Sus unidades vuelven a estar a la venta.', cancelUnpaid: 'Cerrar el pago', cancelUnpaidConfirm: '¿Cerrar la página de pago? El comprador ya no podrá pagar este pedido.',
    review: 'Está bien, prepararlo', sync: 'Preguntar a Stripe',
    reviewStock: 'Este pedido está pagado y espera tu decisión: la dirección no es la que se usó para calcular el envío, no quedaban unidades o se devolvió una parte desde Stripe. Si puedes servirlo, sigue adelante; si no, devuelve el dinero.',
    awaiting: 'Está pagado, pero no ha llegado la dirección de envío.',
    unpaidOrder: 'Este pago no se terminó. No hay que preparar nada.',
    delivery: 'Entrega', contact: 'Contacto', copy: 'Copiar dirección', copied: 'Copiada', erased: 'Los datos del comprador se borraron al pasar su plazo de conservación.', noDelivery: 'Todavía no hay datos de entrega.',
    recipientPhone: 'Teléfono de entrega', notes: 'Indicaciones', taxId: 'NIF', shipping: 'Envío', tax: 'IVA', taxIncluded: 'IVA incluido', refunded: 'Devuelto', weight: 'Peso', each: 'c/u',
    shipment: 'Seguimiento', shippedOn: 'Enviado',
    idDocument: 'DNI, NIE o NIF', idDocumentWrong: 'Falta el DNI, NIE o NIF, o no es correcto. Pídeselo al comprador antes de enviar: lo exige la aduana.',
    company: 'Empresa', fiscalAddressShort: 'Dirección fiscal', vatCheck: 'NIF-IVA comprobado', vatReference: 'Justificante', vatNoReference: 'sin número', vatName: 'En VIES consta', vatOther: name => `Va sin IVA por un NIF-IVA que en VIES es de «${name}», y no coincide con el nombre que ha escrito. Compruébalo antes de enviar.`,
    face: 'Pide la factura por FACe. Se presenta a mano: pídele los códigos DIR3 si no los ha dado.',
    rate: 'Tarifa del envío', rateCost: amount => `${amount} sin IVA`, rateFor: code => `calculada para el ${code}`, rateReserve: 'El transportista no dio su precio y se cobró la tarifa de reserva. Mira cuánto cuesta el envío antes de contratarlo.', rateElsewhere: (asked, given) => `El envío se calculó para el código postal ${asked} y la dirección tiene el ${given}.`,
    euSales: (year, amount, limit, percent) => `Ventas con IVA al resto de la UE en ${year}, sin contar el impuesto: ${amount} de ${limit} (${percent} %).`, euSalesNear: 'Habla ya con tu gestoría: al pasar el límite cambia el IVA que hay que cobrar, y la tienda no lo cambia sola.', euSalesBefore: year => `En ${year} se pasó el límite: confirma con tu gestoría qué IVA toca este año.`,
    refund: 'Devolver dinero', refundForm: 'Qué se devuelve', refundAll: 'Todo', refundNothing: 'Elige qué se devuelve.', reason: 'Motivo (solo lo ves tú)',
    refundUnits: 'Las unidades vuelven a estar a la venta.', refundUnitsShipped: 'Ya se envió: si los artículos vuelven, súmalos en Existencias.', refundCancels: 'El pedido quedará cancelado.', refundLoose: 'Ya se devolvió una parte desde Stripe, así que el resto solo se puede devolver entero.',
    refundButton: amount => `Devolver ${amount}`, refundConfirm: amount => `¿Devolver ${amount} al comprador? No se puede deshacer.`, refundDone: amount => `Se han devuelto ${amount}.`,
    refunds: 'Reembolsos', refundStates: { requested: 'Sin confirmar', done: 'Hecho', failed: 'No se hizo' }, refundCheck: 'Comprobar', unassigned: 'Resto del pedido', refundPending: 'Stripe no ha confirmado el reembolso. Pulsa «Comprobar»: no se repetirá.',
    notices: 'Avisos', noticeNames: { 'payment.paid': 'A la tienda: pedido nuevo', 'payment.awaiting_address': 'A la tienda: falta la dirección', 'payment.destination_review': 'A la tienda: revisar el destino', 'payment.inventory_exception': 'A la tienda: revisar el pedido', 'payment.partially_refunded': 'A la tienda: reembolso parcial', 'payment.refunded': 'A la tienda: reembolso', 'buyer.confirmation': 'Al comprador: pedido recibido', 'buyer.shipped': 'Al comprador: pedido enviado', 'buyer.refund': 'Al comprador: reembolso', 'invoice.issue': 'Emitir la factura', 'invoice.credit': 'Emitir la factura del reembolso', 'invoice.buyer': 'Al comprador: factura', 'invoice.drive': 'Factura a Drive', 'invoice.advisor': 'Factura a la gestoría', 'buyer.recovery': 'Al comprador: compra a medias', 'audience.sync': 'Contacto a Brevo', 'audience.unsubscribe': 'Baja en Brevo' },
    noticeSent: 'Enviado', noticeQueued: 'En cola', noticeHeld: 'Sin enviar', noticeDoubt: 'Pudo llegar', noticeSkipped: 'No hacía falta', noticeSend: 'Enviar', noticeAgain: 'Enviar otra vez', noticeAgainConfirm: 'Este correo pudo llegar. ¿Enviarlo otra vez?',
    invoices: 'Facturas', invoiceIssue: 'Emitir la factura', invoiceMissing: 'Este pedido no tiene factura.', invoiceCurrent: 'Vigente', invoiceReplaced: number => `Sustituida por ${number}`, invoiceRefund: 'De un reembolso',
    invoiceDownload: 'Descargar', copyTo: { buyer: 'Enviar al comprador', drive: 'Guardar en Drive', advisor: 'Pasar a la gestoría' }, copyDone: { buyer: 'Al comprador', drive: 'En Drive', advisor: 'En la gestoría' }, copyAsked: 'En marcha. En unos segundos lo verás aquí.',
    addTaxId: 'Añadir el NIF', addTaxIdForm: 'Factura con NIF', addTaxIdNote: 'Se emite una factura completa que sustituye a la simplificada. El importe es el mismo. Una vez emitida no se puede cambiar: revisa antes el borrador.', fiscalName: 'Nombre o razón social', fiscalAddress: 'Dirección fiscal', oneLineEach: 'una línea para cada parte', draft: 'Ver borrador', issue: 'Emitir', issueConfirm: 'Una factura emitida no se puede cambiar ni borrar. ¿Los datos son correctos?', issued: 'Factura emitida.',
    correct: 'Corregir', correctNote: 'Corregir una factura con NIF ya emitida todavía no se puede hacer desde aquí.',
    documents: 'Documentos', documentsMark: 'Marcar como enviados', documentsUnmark: 'Quitar la marca', documentsSent: 'Enviados', documentsPending: 'Sin enviar',
    discount: 'Descuento', fromQuote: 'Presupuesto', paidTransfer: 'Pagado por transferencia', refundTransfer: 'Se pagó por transferencia: aquí solo se apunta. El dinero lo tienes que devolver tú desde el banco.', refundTransferConfirm: amount => `¿Apuntar la devolución de ${amount}? El dinero lo tienes que enviar tú desde el banco.`, refundTransferDone: amount => `Apuntada la devolución de ${amount}. Acuérdate de hacer la transferencia.`,
    stripe: 'Pago en Stripe', stockIntro: 'Unidades que se pueden vender ahora. Las de pedidos pagados o con el pago abierto ya están descontadas.', available: 'A la venta', reserved: 'Pagándose ahora', product: 'Producto', save: 'Guardar', saved: 'Guardado.', inactive: 'retirado',
    preparing: n => `Preparando el archivo… ${n} pedidos`, truncated: n => `El archivo lleva los ${n} pedidos más recientes.`,
    signin: 'Entra en el panel para ver los pedidos.', enter: 'Entrar', denied: 'Tu cuenta no puede ver los pedidos de esta web.', openCms: 'Abrir el CMS', unavailable: 'La tienda no responde ahora.', error: 'No se ha podido hacer'
  },
  en: {
    title: 'Orders', stock: 'Stock', refresh: 'Refresh', loading: 'Loading…', more: 'Load more', back: 'Back', close: 'Close',
    view: 'Which orders are shown', search: 'Search by name, email, number or tracking', csv: 'Download CSV',
    views: { todo: 'To do', review: 'To review', ready: 'To prepare', manufacturing: 'In production', shipped: 'Shipped', refunded: 'With a refund', documents: 'Without documents', all: 'All paid', unpaid: 'Unpaid' },
    empty: { todo: 'Nothing to do.', unpaid: 'No unfinished payments.', other: 'No orders here.' },
    unpaidHint: 'Payments that were opened and not finished. There is nothing to do with them.',
    date: 'Date', buyer: 'Buyer', items: 'Items', state: 'State', total: 'Total', noBuyer: 'No buyer details',
    states: { pending: 'Unpaid', failed: 'Payment failed', expired: 'Payment expired', paid: 'Paid', partially_refunded: 'Partly refunded', refunded: 'Refunded', awaiting_payment: 'Address missing', ready: 'To prepare', manufacturing: 'In production', shipped: 'Shipped', cancelled: 'Cancelled', inventory_exception: 'To review' },
    order: 'Order', select: 'Pick an order to see its details.', placed: 'Bought',
    test: 'Test shop: charges are not real and the mails for the buyer go to the shop’s address.',
    held: n => n === 1 ? '1 notice has not been sent.' : `${n} notices have not been sent.`,
    heldDoubtful: n => `${n} may have arrived: decide in the order.`,
    sendHeld: 'Send now', openMail: 'Set up mail',
    sent: n => n === 1 ? '1 notice sent.' : `${n} notices sent.`,
    manufacture: 'Start production', ship: 'Mark as shipped', shipForm: 'Carrier and tracking', carrier: 'Carrier', tracking: 'Tracking link or code', optional: 'optional',
    shipNote: 'The buyer receives a mail with these details when you save.', saveShip: 'Save and notify', editTracking: 'Correct the tracking', saveTracking: 'Save', trackingNote: 'It is corrected here. The buyer gets no other mail.',
    cancel: 'Cancel order', cancelForm: 'Stop editing', cancelConfirm: 'Cancel this order? Its units go back on sale.', cancelUnpaid: 'Close the payment', cancelUnpaidConfirm: 'Close the payment page? The buyer will no longer be able to pay this order.',
    review: 'It is fine, prepare it', sync: 'Ask Stripe',
    reviewStock: 'This order is paid and waits for you: the address is not the one its shipping was calculated for, there were no units left, or part was refunded from Stripe. If you can serve it, go on; if not, return the money.',
    awaiting: 'It is paid, but the shipping address has not arrived.',
    unpaidOrder: 'This payment was not finished. There is nothing to prepare.',
    delivery: 'Delivery', contact: 'Contact', copy: 'Copy address', copied: 'Copied', erased: 'The details of the buyer were erased when their time passed.', noDelivery: 'No delivery details yet.',
    recipientPhone: 'Delivery phone', notes: 'Notes', taxId: 'Tax ID', shipping: 'Shipping', tax: 'VAT', taxIncluded: 'VAT included', refunded: 'Refunded', weight: 'Weight', each: 'each',
    shipment: 'Tracking', shippedOn: 'Shipped',
    idDocument: 'DNI, NIE or NIF', idDocumentWrong: 'The DNI, NIE or NIF is missing or wrong. Ask the buyer before shipping: customs require it.',
    company: 'Company', fiscalAddressShort: 'Tax address', vatCheck: 'VAT number checked', vatReference: 'Reference', vatNoReference: 'no number', vatName: 'Name in VIES', vatOther: name => `It has no VAT because of a number that VIES gives to “${name}”, which is not the name they wrote. Check it before shipping.`,
    face: 'Needs the invoice through FACe. It is sent by hand: ask for the DIR3 codes if they are missing.',
    rate: 'Shipping rate', rateCost: amount => `${amount} without VAT`, rateFor: code => `worked out for ${code}`, rateReserve: 'The carrier gave no price and the fallback rate was charged. Check what the shipping costs before booking it.', rateElsewhere: (asked, given) => `Shipping was calculated for postcode ${asked} and the address has ${given}.`,
    euSales: (year, amount, limit, percent) => `Sales with VAT to the rest of the EU in ${year}, without the tax: ${amount} of ${limit} (${percent}%).`, euSalesNear: 'Talk to your accountant now: over the limit the VAT to charge changes, and the shop does not change it by itself.', euSalesBefore: year => `The limit was passed in ${year}: confirm with your accountant which VAT applies this year.`,
    refund: 'Return money', refundForm: 'What is returned', refundAll: 'Everything', refundNothing: 'Choose what is returned.', reason: 'Reason (only you see it)',
    refundUnits: 'The units go back on sale.', refundUnitsShipped: 'Already shipped: if the items come back, add them in Stock.', refundCancels: 'The order will be cancelled.', refundLoose: 'Part was already returned from Stripe, so the rest can only be returned whole.',
    refundButton: amount => `Return ${amount}`, refundConfirm: amount => `Return ${amount} to the buyer? This cannot be undone.`, refundDone: amount => `${amount} returned.`,
    refunds: 'Refunds', refundStates: { requested: 'Not confirmed', done: 'Done', failed: 'Not made' }, refundCheck: 'Check', unassigned: 'Rest of the order', refundPending: 'Stripe has not confirmed the refund. Press “Check”: it will not be repeated.',
    notices: 'Notices', noticeNames: { 'payment.paid': 'To the shop: new order', 'payment.awaiting_address': 'To the shop: address missing', 'payment.destination_review': 'To the shop: check the destination', 'payment.inventory_exception': 'To the shop: check the order', 'payment.partially_refunded': 'To the shop: partial refund', 'payment.refunded': 'To the shop: refund', 'buyer.confirmation': 'To the buyer: order received', 'buyer.shipped': 'To the buyer: order shipped', 'buyer.refund': 'To the buyer: refund', 'invoice.issue': 'Issue the invoice', 'invoice.credit': 'Issue the refund invoice', 'invoice.buyer': 'To the buyer: invoice', 'invoice.drive': 'Invoice to Drive', 'invoice.advisor': 'Invoice to the accountant', 'buyer.recovery': 'To the buyer: unfinished purchase', 'audience.sync': 'Contact to Brevo', 'audience.unsubscribe': 'Unsubscribed in Brevo' },
    noticeSent: 'Sent', noticeQueued: 'Queued', noticeHeld: 'Not sent', noticeDoubt: 'May have arrived', noticeSkipped: 'Not needed', noticeSend: 'Send', noticeAgain: 'Send again', noticeAgainConfirm: 'This mail may have arrived. Send it again?',
    invoices: 'Invoices', invoiceIssue: 'Issue the invoice', invoiceMissing: 'This order has no invoice.', invoiceCurrent: 'In force', invoiceReplaced: number => `Replaced by ${number}`, invoiceRefund: 'For a refund',
    invoiceDownload: 'Download', copyTo: { buyer: 'Send to the buyer', drive: 'Save in Drive', advisor: 'Pass to the accountant' }, copyDone: { buyer: 'To the buyer', drive: 'In Drive', advisor: 'With the accountant' }, copyAsked: 'On its way. You will see it here in a few seconds.',
    addTaxId: 'Add the tax ID', addTaxIdForm: 'Invoice with a tax ID', addTaxIdNote: 'A full invoice is issued that replaces the simplified one, for the same amount. Once issued it cannot be changed: check the draft first.', fiscalName: 'Name or company', fiscalAddress: 'Tax address', oneLineEach: 'one line for each part', draft: 'See a draft', issue: 'Issue', issueConfirm: 'An issued invoice cannot be changed or deleted. Are the details right?', issued: 'Invoice issued.',
    correct: 'Correct', correctNote: 'An invoice with a tax ID already issued cannot be corrected from here yet.',
    documents: 'Documents', documentsMark: 'Mark as sent', documentsUnmark: 'Remove the mark', documentsSent: 'Sent', documentsPending: 'Not sent',
    discount: 'Discount', fromQuote: 'Quote', paidTransfer: 'Paid by bank transfer', refundTransfer: 'It was paid by bank transfer: here it is only written down. You have to return the money from the bank.', refundTransferConfirm: amount => `Write down the return of ${amount}? You have to send the money yourself from the bank.`, refundTransferDone: amount => `The return of ${amount} is written down. Remember to make the transfer.`,
    stripe: 'Payment in Stripe', stockIntro: 'Units that can be sold now. The ones of paid orders or open payments are already taken out.', available: 'On sale', reserved: 'Being paid now', product: 'Product', save: 'Save', saved: 'Saved.', inactive: 'withdrawn',
    preparing: n => `Preparing the file… ${n} orders`, truncated: n => `The file has the ${n} newest orders.`,
    signin: 'Sign in to the panel to see the orders.', enter: 'Sign in', denied: 'Your account cannot see the orders of this site.', openCms: 'Open the CMS', unavailable: 'The shop is not answering right now.', error: 'It could not be done'
  }
}[lang]

const ERRORS = {
  es: {
    order_state_changed: 'El pedido ha cambiado mientras lo mirabas. Ya lo ves al día.', refund_state_changed: 'El pedido ha cambiado mientras lo mirabas. Comprueba el importe y vuelve a intentarlo.', refund_in_progress: 'Hay otro reembolso sin confirmar en este pedido.', order_not_refundable: 'Este pedido no se puede reembolsar.',
    refund_permission_missing: 'La clave de Stripe no tiene permiso para devolver dinero (permiso «Refunds: Write»).', charge_already_refunded: 'Stripe dice que ya estaba devuelto.', balance_insufficient: 'No hay saldo suficiente en Stripe para devolverlo.', refund_rejected: 'Stripe ha rechazado el reembolso.', refund_failed: 'El banco ha rechazado el reembolso.', refund_not_made: 'Stripe no llegó a hacerlo. Puedes pedirlo otra vez.',
    refund_only_whole: 'Ya se devolvió una parte desde Stripe: el resto solo se puede devolver entero.', refund_first: 'Está pagado: primero devuelve el dinero.', out_of_stock: 'No quedan unidades para este pedido. Súmalas en Existencias o devuelve el dinero.', address_missing: 'Falta la dirección de envío.', payment_in_progress: 'El pago está en marcha en el banco: hay que esperar.', checkout_in_progress: 'El comprador acaba de abrir el pago. Prueba en unos minutos.',
    inventory_changed: 'Se ha vendido alguna unidad mientras lo mirabas. Ya ves el número al día.', invalid_quantity: 'Escribe un número entero, de cero en adelante.', invalid_shipment: 'El transportista o el seguimiento son demasiado largos o tienen caracteres raros.', notice_not_pending: 'Ese aviso ya no está pendiente.',
    payment_provider_unavailable: 'Stripe no responde. Prueba en un momento.', network: 'No hay conexión. Prueba en un momento.', mail_unconfigured: 'no hay una cuenta de correo', mail_account_missing: 'la cuenta de correo elegida ya no existe', notify_to_missing: 'falta la dirección de la tienda (COMMERCE_NOTIFY_TO)', delivery_disabled: 'el envío está desactivado', disabled: 'desactivado en la tienda', own_refund: 'lo hiciste desde aquí', no_address: 'no dejó correo', outdated: 'el pedido ya estaba cerrado',
    invalid_tax_id: 'Ese NIF no es válido. Revisa las cifras y la letra.', invalid_name: 'Falta el nombre o la razón social.', invalid_address: 'Falta la dirección fiscal, o tiene más de seis líneas.',
    replacement_exists: 'Esta venta ya tiene una factura con NIF.', replacement_after_refund: 'Este pedido ya tiene un reembolso: la factura con NIF se tiene que hacer a mano. Consúltalo con la gestoría.', replacement_customer_incomplete: 'Faltan el nombre o la dirección para la factura.', replacement_not_simplified: 'Esta factura ya lleva NIF.',
    invoice_not_issued: 'Todavía no hay factura de este pedido.', invoice_not_found: 'Esa factura no es de este pedido.', invoice_order_not_paid: 'El pedido no está pagado.', invoice_totals_missing: 'el pedido no guarda el desglose que necesita la factura', invoice_total_mismatch: 'los importes del pedido no cuadran con la factura', invoices_not_issued: 'Esta tienda no emite facturas.', credit_note_amount_invalid: 'el importe devuelto no cuadra con la factura', invoice_missing: 'la factura no existe', buyer_unknown: 'Stripe aún no ha enviado los datos del comprador',
    buyer_without_email: 'El comprador no dejó correo.', drive_not_configured: 'Esa carpeta no está configurada en la tienda.', drive_unconfigured: 'no hay una cuenta de Google elegida para Drive', drive_root_missing: 'la cuenta de Google no puede abrir esa carpeta', drive_scope_missing: 'la cuenta de Google no dio permiso para Drive', drive_storage_full: 'no queda sitio en Drive', test_shop: 'es una tienda de prueba', refund_unconfirmed: 'espera a que Stripe confirme el reembolso', interrupted: 'se cortó a medias',
    quote_changed: 'El presupuesto ha cambiado mientras lo mirabas. Ciérralo y ábrelo otra vez para verlo al día.', quote_locked: 'Este presupuesto ya está pagado o cancelado y no se puede cambiar.', quote_incomplete: 'Falta algo, o no es correcto. Está marcado.', quote_exists: 'Esa solicitud ya tiene un presupuesto.', quote_not_found: 'Ese presupuesto no existe.', invalid_quote: 'Hay un dato que no es correcto. Está marcado.', invalid_quote_amount: 'Hay un importe que no es correcto. Está marcado.', quote_tax_note: 'Elige el motivo por el que va sin IVA.', quotes_disabled: 'Esta tienda no hace presupuestos.',
    quote_payment_received: 'El cliente ya lo ha pagado con tarjeta. No lo cambies ni lo marques como transferencia: actualiza y lo verás en Pedidos. Si además te ha llegado una transferencia, devuélvela desde el banco.', quote_payment_processing: 'El cliente ya ha pagado y su banco lo está confirmando. Espera antes de tocarlo.', quote_payment_unknown: 'No se ha podido comprobar en Stripe si el cliente lo está pagando. No se ha cambiado nada: prueba en unos minutos.', link_changed: 'el enlace ya no vale: envía el presupuesto otra vez',
    contact_not_found: 'Ese contacto ya no está.', contacts_disabled: 'Esta tienda no guarda contactos.', brevo_key_missing: 'falta la clave de Brevo', brevo_key_rejected: 'Brevo no acepta la clave', brevo_rejected: 'Brevo no lo ha aceptado: comprueba el número de la lista', bought: 'terminó la compra', later_attempt: 'volvió a intentarlo después', recent_reminder: 'ya recibió un aviso hace poco', unsubscribed: 'está de baja', test: 'es un pedido de prueba'
  },
  en: {
    order_state_changed: 'The order changed while you were looking. You see it up to date now.', refund_state_changed: 'The order changed while you were looking. Check the amount and try again.', refund_in_progress: 'Another refund of this order is not confirmed yet.', order_not_refundable: 'This order cannot be refunded.',
    refund_permission_missing: 'The Stripe key may not return money (permission “Refunds: Write”).', charge_already_refunded: 'Stripe says it was already refunded.', balance_insufficient: 'There is not enough balance in Stripe to return it.', refund_rejected: 'Stripe refused the refund.', refund_failed: 'The bank refused the refund.', refund_not_made: 'Stripe did not make it. You can ask for it again.',
    refund_only_whole: 'Part was already returned from Stripe: the rest can only be returned whole.', refund_first: 'It is paid: return the money first.', out_of_stock: 'There are no units left for this order. Add them in Stock or return the money.', address_missing: 'The shipping address is missing.', payment_in_progress: 'The payment is on its way at the bank: it has to wait.', checkout_in_progress: 'The buyer has just opened the payment. Try in a few minutes.',
    inventory_changed: 'A unit was sold while you were looking. You see the number up to date now.', invalid_quantity: 'Write a whole number, zero or more.', invalid_shipment: 'The carrier or the tracking are too long or have strange characters.', notice_not_pending: 'That notice is no longer pending.',
    payment_provider_unavailable: 'Stripe is not answering. Try in a moment.', network: 'No connection. Try in a moment.', mail_unconfigured: 'there is no mail account', mail_account_missing: 'the chosen mail account no longer exists', notify_to_missing: 'the address of the shop is missing (COMMERCE_NOTIFY_TO)', delivery_disabled: 'delivery is disabled', disabled: 'turned off in the shop', own_refund: 'you did it from here', no_address: 'left no email', outdated: 'the order was already closed',
    invalid_tax_id: 'That tax ID is not valid. Check its digits and letter.', invalid_name: 'The name or company is missing.', invalid_address: 'The tax address is missing, or has more than six lines.',
    replacement_exists: 'This sale already has an invoice with a tax ID.', replacement_after_refund: 'This order already has a refund: the invoice with a tax ID has to be made by hand. Ask your accountant.', replacement_customer_incomplete: 'The name or the address for the invoice is missing.', replacement_not_simplified: 'This invoice already has a tax ID.',
    invoice_not_issued: 'This order has no invoice yet.', invoice_not_found: 'That invoice is not of this order.', invoice_order_not_paid: 'The order is not paid.', invoice_totals_missing: 'the order does not keep the breakdown the invoice needs', invoice_total_mismatch: 'the amounts of the order do not add up', invoices_not_issued: 'This shop does not issue invoices.', credit_note_amount_invalid: 'the amount returned does not match the invoice', invoice_missing: 'the invoice does not exist', buyer_unknown: 'Stripe has not sent the buyer yet',
    buyer_without_email: 'The buyer left no email.', drive_not_configured: 'That folder is not set up in the shop.', drive_unconfigured: 'no Google account is chosen for Drive', drive_root_missing: 'the Google account cannot open that folder', drive_scope_missing: 'the Google account gave no permission for Drive', drive_storage_full: 'there is no room left in Drive', test_shop: 'it is a test shop', refund_unconfirmed: 'waits for Stripe to confirm the refund', interrupted: 'it was cut halfway',
    quote_changed: 'The quote changed while you were looking. Close it and open it again to see it up to date.', quote_locked: 'This quote is already paid or cancelled and cannot be changed.', quote_incomplete: 'Something is missing or not right. It is marked.', quote_exists: 'That request already has a quote.', quote_not_found: 'That quote does not exist.', invalid_quote: 'Something is not right. It is marked.', invalid_quote_amount: 'An amount is not right. It is marked.', quote_tax_note: 'Choose why it has no VAT.', quotes_disabled: 'This shop does not make quotes.',
    quote_payment_received: 'The customer has already paid it by card. Do not change it or mark it as a transfer: refresh and you will see it in Orders. If a transfer arrived too, return it from the bank.', quote_payment_processing: 'The customer has already paid and their bank is confirming it. Wait before touching it.', quote_payment_unknown: 'Stripe could not say whether the customer is paying it. Nothing was changed: try in a few minutes.', link_changed: 'the link is no longer valid: send the quote again',
    contact_not_found: 'That contact is gone.', contacts_disabled: 'This shop keeps no contacts.', brevo_key_missing: 'the Brevo key is missing', brevo_key_rejected: 'Brevo does not accept the key', brevo_rejected: 'Brevo refused it: check the number of the list', bought: 'finished the purchase', later_attempt: 'tried again later', recent_reminder: 'got a reminder not long ago', unsubscribed: 'is unsubscribed', test: 'it is a test order'
  }
}[lang]
const errorText = code => ERRORS[code] ?? `${T.error} (${code}).`
const reason = code => ERRORS[code] ?? code

const EXPORT_MAX = 5000
const app = document.getElementById('app')
const state = {
  tab: 'orders', view: 'todo', query: '', orders: null, cursor: null, meta: null, stock: null, stockDrafts: {},
  euSales: null,
  selected: null, detail: null, form: null, busy: false, message: null, notice: null, copied: false,
  // The quote a mail named, until it is open.
  wanted: null
}
const scrolls = new Map()

// Text only: nothing a buyer wrote is ever HTML.
function h (tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key === 'class') node.className = value
    else node.setAttribute(key, value === true ? '' : value)
  }
  for (const child of children.flat(2)) if (child != null && child !== false) node.append(child)
  return node
}
const icon = name => h('span', { class: 'ms', 'aria-hidden': 'true' }, name)
const button = (label, onclick, kind = '', attrs = {}) => h('button', { type: 'button', class: `button ${kind}`.trim(), disabled: state.busy, onclick, ...attrs }, label)

const dateText = seconds => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(seconds * 1000))
const shortDate = seconds => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(seconds * 1000))
const money = (minor, currency, digits = state.detail?.minor_unit ?? state.meta?.minor_unit ?? 2) => new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: digits }).format(minor / 10 ** digits)
const countryName = code => {
  try { return new Intl.DisplayNames([lang], { type: 'region' }).of(code) } catch { return code }
}
const shortId = id => id.slice(0, 8).toUpperCase()

// --- Session and theme, as in the forms panel ---

function adoptTheme () {
  const root = document.documentElement
  root.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  let parentRoot
  try {
    if (window.parent === window || window.parent.location.origin !== location.origin) return
    parentRoot = window.parent.document.querySelector('.sui.app-shell') || window.parent.document.body
  } catch {
    return
  }
  const style = window.parent.getComputedStyle(parentRoot)
  for (let index = 0; index < style.length; index++) if (style[index].startsWith('--sui-')) root.style.setProperty(style[index], style.getPropertyValue(style[index]))
  const lightness = Number(style.getPropertyValue('--sui-background-color-1-hsl').trim().split(/\s+/)[2]?.replace('%', ''))
  const declared = window.parent.document.documentElement.dataset.theme
  if (declared === 'dark' || declared === 'light') root.dataset.theme = declared
  else if (Number.isFinite(lightness)) root.dataset.theme = lightness < 50 ? 'dark' : 'light'
  root.dataset.embedded = 'true'
}

// Framed by another origin: render nothing (clickjacking guard).
function framedElsewhere () {
  try {
    return window.top !== window && window.top.location.origin !== location.origin
  } catch {
    return true
  }
}

function sessionToken () {
  try {
    const user = JSON.parse(localStorage.getItem('sveltia-cms.user') || 'null')
    return user?.backendName === 'github' && typeof user.token === 'string' ? user.token : null
  } catch {
    return null
  }
}

class ApiError extends Error {
  constructor (status, code, fields) {
    super(code)
    this.fields = fields
    this.status = status
    this.code = code
  }
}

async function api (path, body, asFile = false) {
  const token = sessionToken()
  if (!token) throw new ApiError(401, 'signin')
  let response
  try {
    response = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `GitHub ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      credentials: 'omit'
    })
  } catch {
    throw new ApiError(0, 'network')
  }
  if (response.ok && asFile) return { file: await response.blob(), name: /filename="([^"]+)"/.exec(response.headers.get('content-disposition'))?.[1] }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new ApiError(response.status, data?.error ?? 'not_enabled', data?.fields)
  return data
}

function fullScreen (text, action) {
  app.setAttribute('aria-busy', 'false')
  app.replaceChildren(h('div', { class: 'empty-state' }, h('p', {}, text), action || null))
}

function fail (error) {
  if (!(error instanceof ApiError)) console.error(error)
  const code = error.code ?? 'error'
  if (code === 'session_expired') try { localStorage.removeItem('sveltia-cms.user') } catch {}
  if (code === 'signin' || code === 'session_expired') {
    // The CMS comes back to its own page: the order a mail named waits in this tab.
    try { if (state.wanted ?? state.selected) sessionStorage.setItem(NEXT_ORDER, state.wanted ? `quote=${state.wanted}` : state.selected) } catch {}
    return fullScreen(T.signin, h('a', { class: 'button primary', href: '/admin/#/pages/orders', target: '_top' }, T.enter))
  }
  if (error.status === 401 || code === 'forbidden') return fullScreen(T.denied, h('a', { class: 'button', href: '/admin/', target: '_top' }, T.openCms))
  if (!state.meta) return fullScreen(T.unavailable, h('button', { type: 'button', class: 'button', onclick: () => location.reload() }, T.refresh))
  state.message = errorText(code)
  render()
}

function download (file, name) {
  const url = URL.createObjectURL(file)
  const link = h('a', { href: url, download: name })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

// --- Reading ---

// Only the latest answer paints.
let turn = 0
async function load ({ more = false } = {}) {
  const mine = ++turn
  state.busy = true
  if (state.meta) render()
  try {
    if (state.tab === 'stock') state.stock = (await api('inventory')).products
    else if (state.tab === 'quotes') await quotes.load({ more })
    else if (state.tab === 'contacts') await quotes.loadContacts({ more })
    else {
      const query = new URLSearchParams({ view: state.view, ...(state.query ? { q: state.query } : {}), ...(more && state.cursor ? { cursor: state.cursor } : {}) })
      const [{ orders, cursor, ...meta }, detail] = await Promise.all([
        api(`orders?${query}`),
        state.selected && !more ? api(`orders/${state.selected}`).catch(error => { if (error.code === 'order_not_found') return null; throw error }) : undefined
      ])
      if (mine !== turn) return
      state.orders = more ? [...state.orders, ...orders.filter(order => !state.orders.some(known => known.id === order.id))] : orders
      state.cursor = cursor
      state.meta = meta
      // Once, and with «Refresh»: it reads the orders of the whole year.
      if (meta.eu_sales && !state.euSales) api('eu-sales').then(sales => { state.euSales = sales; render() }).catch(() => {})
      if (detail !== undefined) {
        state.detail = detail?.order ?? null
        if (!detail) state.selected = null
      }
    }
  } catch (error) {
    if (mine !== turn) return
    state.busy = false
    return fail(error)
  }
  if (mine !== turn) return
  state.busy = false
  render()
}

function clearMessages () {
  state.message = null
  state.notice = null
}

async function select (id) {
  const previous = state.selected
  state.selected = id
  state.detail = null
  state.form = null
  state.copied = false
  scrolls.delete('detail')
  clearMessages()
  history.replaceState(null, '', id ? `#${id}` : location.pathname)
  render()
  if (!id) return app.querySelector(`[data-focus="row-${previous}"]`)?.focus({ preventScroll: true })
  try {
    const { order } = await api(`orders/${id}`)
    if (state.selected !== id) return
    state.detail = order
  } catch (error) {
    if (state.selected !== id) return
    state.selected = null
    return fail(error)
  }
  render()
  app.querySelector('.detail-pane h2')?.focus({ preventScroll: true })
}

// One action on the open order. The answer brings the order as it is now; if it was refused because it had
// changed, it is read again so that nobody decides on an old screen.
async function act (action, body = {}) {
  const id = state.selected
  state.busy = true
  clearMessages()
  render()
  let answer = null
  let problem = null
  try {
    answer = await api(`orders/${id}/${action}`, body)
    if (state.selected === id) state.detail = answer.order
    if (action !== 'refund') state.form = null
    else state.euSales = null
  } catch (error) {
    if (error.status === 401 || error.code === 'forbidden') {
      state.busy = false
      fail(error)
      return null
    }
    problem = errorText(error.code)
  }
  state.busy = false
  await load()
  if (problem && state.meta) {
    state.message = problem
    render()
  }
  return answer
}

// --- Pieces ---

const PAID = ['paid', 'partially_refunded']
const TONES = { ready: '', manufacturing: '', shipped: 'chip-sent', inventory_exception: 'chip-held', awaiting_payment: 'chip-held', cancelled: 'chip-discarded', refunded: 'chip-discarded', expired: 'chip-discarded', failed: 'chip-discarded', pending: 'chip-discarded', partially_refunded: 'chip-held', paid: 'chip-sent' }
const chip = key => h('span', { class: `chip ${TONES[key] ?? ''}`.trim() }, T.states[key] ?? key)
// What matters of an order: if it is paid, how it goes; if not, its payment.
function chips (order) {
  if (!PAID.includes(order.payment_status) && order.payment_status !== 'refunded') return [chip(order.payment_status)]
  const list = [order.payment_status === 'refunded' && order.fulfillment_status === 'cancelled' ? null : chip(order.fulfillment_status)]
  if (order.payment_status !== 'paid') list.push(chip(order.payment_status))
  return list
}

function goTo (tab) {
  if (state.tab === 'quotes') quotes.own.edit = null
  state.tab = tab
  clearMessages()
  return load()
}

async function openQuote (id) {
  state.wanted = id
  await goTo('quotes')
  if (!quotes.own.quotes) return
  state.wanted = null
  await quotes.find(id)
}

function toolbar () {
  const tabs = ['orders', ...(state.meta.quotes ? ['quotes'] : []), ...(state.meta.stock ? ['stock'] : []), ...(state.meta.contacts ? ['contacts'] : [])]
  const names = { orders: T.title, stock: T.stock, ...quotes.names }
  return h('header', { class: 'toolbar orders-toolbar' },
    h('h1', {}, T.title),
    tabs.length > 1 ? h('div', { class: 'tabs' }, tabs.map(tab => h('button', {
      type: 'button', class: 'tab', 'data-focus': `tab-${tab}`, 'aria-current': state.tab === tab ? 'page' : null, 'aria-selected': String(state.tab === tab), role: 'tab',
      onclick: () => {
        if (state.tab === tab || (state.tab === 'quotes' && !quotes.mayLeave())) return
        goTo(tab)
      }
    }, names[tab]))) : null,
    h('button', { type: 'button', class: 'button icon-button refresh', title: T.refresh, 'aria-label': T.refresh, disabled: state.busy, onclick: () => { clearMessages(); state.euSales = null; load() } }, icon('refresh'), h('span', { class: 'spinner busy-indicator', 'aria-hidden': 'true' })))
}

// How much of the yearly limit is used. It is always there, and stands out from 80 %.
function euSalesBanner () {
  const sales = state.euSales
  if (!sales || state.tab !== 'orders') return null
  const share = sales.current_minor / sales.limit_minor
  const near = share >= 0.8
  const before = sales.previous_minor > sales.limit_minor
  const amount = minor => money(minor, sales.currency, sales.minor_unit)
  return h('p', { class: near || before ? 'alert alert-warning' : 'alert' }, [
    T.euSales(sales.year, amount(sales.current_minor), amount(sales.limit_minor), Math.floor(share * 100)),
    near ? T.euSalesNear : null,
    before ? T.euSalesBefore(sales.year - 1) : null
  ].filter(Boolean).join(' '))
}

// The number is of one company and the invoice of another? Only a hint: names are written in many ways.
function otherName ({ vat_check: check, company }) {
  const plain = text => text.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const [known, written] = [plain(check?.name ?? ''), plain(company?.name ?? '')]
  return Boolean(known && written && !known.includes(written) && !written.includes(known))
}

// What is out of the ordinary and somebody has to attend before sending the order.
function warnings (order) {
  const { rate, delivery } = order
  const paid = PAID.includes(order.payment_status) && !['shipped', 'cancelled'].includes(order.fulfillment_status)
  if (!paid) return []
  const given = delivery?.postal_code
  return [
    rate?.postal_code && given && rate.postal_code !== given ? T.rateElsewhere(rate.postal_code, given) : null,
    rate?.status === 'failed' ? T.rateReserve : null,
    order.id_document && delivery && !order.id_document.ok ? T.idDocumentWrong : null,
    otherName(order) ? T.vatOther(order.vat_check.name) : null,
    order.face_invoice ? T.face : null
  ].filter(Boolean).map(text => h('p', { class: 'alert alert-warning' }, text))
}

function banners () {
  const { held, test } = state.meta
  const waiting = held.total - held.doubtful
  return [
    test ? h('p', { class: 'alert' }, T.test) : null,
    euSalesBanner(),
    held.total && state.tab === 'orders'
      ? h('div', { class: 'alert alert-warning alert-dismissible' },
        h('span', {}, [waiting ? T.held(waiting) : null, held.doubtful ? T.heldDoubtful(held.doubtful) : null].filter(Boolean).join(' ')),
        waiting ? h('span', { class: 'actions' }, h('a', { class: 'button', href: '/admin/#/pages/mail', target: '_top' }, T.openMail), button(T.sendHeld, sendHeld)) : null)
      : null,
    state.message ? h('p', { class: 'alert alert-error', role: 'alert' }, state.message) : null,
    state.notice ? h('p', { class: 'alert', role: 'status' }, state.notice) : null
  ]
}

async function sendHeld () {
  state.busy = true
  clearMessages()
  render()
  let sent = 0
  try {
    let due
    // A few per request, within what the Worker can do in one.
    for (let round = 0; round < 40; round++) {
      const answer = await api('outbox/dispatch', {})
      sent += answer.results.sent ?? 0
      due = answer.due
      if (!due || !Object.keys(answer.results).length || answer.results.held) break
    }
  } catch (error) {
    state.busy = false
    return fail(error)
  }
  await load()
  state.notice = sent ? T.sent(sent) : null
  render()
}

let typing
function ordersBar () {
  const views = ['todo', 'review', 'ready', 'manufacturing', 'shipped', 'refunded', ...(state.meta.documents ? ['documents'] : []), 'all', 'unpaid']
  const { counts } = state.meta
  const numbers = { ready: counts.ready, manufacturing: counts.manufacturing, review: (counts.inventory_exception ?? 0) + (counts.awaiting_payment ?? 0), todo: Object.values(counts).reduce((sum, n) => sum + n, 0) }
  return h('div', { class: 'table-bar orders-bar' },
    h('select', {
      class: 'select', 'aria-label': T.view, 'data-focus': 'view',
      onchange: event => {
        state.view = event.target.value
        clearMessages()
        load()
      }
    }, views.map(view => h('option', { value: view, selected: state.view === view }, `${T.views[view]}${numbers[view] ? ` (${numbers[view]})` : ''}`))),
    h('label', { class: 'search' }, icon('search'), h('input', {
      type: 'search', value: state.query, placeholder: T.search, 'aria-label': T.search, 'data-focus': 'search', maxlength: 100,
      oninput: event => {
        state.query = event.target.value.trim()
        clearTimeout(typing)
        typing = setTimeout(load, 350)
      }
    })),
    button([icon('download'), T.csv], exportCsv, '', { disabled: state.busy || !state.orders.length }))
}

function ordersTable () {
  if (!state.orders.length) return h('p', { class: 'pad muted' }, T.empty[state.query ? 'other' : state.view] ?? T.empty.other)
  return h('table', { class: 'data-table orders-table' },
    h('thead', {}, h('tr', {}, [['date', T.date], ['buyer', T.buyer], ['items', T.items], ['state', T.state], ['total num', T.total]].map(([name, label]) => h('th', { scope: 'col', class: `col-${name}` }, label)))),
    h('tbody', {}, state.orders.map(order => h('tr', {
      tabindex: 0, 'data-focus': `row-${order.id}`, 'aria-current': state.selected === order.id ? 'true' : null,
      onclick: () => select(order.id),
      onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(order.id) } }
    },
    h('td', { class: 'col-date nowrap' }, shortDate(order.created_at)),
    h('td', { class: 'col-buyer' }, order.buyer || h('span', { class: 'muted' }, shortId(order.id)), order.country ? h('span', { class: 'muted small' }, ` · ${order.country}`) : null),
    h('td', { class: 'col-items' }, order.items),
    h('td', { class: 'col-state' }, h('span', { class: 'chips' }, chips(order))),
    h('td', { class: 'col-total num nowrap' }, money(order.amount_total_minor, order.currency, state.meta.minor_unit))))))
}

const field = (label, value, link) => value ? [h('dt', {}, label), h('dd', {}, link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, value) : value)] : []
const isUrl = value => /^https:\/\/\S+$/i.test(value ?? '')

function lines (order) {
  const amount = minor => money(minor, order.currency)
  const weight = order.items.every(item => item.weight_grams) ? order.items.reduce((sum, item) => sum + item.weight_grams * item.quantity, 0) : 0
  const kilos = grams => `${new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(grams / 1000)} kg`
  const row = (label, value, kind = '') => h('tr', { class: kind }, h('th', { scope: 'row' }, label), h('td', { class: 'num' }, value))
  return h('table', { class: 'lines' }, h('tbody', {},
    order.items.map(item => row([
      `${item.quantity} × ${item.name}`,
      h('span', { class: 'muted small' }, ` ${[item.code || item.sku, item.quantity > 1 ? `${amount(item.unit_minor)} ${T.each}` : null, item.dimensions_cm ? `${item.dimensions_cm.join(' × ')} cm` : null].filter(Boolean).join(' · ')}`)
    ], amount(item.total_minor))),
    order.discount_minor ? row(T.discount, `−${amount(order.discount_minor)}`) : null,
    order.shipping_minor ? row(T.shipping, amount(order.shipping_minor)) : null,
    order.added_tax_minor ? row(T.tax, amount(order.added_tax_minor)) : null,
    row(T.total, amount(order.total_minor), 'total'),
    order.tax_minor > order.added_tax_minor ? row(T.taxIncluded, amount(order.tax_minor - order.added_tax_minor), 'muted') : null,
    order.refunded_minor ? row(T.refunded, `−${amount(order.refunded_minor)}`) : null,
    weight ? row(T.weight, kilos(weight), 'muted') : null))
}

// What the carrier asked for this parcel, to compare it when booking.
function rateLine ({ rate, currency }) {
  if (rate?.status !== 'ok') return null
  return h('p', { class: 'muted small rate' }, `${T.rate}: ${[rate.service, T.rateCost(money(rate.netMinor, currency)), rate.postal_code ? T.rateFor(rate.postal_code) : null].filter(Boolean).join(' · ')}`)
}

function companyPane ({ company, vat_check: check, delivery }) {
  if (!company && !check) return null
  return [h('h3', {}, T.company), h('dl', { class: 'fields' },
    field(T.taxId, company?.tax_id ?? check?.tax_id ?? delivery?.buyer_tax_id),
    company ? field(T.fiscalName, company.name) : [],
    company ? field(T.fiscalAddressShort, company.address.join(', ')) : [],
    check ? field(T.vatCheck, dateText(check.checked_at)) : [],
    check ? field(T.vatReference, check.request_identifier ?? T.vatNoReference) : [],
    check?.name ? field(T.vatName, [check.name, check.address].filter(Boolean).join(', ')) : [])]
}

function deliveryPane (order) {
  const { delivery } = order
  if (!delivery) return h('p', { class: 'muted' }, ['shipped', 'cancelled'].includes(order.fulfillment_status) ? T.erased : T.noDelivery)
  const address = [delivery.recipient_name || delivery.buyer_name, delivery.address_line1, delivery.address_line2, [delivery.postal_code, delivery.locality].filter(Boolean).join(' '), delivery.administrative_area === delivery.locality ? null : delivery.administrative_area, delivery.country_code ? countryName(delivery.country_code) : null].filter(Boolean).join('\n')
  return [
    delivery.address_line1
      ? [h('address', { class: 'address' }, address), h('div', { class: 'actions' }, button([icon('content_copy'), state.copied ? T.copied : T.copy], async () => {
          await navigator.clipboard.writeText(address).catch(() => {})
          state.copied = true
          render()
        }))]
      : null,
    h('dl', { class: 'fields' },
      field(T.recipientPhone, delivery.recipient_phone, delivery.recipient_phone && `tel:${delivery.recipient_phone.replace(/[^\d+]/g, '')}`),
      field(T.notes, delivery.delivery_notes),
      field(T.contact, [delivery.buyer_name, delivery.buyer_business_name].filter(Boolean).join(' · ')),
      order.company ? [] : field(T.taxId, delivery.buyer_tax_id),
      field(T.idDocument, delivery.id_document),
      delivery.buyer_email ? [h('dt', {}, 'Email'), h('dd', {}, h('a', { href: `mailto:${delivery.buyer_email}` }, delivery.buyer_email))] : [],
      delivery.buyer_phone ? [h('dt', {}, 'Tel.'), h('dd', {}, h('a', { href: `tel:${delivery.buyer_phone.replace(/[^\d+]/g, '')}` }, delivery.buyer_phone))] : [])
  ]
}

function input (label, name, { max, hint } = {}) {
  return h('label', { class: 'editor-field' }, h('span', {}, label, hint ? h('span', { class: 'muted' }, ` (${hint})`) : null), h('input', { class: 'input', name, value: state.form[name] ?? '', maxlength: max, 'data-focus': `form-${name}`, oninput: event => { state.form[name] = event.target.value } }))
}

function shipmentForm (order) {
  const correcting = order.fulfillment_status === 'shipped'
  return h('form', {
    onsubmit: event => {
      event.preventDefault()
      if (!state.busy) act(correcting ? 'tracking' : 'ship', { refunded_minor: order.refunded_minor, carrier: state.form.carrier ?? '', tracking: state.form.tracking ?? '' })
    }
  },
  h('strong', {}, T.shipForm),
  h('div', { class: 'editor-grid' }, input(T.carrier, 'carrier', { max: 80, hint: T.optional }), input(T.tracking, 'tracking', { max: 300, hint: T.optional })),
  h('p', { class: 'muted small' }, correcting ? T.trackingNote : T.shipNote),
  h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'button primary', disabled: state.busy }, correcting ? T.saveTracking : T.saveShip), button(T.cancelForm, closeForm)))
}

function closeForm () {
  state.form = null
  render()
}

const itemName = (order, item) => item === 'shipping' ? T.shipping : item === 'unassigned' ? T.unassigned : order.items.find(({ id }) => id === item)?.name ?? item

// What the form asks to return: the lines chosen, or everything that is left.
function refundChoice (order) {
  const remaining = order.total_minor - order.refunded_minor
  const open = order.refundable.filter(line => line.steps.length)
  const chosen = open.filter(line => state.form.units[line.item] > 0).map(line => ({ item: line.item, quantity: state.form.units[line.item], amount: line.steps[state.form.units[line.item] - 1] }))
  const sum = list => list.reduce((total, line) => total + line, 0)
  const loose = sum(open.map(line => line.steps.at(-1))) !== remaining
  const all = loose || (chosen.length === open.length && chosen.every(({ item, quantity }) => quantity === open.find(line => line.item === item).steps.length))
  return { remaining, open, loose, all, items: all ? 'all' : chosen.map(({ item, quantity }) => ({ item, quantity })), amount: all ? remaining : sum(chosen.map(line => line.amount)) }
}

function refundForm (order) {
  const { open, loose, all, items, amount, remaining } = refundChoice(order)
  const text = money(amount, order.currency)
  const shipped = order.fulfillment_status === 'shipped'
  const setUnits = units => {
    state.form.units = units
    // Another refund: another id. The same one is only for asking the same again.
    state.form.id = crypto.randomUUID()
    render()
  }
  return h('form', {
    onsubmit: async event => {
      event.preventDefault()
      if (state.busy || !amount || !confirm((order.transfer ? T.refundTransferConfirm : T.refundConfirm)(text))) return
      const { id } = state.form
      const answer = await act('refund', { id, refunded_minor: order.refunded_minor, amount_minor: amount, items, reason: state.form.reason ?? '' })
      if (!answer) return
      const { status, error } = answer.refund
      state.form = null
      if (status === 'done') state.notice = (order.transfer ? T.refundTransferDone : T.refundDone)(text)
      else state.message = status === 'requested' ? T.refundPending : errorText(error)
      render()
    }
  },
  h('strong', {}, T.refundForm),
  order.transfer ? h('p', { class: 'small' }, T.refundTransfer) : null,
  loose
    ? h('p', { class: 'small' }, T.refundLoose)
    : h('table', { class: 'lines' }, h('tbody', {}, open.map(line => {
      const units = state.form.units[line.item] ?? 0
      return h('tr', {},
        h('th', { scope: 'row' }, h('label', { for: `refund-${line.item}` }, itemName(order, line.item))),
        h('td', {}, h('select', { class: 'select', id: `refund-${line.item}`, 'data-focus': `refund-${line.item}`, onchange: event => setUnits({ ...state.form.units, [line.item]: Number(event.target.value) }) },
          Array.from({ length: line.steps.length + 1 }, (_, n) => h('option', { value: n, selected: n === units }, line.item === 'shipping' ? (n ? '1' : '0') : String(n))))),
        h('td', { class: 'num' }, money(units ? line.steps[units - 1] : 0, order.currency)))
    }))),
  loose ? null : h('div', { class: 'actions' }, button(`${T.refundAll} (${money(remaining, order.currency)})`, () => setUnits(Object.fromEntries(open.map(line => [line.item, line.steps.length]))))),
  h('div', { class: 'editor-grid' }, h('div', { class: 'wide editor-field' }, input(T.reason, 'reason', { max: 500 }))),
  h('p', { class: 'muted small' }, !amount ? T.refundNothing : [all && !shipped ? T.refundCancels : null, shipped ? T.refundUnitsShipped : state.meta.stock ? T.refundUnits : null].filter(Boolean).join(' ')),
  h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'button primary', disabled: state.busy || !amount }, T.refundButton(text)), button(T.cancelForm, closeForm)))
}

// What can be done with the order now, the usual thing first.
function nextStep (order) {
  const paid = PAID.includes(order.payment_status)
  const { fulfillment_status: step } = order
  const open = kind => { clearMessages(); state.form = kind; render(); app.querySelector('.next-step form input, .next-step form select')?.focus() }
  const pendingRefund = order.refunds.some(refund => refund.status === 'requested')
  const actions = []
  let text = null
  if (paid && step === 'ready') actions.push(button(T.manufacture, () => act('manufacture'), 'primary'))
  if (paid && ['ready', 'manufacturing'].includes(step) && !pendingRefund) actions.push(button(T.ship, () => open({ kind: 'ship' }), step === 'manufacturing' ? 'primary' : ''))
  if (paid && step === 'inventory_exception') {
    text = T.reviewStock
    if (!pendingRefund) actions.push(button(T.review, () => act('review', { refunded_minor: order.refunded_minor }), 'primary'))
  }
  if (paid && step === 'awaiting_payment') {
    text = T.awaiting
    if (order.has_session) actions.push(button(T.sync, () => act('sync'), 'primary'))
  }
  if (step === 'shipped' && order.delivery) actions.push(button(T.editTracking, () => open({ kind: 'ship', carrier: order.shipment?.carrier ?? '', tracking: order.shipment?.tracking ?? '' })))
  if (paid && !pendingRefund) actions.push(button(T.refund, () => open({ kind: 'refund', id: crypto.randomUUID(), units: {} })))
  if (order.payment_status === 'partially_refunded' && !['shipped', 'cancelled'].includes(step) && !pendingRefund) actions.push(button(T.cancel, () => confirm(T.cancelConfirm) && act('cancel'), 'danger'))
  if (order.payment_status === 'pending') {
    text = T.unpaidOrder
    if (order.has_session) actions.push(button(T.sync, () => act('sync')), button(T.cancelUnpaid, () => confirm(T.cancelUnpaidConfirm) && act('cancel'), 'danger'))
  } else if (['failed', 'expired'].includes(order.payment_status)) text = T.unpaidOrder
  if (!text && !actions.length) return null
  return h('section', { class: 'next-step' }, text ? h('p', {}, text) : null,
    state.form?.kind === 'refund' ? refundForm(order) : state.form?.kind === 'ship' ? shipmentForm(order) : h('div', { class: 'actions' }, actions))
}

function refundsPane (order) {
  if (!order.refunds.length) return null
  return [h('h3', {}, T.refunds), h('ul', { class: 'history' }, order.refunds.map(refund => h('li', {},
    h('span', {}, `${money(refund.amount_minor, order.currency)} · ${refund.items.map(line => line.item === 'shipping' || line.item === 'unassigned' ? itemName(order, line.item) : `${line.quantity} × ${itemName(order, line.item)}`).join(', ')}`,
      h('span', { class: 'muted small' }, [dateText(refund.created_at), refund.reason, refund.error ? reason(refund.error) : null].filter(Boolean).join(' · '))),
    h('span', { class: `chip ${{ requested: 'chip-held', done: 'chip-sent', failed: 'chip-failed' }[refund.status]}` }, T.refundStates[refund.status]),
    refund.status === 'requested' ? button(T.refundCheck, async () => {
      const answer = await act('refund', { id: refund.id })
      if (!answer) return
      if (answer.refund.status === 'requested') state.message = T.refundPending
      else if (answer.refund.status === 'failed') state.message = errorText(answer.refund.error)
      else state.notice = T.refundDone(money(refund.amount_minor, order.currency))
      render()
    }) : null)))]
}

// A PDF of the order: the Worker makes it each time.
async function openPdf (path, body) {
  const id = state.selected
  state.busy = true
  clearMessages()
  render()
  let problem = null
  try {
    const { file, name } = await api(`orders/${id}/${path}`, body, true)
    download(file, name)
  } catch (error) {
    problem = error
  }
  state.busy = false
  if (problem) fail(problem)
  else render()
}

// What is asked to the outbox arrives a little later.
const later = () => setTimeout(load, 2500)

function taxIdForm (order) {
  const { form } = state
  const buyer = () => ({ tax_id: form.tax_id, name: form.name, address: form.address.split('\n').map(line => line.trim()).filter(Boolean) })
  return h('form', {
    class: 'boxed',
    onsubmit: async event => {
      event.preventDefault()
      if (state.busy || !confirm(T.issueConfirm) || !await act('taxid', buyer())) return
      state.notice = T.issued
      render()
      later()
    }
  },
  h('strong', {}, T.addTaxIdForm),
  h('p', { class: 'muted small' }, T.addTaxIdNote),
  h('div', { class: 'editor-grid' },
    input(T.taxId, 'tax_id', { max: 20 }),
    input(T.fiscalName, 'name', { max: 120 }),
    h('label', { class: 'editor-field wide' }, h('span', {}, T.fiscalAddress, h('span', { class: 'muted' }, ` (${T.oneLineEach})`)), h('textarea', { class: 'input', rows: 4, maxlength: 730, 'data-focus': 'form-address', oninput: event => { form.address = event.target.value } }, form.address))),
  h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'button primary', disabled: state.busy }, T.issue), button(T.draft, () => openPdf('taxid', { ...buyer(), draft: true })), button(T.cancelForm, closeForm)))
}

function invoicesPane (order) {
  if (!order.invoices.length && !order.can_invoice) return null
  const places = ['buyer', ...(state.meta.drive ? ['drive'] : []), ...(state.meta.advisor ? ['advisor'] : [])]
  const dayText = date => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date))
  // The last copy in each place.
  const copies = invoice => ['buyer', 'drive', 'advisor'].map(place => invoice.deliveries.findLast(({ destination }) => destination === place)).filter(Boolean).flatMap(({ destination, link, delivered_at: at }) => {
    const text = `${T.copyDone[destination]}: ${shortDate(at)}`
    return [' · ', isUrl(link) ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, text) : text]
  })
  const openForm = () => {
    clearMessages()
    state.form = { kind: 'taxid', tax_id: '', name: order.can_add_tax_id.name, address: order.can_add_tax_id.address.join('\n') }
    render()
    app.querySelector('[data-focus="form-tax_id"]')?.focus()
  }
  const ask = async (invoice, to) => {
    if (!await act('resend', { id: crypto.randomUUID(), invoice_id: invoice.id, to })) return
    state.notice = T.copyAsked
    render()
    later()
  }
  return [h('h3', {}, T.invoices),
    order.can_invoice ? h('div', { class: 'actions' }, h('span', { class: 'muted' }, T.invoiceMissing), button(T.invoiceIssue, () => act('invoice').then(answer => answer && later()))) : null,
    h('ul', { class: 'history invoices' }, order.invoices.map(invoice => h('li', {},
      h('span', {}, h('strong', {}, invoice.number), ` · ${money(invoice.total_minor, order.currency)}`,
        h('span', { class: 'muted small' }, [dayText(invoice.date), invoice.tax_id ? `${invoice.name} (${invoice.tax_id})` : null].filter(Boolean).join(' · '), copies(invoice))),
      h('span', { class: `chip ${invoice.replaced_by ? 'chip-discarded' : invoice.refund ? 'chip-held' : 'chip-sent'}` }, invoice.replaced_by ? T.invoiceReplaced(invoice.replaced_by) : invoice.refund ? T.invoiceRefund : T.invoiceCurrent),
      h('div', { class: 'actions' },
        button(T.invoiceDownload, () => openPdf(`invoices/${invoice.id}`), '', { 'aria-label': `${T.invoiceDownload} ${invoice.number}` }),
        places.map(place => button(T.copyTo[place], () => ask(invoice, place), '', { 'aria-label': `${T.copyTo[place]}: ${invoice.number}` })),
        invoice.tax_id && !invoice.refund ? button(T.correct, null, '', { disabled: true, title: T.correctNote, 'aria-describedby': 'correct-note' }) : null)))),
    order.invoices.some(invoice => invoice.tax_id && !invoice.refund) ? h('p', { class: 'muted small', id: 'correct-note' }, T.correctNote) : null,
    order.can_add_tax_id ? (state.form?.kind === 'taxid' ? taxIdForm(order) : h('div', { class: 'actions' }, button(T.addTaxId, openForm))) : null]
}

function noticesPane (order) {
  if (!order.notices.length) return null
  return [h('h3', {}, T.notices), h('ul', { class: 'history' }, order.notices.map(notice => {
    const error = notice.last_error ?? ''
    const doubt = error.startsWith('maybe_sent:')
    const skipped = error.startsWith('skipped:')
    const [label, tone] = notice.status === 'delivered' ? (skipped ? [T.noticeSkipped, 'chip-discarded'] : [/^invoice\.(?!buyer)/.test(notice.event_type) ? T.refundStates.done : T.noticeSent, 'chip-sent']) : notice.held ? (doubt ? [T.noticeDoubt, 'chip-held'] : [T.noticeHeld, 'chip-failed']) : [T.noticeQueued, '']
    return h('li', {},
      h('span', {}, T.noticeNames[notice.event_type] ?? notice.event_type, h('span', { class: 'muted small' }, [dateText(notice.updated_at), error && error !== 'sending' ? reason(error.replace(/^(skipped|maybe_sent):/, '')) : null].filter(Boolean).join(' · '))),
      h('span', { class: `chip ${tone}` }, label),
      notice.held ? button(doubt ? T.noticeAgain : T.noticeSend, () => (!doubt || confirm(T.noticeAgainConfirm)) && act('notice', { event_key: notice.event_key }).then(answer => answer && later())) : null)
  }))]
}

function detailPane () {
  if (!state.selected) return null
  const order = state.detail
  if (!order) return h('section', { class: 'detail-pane empty' }, h('div', { class: 'loader', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { class: 'sr-only' }, T.loading)))
  const { shipment } = order
  const live = !state.meta.test
  return h('section', { class: 'detail-pane', 'aria-label': `${T.order} ${shortId(order.id)}`, 'data-scroll': 'detail', 'aria-busy': String(state.busy) },
    h('div', { class: 'detail-head' },
      h('button', { type: 'button', class: 'button icon-button back', 'aria-label': T.back, onclick: () => select(null) }, icon('arrow_back')),
      h('h2', { tabindex: -1 }, `${T.order} ${shortId(order.id)}`),
      h('button', { type: 'button', class: 'button icon-button close', 'aria-label': T.close, onclick: () => select(null) }, icon('close'))),
    h('p', { class: 'chips' }, chips(order), h('span', { class: 'muted small' }, `${T.placed}: ${dateText(order.created_at)}`)),
    warnings(order),
    nextStep(order),
    h('h3', {}, T.items),
    lines(order),
    rateLine(order),
    h('h3', {}, T.delivery),
    deliveryPane(order),
    companyPane(order),
    shipment ? [h('h3', {}, T.shipment), h('dl', { class: 'fields' }, field(T.shippedOn, dateText(shipment.shipped_at)), field(T.carrier, shipment.carrier), field(T.shipment, shipment.tracking, isUrl(shipment.tracking) ? shipment.tracking : null))] : null,
    refundsPane(order),
    invoicesPane(order),
    order.documents_sent_at !== undefined && order.payment_status !== 'pending'
      ? [h('h3', {}, T.documents), h('ul', { class: 'history' }, h('li', {}, h('span', {}, order.documents_sent_at ? `${T.documentsSent}: ${dateText(order.documents_sent_at)}` : T.documentsPending), button(order.documents_sent_at ? T.documentsUnmark : T.documentsMark, () => act('documents', { sent: !order.documents_sent_at }))))]
      : null,
    noticesPane(order),
    order.quote ? [h('h3', {}, T.fromQuote), h('div', { class: 'actions' }, button(order.quote.reference, () => openQuote(order.quote.id)), order.transfer ? h('span', { class: 'muted' }, T.paidTransfer) : null)] : null,
    order.payment_intent ? [h('h3', {}, T.stripe), h('p', {}, h('a', { href: `https://dashboard.stripe.com/${live ? '' : 'test/'}payments/${order.payment_intent}`, target: '_blank', rel: 'noopener noreferrer' }, order.payment_intent))] : null)
}

function stockPage () {
  const save = async (event, product) => {
    event.preventDefault()
    const text = (state.stockDrafts[product.id] ?? '').trim()
    if (!/^\d{1,7}$/.test(text)) {
      state.message = errorText('invalid_quantity')
      return render()
    }
    state.busy = true
    clearMessages()
    render()
    try {
      state.stock = (await api('inventory', { product_id: product.id, available: Number(text), seen: product.available })).products
      delete state.stockDrafts[product.id]
      state.notice = T.saved
      state.busy = false
      render()
    } catch (error) {
      delete state.stockDrafts[product.id]
      state.busy = false
      if (error.status === 401 || error.code === 'forbidden') return fail(error)
      await load()
      state.message = errorText(error.code)
      render()
    }
  }
  return h('section', { class: 'stock-page', 'data-scroll': 'stock' },
    h('p', { class: 'muted' }, T.stockIntro),
    state.stock
      ? h('table', { class: 'data-table stock-table' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, T.product), h('th', { scope: 'col', class: 'col-sku' }, 'SKU'), h('th', { scope: 'col', class: 'num' }, T.reserved), h('th', { scope: 'col' }, T.available))),
        h('tbody', {}, state.stock.map(product => {
          const draft = state.stockDrafts[product.id]
          return h('tr', {},
            h('td', {}, product.name, product.active ? null : h('span', { class: 'muted small' }, ` · ${T.inactive}`)),
            h('td', { class: 'col-sku' }, product.sku),
            h('td', { class: 'num' }, String(product.held)),
            h('td', {}, h('form', { class: 'stock-edit', onsubmit: event => save(event, product) },
              h('input', {
                class: 'input num', inputmode: 'numeric', 'aria-label': `${T.available}: ${product.name}`, value: draft ?? String(product.available), 'data-focus': `stock-${product.id}`, maxlength: 7,
                oninput: event => {
                  state.stockDrafts[product.id] = event.target.value
                  event.target.form.querySelector('button').disabled = event.target.value.trim() === String(product.available)
                }
              }),
              h('button', { type: 'submit', class: 'button', disabled: state.busy || draft === undefined || draft.trim() === String(product.available) }, T.save))))
        })))
      : h('div', { class: 'loader delayed' }, h('span', { class: 'spinner', 'aria-hidden': 'true' })))
}

const quotes = globalThis.soleaQuotes({ h, icon, button, api, lang, render, fail, download, dateText, shortDate, countryName, reason, errorText, state, clearMessages, openOrder: async id => { if (!quotes.mayLeave()) return; quotes.own.edit = null; state.tab = 'orders'; state.view = 'all'; state.selected = null; await load(); await select(id) } })

// --- Painting: everything again, keeping the focus and the scroll ---

function render () {
  if (!state.meta) return
  const active = document.activeElement
  const focused = active?.dataset?.focus
  const caret = focused && 'selectionStart' in active ? active.selectionStart : null
  const main = state.tab === 'stock'
    ? stockPage()
    : state.tab === 'quotes'
      ? quotes.page()
      : state.tab === 'contacts'
        ? quotes.contactsPage()
        : h('div', { class: `layout orders-layout${state.selected ? ' has-detail' : ''}` },
      h('section', { class: 'table-pane', 'aria-label': T.title, 'aria-busy': String(state.busy) },
        ordersBar(),
        state.view === 'unpaid' ? h('p', { class: 'pad muted small' }, T.unpaidHint) : null,
        h('div', { class: 'table-scroll', 'data-scroll': 'list' }, ordersTable(), h('div', { class: 'table-foot' }, state.cursor ? button(T.more, () => load({ more: true })) : null))),
      detailPane())
  app.replaceChildren(toolbar(), ...banners().filter(Boolean), main)
  app.setAttribute('aria-busy', String(state.busy))
  for (const node of app.querySelectorAll('[data-scroll]')) {
    node.scrollTop = scrolls.get(node.dataset.scroll) ?? 0
    node.addEventListener('scroll', () => scrolls.set(node.dataset.scroll, node.scrollTop), { passive: true })
  }
  if (focused) {
    const node = app.querySelector(`[data-focus="${CSS.escape(focused)}"]`)
    node?.focus({ preventScroll: true })
    if (node && caret !== null && node.setSelectionRange) node.setSelectionRange(caret, caret)
  }
}

async function exportCsv () {
  state.busy = true
  clearMessages()
  const orders = []
  let cursor = null
  try {
    do {
      state.notice = T.preparing(orders.length)
      render()
      const page = await api(`export?${new URLSearchParams({ view: state.view, ...(state.query ? { q: state.query } : {}), ...(cursor ? { cursor } : {}) })}`)
      orders.push(...page.orders)
      cursor = page.cursor
    } while (cursor && orders.length < EXPORT_MAX)
    download(new Blob([globalThis.soleaOrdersCsv(orders, { lang, states: T.states })], { type: 'text/csv;charset=utf-8' }), `${T.title.toLowerCase()}-${state.view}-${new Date().toLocaleDateString('sv-SE')}.csv`)
  } catch (error) {
    state.busy = false
    state.notice = null
    return fail(error)
  }
  state.busy = false
  state.notice = cursor ? T.truncated(orders.length) : null
  render()
}

if (framedElsewhere()) document.documentElement.replaceChildren()
else {
  adoptTheme()
  document.title = `${T.title} · ${document.title.split(' · ').slice(1).join(' · ')}`.replace(/ · $/, '')
  // The mail of an order opens it (/admin/orders/#<id>), and the one of a request its quote (#quote=<id>).
  const named = text => ({ order: ORDER_ID.test(text.toLowerCase()) ? text.toLowerCase() : null, quote: /^quote=([\w-]{16,64})$/.exec(text)?.[1] ?? null })
  const waiting = () => {
    if (!sessionToken()) return ''
    try {
      const text = sessionStorage.getItem(NEXT_ORDER) ?? ''
      sessionStorage.removeItem(NEXT_ORDER)
      return text
    } catch {
      return ''
    }
  }
  const { order, quote } = named(location.hash.slice(1) || waiting())
  state.selected = order
  state.wanted = quote
  // Always the orders first: they say what this shop has.
  load().then(() => { if (state.meta && quote) openQuote(quote) })
  window.addEventListener('hashchange', () => {
    const next = named(location.hash.slice(1))
    if (!state.meta || (!next.order && !next.quote) || !quotes.mayLeave()) return
    if (next.quote) openQuote(next.quote)
    else if (next.order !== state.selected) { quotes.own.edit = null; state.tab = 'orders'; select(next.order) }
  })
  window.addEventListener('storage', event => { if (event.key === 'sveltia-cms.user') load() })
  window.addEventListener('focus', adoptTheme)
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', adoptTheme)
}

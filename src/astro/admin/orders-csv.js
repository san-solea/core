// Rows as a file for a spreadsheet. As a global, like the rest of this file, so that it can be tested on its own.
globalThis.soleaCsv = function (rows, lang) {
  // What a Spanish spreadsheet opens as columns.
  const separator = lang === 'es' ? ';' : ','
  const cell = value => {
    const text = String(value ?? '')
    // The buyer writes some of these: nothing runs as a formula when the file is opened.
    const safe = /^\s*[=+\-@\t\r＝＋－＠]/.test(text) && !/^\+[\d\s().-]+$/.test(text) && !/^-?\d+([.,]\d+)?$/.test(text) ? `'${text}` : text
    return safe.includes(separator) || /["\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  return `\ufeff${rows.map(row => row.map(cell).join(separator)).join('\r\n')}\r\n`
}

// The orders of a view: one row per line, shipping and discount included, so that each column adds up to what was
// charged.
globalThis.soleaOrdersCsv = function (orders, { lang, states }) {
  const es = lang === 'es'
  const heads = es
    ? ['Pedido', 'Fecha', 'Pago', 'Estado', 'Comprador', 'Correo', 'Teléfono', 'Empresa', 'NIF', 'Destinatario', 'Dirección', 'CP', 'Localidad', 'Provincia', 'País', 'Referencia', 'Artículo', 'Cantidad', 'Base', 'IVA %', 'IVA', 'Total', 'Devuelto', 'Moneda', 'Transportista', 'Seguimiento', 'Fecha de envío', 'Forma de pago', 'Pago en Stripe', 'Presupuesto']
    : ['Order', 'Date', 'Payment', 'State', 'Buyer', 'Email', 'Phone', 'Company', 'Tax ID', 'Recipient', 'Address', 'Postal code', 'City', 'Region', 'Country', 'SKU', 'Item', 'Quantity', 'Net', 'VAT %', 'VAT', 'Total', 'Refunded', 'Currency', 'Carrier', 'Tracking', 'Shipped on', 'Paid by', 'Payment in Stripe', 'Quote']
  const date = seconds => seconds ? new Date(seconds * 1000).toLocaleString('sv-SE') : ''
  const rows = orders.flatMap(order => {
    const number = (value, digits) => value.toFixed(digits).replace('.', es ? ',' : '.')
    const money = minor => number(minor / 10 ** order.minor_unit, order.minor_unit)
    const items = JSON.parse(order.items)
    const totals = JSON.parse(order.totals)
    const refunded = JSON.parse(order.refunded_items)
    const back = item => refunded.filter(row => row.item === item).reduce((sum, row) => sum + row.amount_minor, 0)
    const lines = totals.lines.map((line, index) => [line.sku, items[index]?.name, line.quantity, line.netMinor, line.taxRateBps, line.taxMinor, line.totalMinor, back(order.quote ? `line-${index + 1}` : line.productId)])
    if (totals.discountMinor) lines.push(['', es ? 'Descuento' : 'Discount', 1, -totals.discountNetMinor, totals.discountTax.rateBps, -totals.discountTaxMinor, -(totals.discountNetMinor + totals.discountTaxMinor), 0])
    if (totals.shippingTotalMinor) lines.push(['', es ? 'Envío' : 'Shipping', 1, totals.shippingNetMinor, totals.shippingTax.rateBps, totals.shippingTaxMinor, totals.shippingTotalMinor, back('shipping')])
    // Returned from Stripe, or without saying for what.
    const loose = order.refund_amount_minor - lines.reduce((sum, line) => sum + line[7], 0)
    if (loose > 0) lines.push(['', es ? 'Devolución sin artículo' : 'Refund without item', '', 0, 0, 0, 0, loose])
    return lines.map(([sku, name, quantity, net, rate, tax, total, returned]) => [
      order.id, date(order.created_at), states[order.payment_status] ?? order.payment_status, states[order.fulfillment_status] ?? order.fulfillment_status,
      order.buyer_name, order.buyer_email, order.buyer_phone, order.buyer_business_name, order.buyer_tax_id,
      order.recipient_name, [order.address_line1, order.address_line2].filter(Boolean).join(', '), order.postal_code, order.locality, order.administrative_area, order.country_code,
      sku, name, quantity, money(net), number(rate / 100, rate % 100 ? 2 : 0), money(tax), money(total), money(returned), order.currency.toUpperCase(),
      order.carrier, order.tracking, date(order.shipped_at), order.payment_method === 'transfer' ? (es ? 'Transferencia' : 'Bank transfer') : (es ? 'Tarjeta' : 'Card'), order.payment_intent_id, order.quote
    ])
  })
  return globalThis.soleaCsv([heads, ...rows], lang)
}

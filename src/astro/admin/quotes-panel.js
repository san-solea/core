// The quotes and the contacts of the orders panel. Apart from it, and as a global, because most of it is one editor.
// The Worker adds up and decides; here is only what is written, and a total to look at meanwhile.
globalThis.soleaQuotes = function ({ h, icon, button, api, lang, render, fail, download, dateText, shortDate, countryName, reason, errorText, state, clearMessages, openOrder }) {
  const T = {
    es: {
      requests: 'Solicitudes de la web', none: 'No hay solicitudes pendientes.', quotes: 'Presupuestos', noQuotes: 'Todavía no hay presupuestos.', prepare: 'Preparar', blank: 'Nuevo presupuesto', newTitle: 'Presupuesto nuevo', more: 'Cargar más',
      review: 'Posible spam', number: 'Número', customer: 'Cliente', total: 'Total', state: 'Estado', noName: 'Sin nombre',
      states: { draft: 'Borrador', sent: 'Enviado', paid: 'Pagado', cancelled: 'Cancelado', expired: 'Caducado' }, methods: { card: 'tarjeta', transfer: 'transferencia' },
      requested: 'Lo que pidió', name: 'Nombre', email: 'Correo', phone: 'Teléfono', business: 'Razón social', taxId: 'NIF', line1: 'Dirección', line2: 'Piso, puerta…', locality: 'Localidad', region: 'Provincia', postal: 'Código postal', country: 'País', language: 'Idioma del presupuesto', languages: { es: 'Español', en: 'Inglés' },
      addressHint: 'Con tarjeta, la dirección la pide Stripe. Aquí solo hace falta entera para marcar una transferencia.',
      lines: 'Qué se presupuesta', description: 'Concepto', quantity: 'Cantidad', unit: 'Precio', remove: 'Quitar línea', addProduct: 'Añadir un producto', productHint: 'nombre o código', addLine: 'Añadir otra línea',
      shipping: 'Envío', discount: 'Descuento', discountTypes: { amount: 'Importe', percent: '%' }, tax: 'IVA', taxes: { inclusive: rate => `${rate} %, incluido en los precios`, exclusive: rate => `${rate} %, se suma a los precios`, exempt: () => 'Sin IVA' }, exemptNote: 'Motivo, como sale en el documento', chooseNote: 'Elige el motivo',
      elsewhere: 'La tienda no tiene este destino en sus tarifas: el IVA lo tienes que elegir tú. Si dudas, pregunta a tu gestoría.', exemptHint: 'Los precios no cambian solos al quitar el IVA.', withoutTax: rate => `Quitar el ${rate} % a los precios de la tienda`,
      subtotal: 'Subtotal', taxIncluded: 'IVA incluido', taxAdded: 'IVA', weight: 'Peso',
      delivery: 'Plazo de entrega', deliveryHint: 'p. ej. de 7 a 10 días laborables', validity: 'Válido durante (días)', note: 'Nota para el cliente', invoice: 'Enviar la factura al cliente cuando pague',
      save: 'Guardar', saved: 'Guardado.', pdf: 'Ver PDF', send: 'Enviar', resend: 'Enviar otra vez', transfer: 'Ha pagado por transferencia', cancel: 'Cancelar presupuesto',
      sendConfirm: (email, total) => `¿Enviar a ${email} un presupuesto de ${total}?`, sendTest: 'Es una tienda de prueba: el correo llega a la dirección de la tienda.', sent: 'Presupuesto enviado. El correo sale en unos segundos.', edited: 'Guardado. El enlace que tenía el cliente ya no sirve para pagar: envíaselo otra vez.',
      transferConfirm: (total, invoices) => `¿Han llegado ${total} a la cuenta del banco? Se crea el pedido como pagado${invoices ? ' y se emite su factura' : ''}.`, transferred: 'Pagado. Ya está en Pedidos.', cancelConfirm: 'El cliente ya no podrá pagarlo. ¿Cancelar?', leave: 'Hay cambios sin guardar. ¿Salir sin guardarlos?',
      noWays: 'El presupuesto no dirá cómo pagar: la tienda no tiene abierto el pago con tarjeta ni una cuenta para transferencias.', link: 'Enlace del cliente', copy: 'Copiar enlace', copied: 'Copiado', openOrder: 'Ver el pedido', sentOn: 'Enviado', validUntil: 'Válido hasta', paidOn: 'Pagado', mails: 'Correos', mailStates: { sent: 'Enviado', queued: 'En cola', held: 'Sin enviar', doubt: 'Pudo llegar', skipped: 'No hacía falta' }, again: 'Enviar', againConfirm: 'Este correo pudo llegar. ¿Enviarlo otra vez?',
      gone: 'Esa solicitud ya no está entre las pendientes.', back: 'Volver', close: 'Cerrar', wrongAmount: 'Revisa lo marcado: los importes son números, como 12,50.',
      contacts: 'Contactos', contactsIntro: 'Personas que marcaron la casilla para recibir novedades al comprar. A nadie más se le puede escribir.', brevo: 'Se pasan solas a tu lista de Brevo, y quien se da de baja allí sale también de aquí.', noContacts: 'Todavía no hay nadie.', since: 'Desde', order: 'Pedido', active: 'De alta', left: 'De baja', unsubscribe: 'Dar de baja', unsubscribeConfirm: email => `¿Dar de baja a ${email}? Solo puede volver marcando otra vez la casilla.`, unsubscribed: 'Dado de baja.', csv: 'Descargar CSV', consent: 'Texto aceptado'
    },
    en: {
      requests: 'Requests from the site', none: 'No pending requests.', quotes: 'Quotes', noQuotes: 'No quotes yet.', prepare: 'Prepare', blank: 'New quote', newTitle: 'New quote', more: 'Load more',
      review: 'Possible spam', number: 'Number', customer: 'Customer', total: 'Total', state: 'State', noName: 'No name',
      states: { draft: 'Draft', sent: 'Sent', paid: 'Paid', cancelled: 'Cancelled', expired: 'Expired' }, methods: { card: 'card', transfer: 'transfer' },
      requested: 'What they asked for', name: 'Name', email: 'Email', phone: 'Phone', business: 'Company', taxId: 'Tax ID', line1: 'Address', line2: 'Flat, floor…', locality: 'City', region: 'Region', postal: 'Postal code', country: 'Country', language: 'Language of the quote', languages: { es: 'Spanish', en: 'English' },
      addressHint: 'With a card, Stripe asks for the address. Here it is only needed in full to mark a transfer.',
      lines: 'What is quoted', description: 'Description', quantity: 'Quantity', unit: 'Price', remove: 'Remove line', addProduct: 'Add a product', productHint: 'name or code', addLine: 'Add another line',
      shipping: 'Shipping', discount: 'Discount', discountTypes: { amount: 'Amount', percent: '%' }, tax: 'VAT', taxes: { inclusive: rate => `${rate}%, included in the prices`, exclusive: rate => `${rate}%, added to the prices`, exempt: () => 'No VAT' }, exemptNote: 'Reason, as the document says it', chooseNote: 'Choose the reason',
      elsewhere: 'The shop has no rates for this place: you have to choose the VAT. If in doubt, ask your accountant.', exemptHint: 'The prices do not change by themselves when the VAT is removed.', withoutTax: rate => `Take the ${rate}% out of the shop’s prices`,
      subtotal: 'Subtotal', taxIncluded: 'VAT included', taxAdded: 'VAT', weight: 'Weight',
      delivery: 'Delivery time', deliveryHint: 'e.g. 7 to 10 working days', validity: 'Valid for (days)', note: 'Note for the customer', invoice: 'Send the invoice to the customer when they pay',
      save: 'Save', saved: 'Saved.', pdf: 'See PDF', send: 'Send', resend: 'Send again', transfer: 'Paid by bank transfer', cancel: 'Cancel quote',
      sendConfirm: (email, total) => `Send a quote of ${total} to ${email}?`, sendTest: 'This is a test shop: the mail goes to the shop’s address.', sent: 'Quote sent. The mail leaves in a few seconds.', edited: 'Saved. The link the customer had can no longer be paid: send it again.',
      transferConfirm: (total, invoices) => `Has ${total} arrived in the bank account? The order is created as paid${invoices ? ' and its invoice is issued' : ''}.`, transferred: 'Paid. It is in Orders now.', cancelConfirm: 'The customer will no longer be able to pay it. Cancel?', leave: 'There are unsaved changes. Leave without saving them?',
      noWays: 'The quote will not say how to pay: the shop has neither card payments open nor an account for transfers.', link: 'Customer’s link', copy: 'Copy link', copied: 'Copied', openOrder: 'See the order', sentOn: 'Sent', validUntil: 'Valid until', paidOn: 'Paid', mails: 'Mails', mailStates: { sent: 'Sent', queued: 'Queued', held: 'Not sent', doubt: 'May have arrived', skipped: 'Not needed' }, again: 'Send', againConfirm: 'This mail may have arrived. Send it again?',
      gone: 'That request is no longer pending.', back: 'Back', close: 'Close', wrongAmount: 'Check what is marked: amounts are numbers, like 12.50.',
      contacts: 'Contacts', contactsIntro: 'People who ticked the box to get news when buying. Nobody else may be written to.', brevo: 'They go to your Brevo list by themselves, and whoever unsubscribes there leaves here too.', noContacts: 'Nobody yet.', since: 'Since', order: 'Order', active: 'Subscribed', left: 'Unsubscribed', unsubscribe: 'Unsubscribe', unsubscribeConfirm: email => `Unsubscribe ${email}? They can only come back by ticking the box again.`, unsubscribed: 'Unsubscribed.', csv: 'Download CSV', consent: 'Text accepted'
    }
  }[lang]
  const COUNTRIES = 'AD AE AF AG AI AL AM AO AR AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CD CF CG CH CI CK CL CM CN CO CR CV CW CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IQ IS IT JE JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MK ML MM MN MO MQ MR MS MT MU MV MW MX MY MZ NA NC NE NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PY QA RE RO RS RU RW SA SB SC SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SZ TC TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VN VU WF WS YE YT ZA ZM ZW'.split(' ')
  const CUSTOMER = ['name', 'email', 'phone', 'business_name', 'tax_id', 'line1', 'line2', 'locality', 'region', 'postal_code', 'country']

  // `edit`: what is open, with its form already built, so that painting the page again loses nothing written.
  const own = { quotes: null, cursor: null, setup: null, requests: [], edit: null, contacts: null, contactsCursor: null, brevo: false }

  // --- Amounts ---

  const comma = lang === 'es'
  const money = minor => new Intl.NumberFormat(lang, { style: 'currency', currency: own.setup.currency, minimumFractionDigits: own.setup.minor_unit }).format(minor / 10 ** own.setup.minor_unit)
  const percent = bps => String(bps / 100).replace('.', comma ? ',' : '.')
  const written = (minor, digits = own.setup.minor_unit) => (minor / 10 ** digits).toFixed(digits).replace('.', comma ? ',' : '.')
  // «1.234,50», «1234.5» or nothing. `null`: it is not an amount.
  function parse (text, digits = own.setup.minor_unit) {
    const plain = text.replace(/[€$£%]/g, '').trim()
    if (!plain) return 0
    // Thousands only in threes: «12 50» is a slip, not 1250. «1.234» is a thousand and something in Spanish, and
    // «1,234» in English.
    const [, grouped, , cents] = plain.match(comma ? /^(\d{1,3}(?:([.\s])\d{3})(?:\2\d{3})*)(?:,(\d*))?$/ : /^(\d{1,3}(?:([,\s])\d{3})(?:\2\d{3})*)(?:\.(\d*))?$/) ?? []
    const [, whole, fraction = ''] = grouped ? [null, grouped.replace(/\D/g, ''), cents] : plain.match(/^(\d+)(?:[.,](\d*))?$/) ?? []
    return whole === undefined || whole.length > 9 || fraction.length > digits ? null : Number(whole + fraction.padEnd(digits, '0'))
  }
  const half = (numerator, denominator) => Math.floor((2 * numerator + denominator) / (2 * denominator))

  function totals ({ lines, discount, shipping_minor: shipping, tax }) {
    const taxOf = amount => tax.mode === 'exempt' ? 0 : half(amount * tax.rate_bps, tax.mode === 'inclusive' ? 10000 + tax.rate_bps : 10000)
    const amounts = lines.map(line => line.unit_minor * line.quantity)
    const subtotal = amounts.reduce((sum, amount) => sum + amount, 0)
    const less = !discount ? 0 : discount.type === 'percent' ? half(subtotal * discount.value, 10000) : discount.value
    const linesTax = amounts.reduce((sum, amount) => sum + taxOf(amount), 0)
    const taxMinor = linesTax - Math.min(linesTax, Math.max(taxOf(less), tax.mode === 'inclusive' ? less - (subtotal - linesTax) : less === subtotal ? linesTax : 0)) + taxOf(shipping)
    return { subtotal, less, shipping, tax: taxMinor, total: subtotal - less + shipping + (tax.mode === 'exclusive' ? taxMinor : 0) }
  }

  // --- Reading ---

  async function load ({ more = false } = {}) {
    const answer = await api(`quotes${more && own.cursor ? `?cursor=${encodeURIComponent(own.cursor)}` : ''}`)
    own.quotes = more ? [...own.quotes, ...answer.quotes.filter(quote => !own.quotes.some(known => known.id === quote.id))] : answer.quotes
    own.cursor = answer.cursor
    if (answer.setup) Object.assign(own, { setup: answer.setup, requests: answer.requests })
  }

  // One request at a time, with the buttons off. Whatever goes wrong is said, and what was written stays.
  async function busy (work) {
    if (state.busy) return
    state.busy = true
    clearMessages()
    mark([])
    render()
    let problem = null
    try {
      await work()
    } catch (error) {
      problem = error
    }
    state.busy = false
    if (!problem) return render()
    fail(problem)
    if (problem.fields?.length) mark(problem.fields, true)
  }

  // --- The editor ---

  const dirty = () => Boolean(own.edit && !own.edit.locked && JSON.stringify(own.edit.read()) !== own.edit.before)
  const mayLeave = () => !dirty() || confirm(T.leave)

  function mark (fields, focus = false) {
    if (!own.edit) return
    const nodes = [...own.edit.form.querySelectorAll('[data-path]')]
    for (const node of nodes) node.toggleAttribute('aria-invalid', false)
    const wrong = nodes.filter(node => fields.includes(node.dataset.path) || (fields.includes('lines') && node.dataset.path === 'add'))
    for (const node of wrong) node.setAttribute('aria-invalid', 'true')
    if (focus) wrong[0]?.focus()
  }

  const blankDraft = () => ({ submission_id: null, language: own.setup.language, customer: { country: own.setup.places[0]?.country ?? '' }, lines: [], shipping_minor: 0, discount: null, tax: null, delivery: '', note: '', validity_days: own.setup.validity_days, invoice_requested: false })

  function fromRequest (request) {
    const { country: _, ...customer } = request.customer
    return { ...blankDraft(), submission_id: request.id, language: request.language, customer: { ...customer, country: request.country || blankDraft().customer.country, postal_code: request.postal_code || request.customer.postal_code || '' }, lines: request.lines }
  }

  function fromQuote ({ data }) {
    const c = data.customer
    return {
      submission_id: data.submissionId ?? null,
      language: data.language,
      customer: { name: c.name, email: c.email, phone: c.phone, business_name: c.businessName, tax_id: c.taxId, line1: c.line1, line2: c.line2, locality: c.locality, region: c.region, postal_code: c.postalCode, country: c.country },
      lines: data.lines.map(line => ({ product_id: line.productId, description: line.description, quantity: line.quantity, unit_minor: line.unitMinor })),
      shipping_minor: data.shipping?.totalMinor ?? 0,
      discount: data.discount && { type: data.discount.type, value: data.discount.value },
      tax: { mode: data.tax.mode, rate_bps: data.tax.rateBps, ...(data.tax.note ? { note: data.tax.note } : {}) },
      delivery: data.delivery,
      note: data.note,
      validity_days: data.validityDays,
      invoice_requested: Boolean(data.invoiceRequested)
    }
  }

  function build ({ quote = null, request = null }) {
    const { setup } = own
    const draft = quote ? fromQuote(quote) : request ? fromRequest(request) : blankDraft()
    const locked = quote ? ['paid', 'cancelled'].includes(quote.status) : false
    const nameOf = product => product.names[draft.language] ?? Object.values(product.names)[0]
    const label = product => `${product.code ?? product.sku} · ${nameOf(product)}`
    const box = (path, value, attrs = {}) => h('input', { class: 'input', value: value ?? '', disabled: locked, autocomplete: 'off', 'data-path': path, 'data-focus': `quote-${path}`, ...attrs })
    const pick = (path, options, value, attrs = {}) => h('select', { class: 'select', disabled: locked, 'data-path': path, 'data-focus': `quote-${path}`, ...attrs }, options.map(([key, text]) => h('option', { value: key, selected: String(key) === String(value) }, text)))
    const labelled = (text, control, wide = false) => h('label', { class: `editor-field${wide ? ' wide' : ''}` }, h('span', {}, text), control)

    const c = draft.customer
    const customer = Object.fromEntries(CUSTOMER.filter(key => key !== 'country').map(key => [key, box(`customer.${key}`, c[key], { maxlength: { name: 120, email: 254, phone: 32, business_name: 120, tax_id: 40, line1: 120, line2: 120, locality: 100, region: 100, postal_code: 16 }[key], ...(key === 'email' ? { type: 'email' } : key === 'phone' ? { type: 'tel' } : {}) })]))
    customer.country = pick('customer.country', COUNTRIES.map(code => [code, countryName(code)]).sort((a, b) => a[1].localeCompare(b[1], lang)), c.country)

    const language = pick('language', Object.entries(T.languages), draft.language)
    const shipping = box('shipping_minor', draft.shipping_minor ? written(draft.shipping_minor) : '', { inputmode: 'decimal', class: 'input money', placeholder: written(0) })
    const discountType = pick('discount-type', Object.entries(T.discountTypes), draft.discount?.type ?? 'amount', { 'aria-label': T.discount })
    const discountValue = box('discount', draft.discount ? written(draft.discount.value, draft.discount.type === 'percent' ? 2 : setup.minor_unit) : '', { inputmode: 'decimal', class: 'input money' })
    const delivery = box('delivery', draft.delivery, { maxlength: 200, placeholder: T.deliveryHint })
    const validity = box('validity_days', draft.validity_days, { type: 'number', min: 1, max: 90, class: 'input small-number' })
    const note = h('textarea', { class: 'input', rows: 3, maxlength: 1000, disabled: locked, 'data-path': 'note' }, draft.note)
    const invoice = h('input', { type: 'checkbox', checked: draft.invoice_requested, disabled: locked })

    // --- VAT: the shop's own rates. The place proposes one until somebody chooses.
    const placeTax = () => {
      const here = setup.places.filter(({ country }) => country === customer.country.value)
      const postal = customer.postal_code.value.replace(/\s/g, '').toUpperCase()
      return (here.find(({ prefixes }) => prefixes?.some(prefix => postal.startsWith(prefix))) ?? here.find(({ prefixes }) => !prefixes))?.tax
    }
    const position = tax => setup.taxes.findIndex(({ mode, rate_bps: rate }) => mode === tax?.mode && rate === tax.rate_bps)
    let chosen = draft.tax !== null
    const proposed = draft.tax ?? placeTax()
    const tax = pick('tax', setup.taxes.map(({ mode, rate_bps: rate }, index) => [index, T.taxes[mode](percent(rate))]), Math.max(0, position(proposed)))
    const exemptNote = pick('tax-note', [['', T.chooseNote], ...setup.exempt_notes.map(text => [text, text])], proposed?.note ?? '')
    const noteField = labelled(T.exemptNote, exemptNote, true)
    const taxHint = h('p', { class: 'muted small' })
    const included = setup.taxes.filter(({ mode }) => mode === 'inclusive')
    const without = price => price - half(price * included[0].rate_bps, 10000 + included[0].rate_bps)
    const strip = included.length === 1 && !locked
      ? h('button', {
        type: 'button', class: 'button',
        onclick: () => {
          for (const row of rows) {
            const price = setup.products.find(({ id }) => id === row.product)?.price_minor
            if (price && parse(row.unit.value) === price) row.unit.value = written(without(price))
          }
          update()
        }
      }, T.withoutTax(percent(included[0].rate_bps)))
      : null
    const taxNow = () => {
      const { mode, rate_bps: rate } = setup.taxes[Number(tax.value)]
      return { mode, rate_bps: rate, ...(mode === 'exempt' && exemptNote.value ? { note: exemptNote.value } : {}) }
    }

    // --- Lines
    const rows = []
    const list = h('ul', { class: 'quote-lines' })
    function addRow (line, focus = false) {
      const row = { product: line.product_id }
      const { sku, code } = setup.products.find(({ id }) => id === line.product_id) ?? {}
      row.description = box('', line.description, { maxlength: 200, 'aria-label': T.description })
      row.quantity = box('', line.quantity, { type: 'number', min: 1, max: 999, class: 'input small-number', 'aria-label': T.quantity })
      row.unit = box('', written(line.unit_minor), { inputmode: 'decimal', class: 'input money', 'aria-label': T.unit })
      row.amount = h('span', { class: 'num' })
      row.node = h('li', {},
        h('div', { class: 'quote-line-name' }, row.description, sku ? h('span', { class: 'muted small' }, code ?? sku) : null),
        row.quantity, h('span', { class: 'muted', 'aria-hidden': 'true' }, '×'), row.unit, row.amount,
        locked ? null : h('button', { type: 'button', class: 'button icon-button', title: T.remove, 'aria-label': T.remove, onclick: () => { rows.splice(rows.indexOf(row), 1); row.node.remove(); update() } }, icon('delete')))
      rows.push(row)
      list.append(row.node)
      if (focus) row.description.focus()
    }
    draft.lines.forEach(line => addRow(line))
    const options = `products-${crypto.randomUUID()}`
    const add = h('input', {
      class: 'input', list: options, placeholder: T.productHint, 'aria-label': T.addProduct, 'data-path': 'add', 'data-focus': 'quote-add', autocomplete: 'off',
      // The browser writes the whole label when one of the list is picked.
      oninput: event => {
        const product = setup.products.find(entry => label(entry) === event.target.value)
        if (!product) return
        event.target.value = ''
        addRow({ product_id: product.id, description: nameOf(product), quantity: 1, unit_minor: product.price_minor ?? 0 })
        update()
      },
      onkeydown: event => { if (event.key === 'Enter') event.preventDefault() }
    })

    // `null` where an amount is not one; its path is what is wrong.
    function read () {
      const percentage = discountType.value === 'percent'
      const value = parse(discountValue.value, percentage ? 2 : setup.minor_unit)
      return {
        submission_id: draft.submission_id,
        language: language.value,
        customer: { ...Object.fromEntries(CUSTOMER.map(key => [key, customer[key].value])), country_name: new Intl.DisplayNames([language.value], { type: 'region' }).of(customer.country.value) },
        lines: rows.map(row => ({ product_id: row.product ?? null, description: row.description.value, quantity: Number(row.quantity.value), unit_minor: parse(row.unit.value) })),
        shipping_minor: parse(shipping.value),
        discount: value === 0 ? null : { type: discountType.value, value },
        tax: taxNow(),
        delivery: delivery.value,
        note: note.value,
        validity_days: Number(validity.value),
        invoice_requested: invoice.checked
      }
    }
    const wrong = body => [
      ...body.lines.flatMap(({ unit_minor: unit, quantity }, index) => [unit === null ? `lines.${index}.unit_minor` : null, Number.isInteger(quantity) && quantity >= 0 && quantity <= 999 ? null : `lines.${index}.quantity`]),
      body.shipping_minor === null ? 'shipping_minor' : null,
      body.discount?.value === null ? 'discount' : null
    ].filter(Boolean)

    const sums = h('dl', { class: 'fields totals', 'aria-live': 'polite' })
    function update () {
      rows.forEach((row, index) => { for (const key of ['description', 'quantity', 'unit']) row[key].dataset.path = `lines.${index}.${key === 'unit' ? 'unit_minor' : key}` })
      if (!chosen && !locked) {
        const here = placeTax()
        if (here) {
          tax.value = String(Math.max(0, position(here)))
          exemptNote.value = here.note ?? ''
        }
      }
      const exempt = setup.taxes[Number(tax.value)].mode === 'exempt'
      noteField.hidden = !exempt || !setup.exempt_notes.length
      if (strip) strip.hidden = !exempt || !rows.some(row => { const price = setup.products.find(({ id }) => id === row.product)?.price_minor; return price && parse(row.unit.value) === price })
      taxHint.textContent = [!locked && !placeTax() ? T.elsewhere : null, !locked && exempt ? T.exemptHint : null].filter(Boolean).join(' ')
      const body = read()
      const bad = wrong(body)
      rows.forEach((row, index) => { row.amount.textContent = bad.some(path => path.startsWith(`lines.${index}.`)) ? '—' : money(body.lines[index].unit_minor * body.lines[index].quantity) })
      const sum = bad.length ? null : totals(body)
      const grams = body.lines.reduce((total, line) => total + (setup.products.find(({ id }) => id === line.product_id)?.weight_grams ?? 0) * line.quantity, 0)
      const line = (text, value) => [h('dt', {}, text), h('dd', { class: 'num' }, value)]
      sums.replaceChildren(...(sum
        ? [
            ...(sum.less || sum.shipping || body.tax.mode === 'exclusive' ? line(T.subtotal, money(sum.subtotal)) : []),
            ...(sum.less ? line(T.discount, money(-sum.less)) : []),
            ...(sum.shipping ? line(T.shipping, money(sum.shipping)) : []),
            ...(body.tax.mode === 'exclusive' ? line(T.taxAdded, money(sum.tax)) : []),
            ...line(T.total, h('strong', {}, money(sum.total))),
            ...(body.tax.mode === 'inclusive' ? line(T.taxIncluded, money(sum.tax)) : []),
            ...(grams ? line(T.weight, `${new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(grams / 1000)} kg`) : [])
          ]
        : line(T.total, '—')))
    }

    const form = h('form', {
      class: 'editor quote-editor',
      oninput: event => { if (event.target === tax || event.target === exemptNote) chosen = true; event.target.removeAttribute('aria-invalid'); update() },
      onsubmit: event => { event.preventDefault(); if (!locked) save() }
    },
    request ? [h('h3', {}, T.requested), h('dl', { class: 'fields' }, request.fields.filter(([, value]) => value).map(([name, value]) => [h('dt', {}, name), h('dd', { class: 'preline' }, value)]))] : null,
    h('h3', {}, T.customer),
    h('div', { class: 'editor-grid' },
      labelled(T.name, customer.name), labelled(T.email, customer.email), labelled(T.phone, customer.phone), labelled(T.country, customer.country), labelled(T.postal, customer.postal_code), labelled(T.locality, customer.locality),
      labelled(T.line1, customer.line1), labelled(T.line2, customer.line2), labelled(T.region, customer.region), labelled(T.business, customer.business_name), labelled(T.taxId, customer.tax_id), labelled(T.language, language)),
    locked ? null : h('p', { class: 'muted small' }, T.addressHint),
    h('h3', {}, T.lines),
    list,
    locked
      ? null
      : h('div', { class: 'quote-add' }, labelled(T.addProduct, add), h('datalist', { id: options }, setup.products.map(product => h('option', { value: label(product) }))),
        h('button', { type: 'button', class: 'button', onclick: () => { addRow({ product_id: null, description: '', quantity: 1, unit_minor: 0 }, true); update() } }, T.addLine)),
    h('div', { class: 'editor-grid' },
      labelled(T.shipping, shipping),
      h('div', { class: 'editor-field' }, h('span', {}, T.discount), h('div', { class: 'inline' }, h('label', {}, h('span', { class: 'sr-only' }, T.discount), discountValue), discountType)),
      labelled(T.tax, tax, true), noteField),
    taxHint, strip ? h('div', { class: 'actions' }, strip) : null,
    sums,
    h('div', { class: 'editor-grid' }, labelled(T.delivery, delivery), labelled(T.validity, validity), labelled(T.note, note, true)),
    setup.invoices ? h('label', { class: 'editor-check' }, invoice, T.invoice) : null)
    update()
    own.edit = { id: quote?.id ?? crypto.randomUUID(), quote, request, locked, form, read, wrong, before: '', copied: false }
    // What was proposed and nobody has written is not a change.
    own.edit.before = JSON.stringify(read())
  }

  // --- What can be done ---

  // Saves if something changed. `false`: something written is not right, and it is marked.
  async function store () {
    const { edit } = own
    if (edit.locked) return true
    const body = edit.read()
    const wrong = edit.wrong(body)
    if (wrong.length) {
      state.message = T.wrongAmount
      edit.pending = wrong
      return false
    }
    if (edit.quote && !dirty()) return true
    const { quote } = await api('quotes', { id: edit.id, ...(edit.quote ? { seen: edit.quote.updated_at } : {}), ...body })
    build({ quote, request: null })
    return true
  }

  // After painting, which is when the box can take the focus.
  async function act (work) {
    await busy(work)
    const pending = own.edit?.pending
    if (!pending) return
    own.edit.pending = null
    mark(pending, true)
  }

  const save = () => act(async () => {
    const was = own.edit.quote?.status
    if (!await store()) return
    state.notice = was === 'sent' && own.edit.quote.status === 'draft' ? T.edited : T.saved
    await load()
  })

  const complete = () => {
    const { missing } = own.edit.quote
    if (!missing.length) return true
    state.message = errorText('quote_incomplete')
    own.edit.pending = missing
    return false
  }

  const send = () => act(async () => {
    if (!await store()) return
    const { quote } = own.edit
    if (complete() && confirm([T.sendConfirm(quote.data.customer.email, money(quote.total_minor)), own.setup.test ? T.sendTest : null].filter(Boolean).join('\n\n'))) {
      build(await api(`quotes/${quote.id}/send`, { id: crypto.randomUUID(), seen: quote.updated_at }))
      state.notice = T.sent
      // The mail leaves after answering.
      setTimeout(() => { if (own.edit?.id === quote.id && !dirty() && !state.busy) open({ id: quote.id }, { quiet: true }) }, 3000)
    }
    await load()
  })

  const transfer = () => act(async () => {
    if (!await store()) return
    const { quote } = own.edit
    if (confirm(T.transferConfirm(money(quote.total_minor), own.setup.invoices))) {
      build(await api(`quotes/${quote.id}/transfer`, { seen: quote.updated_at }))
      state.notice = T.transferred
    }
    await load()
  })

  const cancel = () => confirm(T.cancelConfirm) && act(async () => {
    const { quote } = own.edit
    build(await api(`quotes/${quote.id}/cancel`, { seen: quote.updated_at }))
    await load()
  })

  const pdf = () => act(async () => {
    if (!await store()) return
    const { file, name } = await api(`quotes/${own.edit.quote.id}/pdf`, undefined, true)
    download(file, name)
    await load()
  })

  // Only the list of mails: what is being written stays.
  const again = mail => act(async () => {
    const { edit } = own
    edit.quote = { ...edit.quote, mails: (await api(`quotes/${edit.quote.id}/mail`, { event_key: mail.event_key })).quote.mails }
  })

  async function open (what, { quiet = false } = {}) {
    if (!quiet && !mayLeave()) return
    await busy(async () => {
      build(what.id ? await api(`quotes/${what.id}`) : what)
    })
    if (!quiet) document.querySelector('.detail-pane h2')?.focus({ preventScroll: true })
  }

  function close () {
    if (!mayLeave()) return
    own.edit = null
    clearMessages()
    render()
  }

  // From the mail of a request (`#quote=<submission>`), or from an order (`<quote>`).
  async function find (id) {
    const quote = own.quotes.find(entry => entry.id === id || entry.submission_id === id)
    const request = own.requests.find(entry => entry.id === id)
    if (quote) return open({ id: quote.id })
    if (request) return open({ request })
    if (/^[0-9a-f-]{36}$/.test(id)) {
      await open({ id })
      if (own.edit?.id === id) return
    }
    state.message = T.gone
    render()
  }

  // --- Painting ---

  const TONES = { sent: '', draft: 'chip-discarded', paid: 'chip-sent', cancelled: 'chip-discarded', expired: 'chip-held' }
  const chip = quote => h('span', { class: `chip ${TONES[quote.status]}`.trim() }, `${T.states[quote.status]}${quote.payment_method && quote.status === 'paid' ? ` · ${T.methods[quote.payment_method]}` : ''}`)
  const row = (key, current, go, ...cells) => h('tr', { tabindex: 0, 'data-focus': key, 'aria-current': current ? 'true' : null, onclick: go, onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); go() } } }, cells)

  function listPane () {
    return h('section', { class: 'table-pane', 'aria-label': T.quotes, 'aria-busy': String(state.busy) },
      h('div', { class: 'table-bar' }, h('strong', {}, T.requests), h('span', { class: 'spacer' }), button(T.blank, () => open({}), 'primary')),
      h('div', { class: 'table-scroll', 'data-scroll': 'quotes' },
        own.requests.length
          ? h('table', { class: 'data-table orders-table' }, h('tbody', {}, own.requests.map(request => row(`request-${request.id}`, own.edit?.request?.id === request.id, () => open({ request }),
            h('td', { class: 'col-date nowrap' }, shortDate(request.created_at)),
            h('td', { class: 'col-buyer' }, request.customer.name || request.customer.email || T.noName),
            h('td', { class: 'col-items' }, request.lines.map(line => `${line.quantity} × ${line.description}`).join(', ')),
            h('td', { class: 'col-state' }, request.review ? h('span', { class: 'chip chip-held' }, T.review) : null),
            h('td', { class: 'col-total' }, h('span', { class: 'chip' }, T.prepare))))))
          : h('p', { class: 'pad muted' }, T.none),
        h('h2', { class: 'pad quote-heading' }, T.quotes),
        own.quotes.length
          ? h('table', { class: 'data-table orders-table' },
            h('thead', {}, h('tr', {}, [T.number, T.customer, T.state, T.total].map((text, index) => h('th', { scope: 'col', class: index === 3 ? 'num' : null }, text)))),
            h('tbody', {}, own.quotes.map(quote => row(`quote-${quote.id}`, own.edit?.id === quote.id, () => open({ id: quote.id }),
              h('td', { class: 'col-date nowrap' }, quote.reference, h('span', { class: 'muted small' }, ` · ${shortDate(quote.sent_at ?? quote.created_at)}`)),
              h('td', { class: 'col-buyer' }, quote.customer || quote.email || h('span', { class: 'muted' }, T.noName)),
              h('td', { class: 'col-state' }, chip(quote)),
              h('td', { class: 'col-total num nowrap' }, money(quote.total_minor))))))
          : h('p', { class: 'pad muted' }, T.noQuotes),
        h('div', { class: 'table-foot' }, own.cursor ? button(T.more, () => busy(() => load({ more: true }))) : null)))
  }

  function mailRow (mail) {
    const error = mail.last_error ?? ''
    const doubt = error.startsWith('maybe_sent:')
    const held = mail.status === 'pending' && mail.next_attempt_at > Date.now() / 1000 + 86400 * 30
    const key = mail.status === 'delivered' ? (error.startsWith('skipped:') ? 'skipped' : 'sent') : held ? (doubt ? 'doubt' : 'held') : 'queued'
    return h('li', {},
      h('span', {}, dateText(mail.updated_at), error && error !== 'sending' ? h('span', { class: 'muted small' }, reason(error.replace(/^(skipped|maybe_sent):/, ''))) : null),
      h('span', { class: `chip ${{ sent: 'chip-sent', held: 'chip-failed', doubt: 'chip-held', skipped: 'chip-discarded', queued: '' }[key]}`.trim() }, T.mailStates[key]),
      held ? button(T.again, () => (!doubt || confirm(T.againConfirm)) && again(mail)) : null)
  }

  function detailPane () {
    if (!own.edit) return null
    const { quote, locked, form } = own.edit
    const { setup } = own
    const day = seconds => new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(seconds * 1000))
    const facts = quote ? [[T.sentOn, quote.sent_at && dateText(quote.sent_at)], [T.validUntil, quote.sent_at && !locked && quote.valid_until && day(quote.valid_until)], [T.paidOn, quote.paid_at && dateText(quote.paid_at)]].filter(([, value]) => value) : []
    return h('section', { class: 'detail-pane', 'aria-label': quote?.reference ?? T.newTitle, 'data-scroll': 'quote', 'aria-busy': String(state.busy) },
      h('div', { class: 'detail-head' },
        h('button', { type: 'button', class: 'button icon-button back', 'aria-label': T.back, onclick: close }, icon('arrow_back')),
        h('h2', { tabindex: -1 }, quote?.reference ?? T.newTitle),
        h('button', { type: 'button', class: 'button icon-button close', 'aria-label': T.close, onclick: close }, icon('close'))),
      quote ? h('p', { class: 'chips' }, chip(quote), quote.order_id ? button(T.openOrder, () => openOrder(quote.order_id)) : null) : null,
      facts.length ? h('dl', { class: 'fields' }, facts.map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)])) : null,
      quote?.link
        ? h('div', { class: 'actions' }, h('a', { class: 'button', href: quote.link, target: '_blank', rel: 'noopener noreferrer' }, T.link), button([icon('content_copy'), own.edit.copied ? T.copied : T.copy], async () => {
          await navigator.clipboard.writeText(quote.link).catch(() => {})
          own.edit.copied = true
          render()
        }))
        : null,
      !locked && !setup.card && !setup.transfer ? h('p', { class: 'alert alert-warning' }, T.noWays) : null,
      form,
      h('div', { class: 'actions quote-actions' },
        locked ? null : [button(quote?.status === 'draft' || !quote ? T.send : T.resend, send, 'primary'), button(T.save, save)],
        quote || !locked ? button(T.pdf, pdf) : null,
        quote && !locked ? [button(T.transfer, transfer), button(T.cancel, cancel, 'danger')] : null),
      quote?.mails.length ? [h('h3', {}, T.mails), h('ul', { class: 'history' }, quote.mails.map(mailRow))] : null)
  }

  const page = () => own.quotes
    ? h('div', { class: `layout orders-layout${own.edit ? ' has-detail wide-detail' : ''}` }, listPane(), detailPane())
    : h('div', { class: 'loader delayed' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }))

  // --- Contacts ---

  async function loadContacts ({ more = false } = {}) {
    const answer = await api(`contacts${more && own.contactsCursor ? `?cursor=${encodeURIComponent(own.contactsCursor)}` : ''}`)
    own.contacts = more ? [...own.contacts, ...answer.contacts] : answer.contacts
    own.contactsCursor = answer.cursor
    own.brevo = answer.brevo
  }

  const exportContacts = () => busy(async () => {
    while (own.contactsCursor) await loadContacts({ more: true })
    const rows = own.contacts.map(contact => [contact.email, contact.name, contact.locale, new Date(contact.consent_at * 1000).toLocaleString('sv-SE'), contact.consent_version, contact.unsubscribed_at ? T.left : T.active])
    download(new Blob([globalThis.soleaCsv([[T.email, T.name, T.language.split(' ')[0], T.since, T.consent, T.state], ...rows], lang)], { type: 'text/csv;charset=utf-8' }), `${T.contacts.toLowerCase()}-${new Date().toLocaleDateString('sv-SE')}.csv`)
  })

  const contactsPage = () => h('section', { class: 'stock-page', 'data-scroll': 'contacts' },
    h('div', { class: 'actions' }, h('p', { class: 'muted' }, [T.contactsIntro, own.brevo ? T.brevo : null].filter(Boolean).join(' ')), own.contacts?.length ? button([icon('download'), T.csv], exportContacts) : null),
    !own.contacts
      ? h('div', { class: 'loader delayed' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }))
      : !own.contacts.length
          ? h('p', { class: 'muted' }, T.noContacts)
          : h('ul', { class: 'history contacts' }, own.contacts.map(contact => h('li', {},
            h('span', {}, contact.name ? `${contact.name} · ${contact.email}` : contact.email, h('span', { class: 'muted small' }, `${T.since} ${shortDate(contact.consent_at)}`)),
            h('span', { class: `chip ${contact.unsubscribed_at ? 'chip-discarded' : 'chip-sent'}` }, contact.unsubscribed_at ? T.left : T.active),
            contact.order_id ? button(T.order, () => openOrder(contact.order_id), '', { 'aria-label': `${T.order}: ${contact.email}` }) : null,
            contact.unsubscribed_at
              ? null
              : button(T.unsubscribe, () => confirm(T.unsubscribeConfirm(contact.email)) && busy(async () => {
                await api('contacts/unsubscribe', { email: contact.email })
                await loadContacts()
                state.notice = T.unsubscribed
              }), '', { 'aria-label': `${T.unsubscribe}: ${contact.email}` })))),
    h('div', { class: 'table-foot' }, own.contactsCursor ? button(T.more, () => busy(() => loadContacts({ more: true }))) : null))

  return { load, page, find, mayLeave, loadContacts, contactsPage, names: { quotes: T.quotes, contacts: T.contacts }, parse, totals, own }
}

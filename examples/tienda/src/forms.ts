import { defineForm, defineSite } from 'sansolea'

// La petición de presupuesto: el carrito llega en el campo oculto y el servidor le pone nombres y precios.
const presupuesto = defineForm({
  id: 'presupuesto',
  lang: 'es',
  subject: 'Petición de presupuesto',
  to: ['inti@seacomoseo.com'],
  account: 'demo',
  // Sin copia al visitante: en una demo, la dirección puede ser de cualquiera.
  confirm: null,
  enrich: { type: 'commerce_quote', cart: 'Carrito', fields: { name: 'Nombre', email: 'Correo', phone: 'Teléfono', postal_code: 'Código postal' } },
  fields: [
    { name: 'Nombre', type: 'text', required: true, attrs: { autocomplete: 'name' } },
    { name: 'Correo', type: 'email', required: true, attrs: { autocomplete: 'email' } },
    { name: 'Teléfono', type: 'tel', prefix: '+34', attrs: { autocomplete: 'tel' } },
    { name: 'Código postal', type: 'text', label: 'Código postal de entrega', required: true, attrs: { autocomplete: 'postal-code' } },
    { name: 'Mensaje', type: 'area', label: 'Qué necesitas', attrs: { rows: '4' } },
    { name: 'Carrito', type: 'hidden' }
  ]
})

export default defineSite({
  site: 'sansolea-tienda.example-2d2.workers.dev',
  project: 'sansolea-tienda',
  repo: 'san-solea/core',
  // Al panel se entra con un código por correo: `solea access add <correo>`.
  access: true,
  forms: [presupuesto]
})

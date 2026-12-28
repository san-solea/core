import { defineForm, defineSite } from 'sansolea'

const quote = defineForm({
  id: 'quote',
  lang: 'en',
  subject: 'Quote request',
  to: ['inti@seacomoseo.com'],
  account: 'demo',
  // No copy for the visitor: in a demo the address may be anybody's.
  confirm: null,
  enrich: { type: 'commerce_quote', cart: 'Basket', fields: { name: 'Name', email: 'Email' } },
  fields: [
    { name: 'Name', type: 'text', required: true, attrs: { autocomplete: 'name' } },
    { name: 'Email', type: 'email', required: true, attrs: { autocomplete: 'email' } },
    { name: 'Message', type: 'area', label: 'How many, and when do you sow?', attrs: { rows: '4' } },
    { name: 'Basket', type: 'hidden' }
  ]
})

export default defineSite({
  site: 'sansolea-tienda-2.example-2d2.workers.dev',
  project: 'sansolea-tienda-2',
  repo: 'san-solea/core',
  access: true,
  forms: [quote]
})

import { defineShop } from 'sansolea/shop'

// Tarifas inventadas, con la forma de una tienda real: península y Baleares con IVA incluido, y
// Canarias, Ceuta y Melilla sin él y por peso.
const IVA = { mode: 'inclusive', ratePercent: 21 } as const

export default defineShop({
  currency: 'eur',
  version: '2026-12-27',
  legalVersion: 'demo-1',
  returnPath: '/pedido/',
  // El mínimo de Stripe: en una demo interesa ver caducar los pagos.
  sessionMinutes: 30,
  taxId: true,
  phone: true,
  fields: ['delivery_notes'],
  destinations: {
    ES: {
      tax: IVA,
      shipping: { amount: 6, tax: IVA },
      zones: [{
        name: 'canarias-ceuta-melilla',
        postalPrefixes: ['35', '38', '51', '52'],
        tax: { mode: 'exempt', removeIncludedPercent: 21 },
        shipping: { tiers: [{ upToKg: 2, amount: 13 }, { upToKg: 5, amount: 37 }, { upToKg: 10, amount: 46 }], tax: { mode: 'exempt' } }
      }]
    },
    PT: { tax: IVA, shipping: { amount: 13, tax: IVA } }
  }
})

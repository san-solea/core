import { defineShop } from 'sansolea/shop'

// Tarifas inventadas, con la forma de una tienda real: península y Baleares con IVA incluido, y
// Canarias, Ceuta y Melilla sin él y por peso.
const IVA = { mode: 'inclusive', ratePercent: 21 } as const

export default defineShop({
  currency: 'eur',
  version: '2026-12-28',
  legalVersion: 'demo-1',
  returnPath: '/pedido/',
  // El mínimo de Stripe: en una demo interesa ver caducar los pagos.
  sessionMinutes: 30,
  taxId: true,
  phone: true,
  fields: ['delivery_notes'],
  notices: {
    senderName: 'Cordel',
    texts: {
      paid: { outro: { es: 'Preparamos los pedidos en **dos días laborables**. Si necesitas algo, responde a este correo.', en: 'We prepare orders in **two working days**. If you need anything, reply to this email.' } }
    }
  },
  documents: true,
  // Quien vende, sus series y sus textos son inventados: en una tienda real los decide su gestoría.
  seller: { name: 'Cordel, tienda inventada', taxId: '00000000T', address: ['Calle Inventada 4', '30000 Ciudad (Provincia)'], email: 'hola@cordel.example' },
  invoices: {
    issuer: 'own',
    series: { simplified: 'T', simplifiedCredit: 'RT', full: 'F', fullCredit: 'RF' },
    itemLabel: '{name} ({sku})',
    exemptNote: 'Operación exenta: texto de ejemplo, lo escribe la gestoría.',
    footer: 'Factura de ejemplo, sin ningún valor. Los datos son inventados y no se ha vendido nada.',
    logo: 'public/icon.svg',
    qr: true,
    // El comprador la recibe si la pide en el carrito o da su NIF.
    buyer: 'requested',
    drive: 'Facturas de Cordel (demo)'
  },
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

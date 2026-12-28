import { defineShop } from 'sansolea/shop'

// Tarifas inventadas, con la forma de una tienda real: península y Baleares a un precio; Canarias, Ceuta y
// Melilla sin IVA y por peso; y el resto de la UE a lo que cueste cada paquete.
const IVA = { mode: 'inclusive', ratePercent: 21 } as const

const UNION = ['DE', 'AT', 'BE', 'BG', 'CY', 'HR', 'DK', 'SK', 'SI', 'EE', 'FI', 'FR', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'CZ', 'RO', 'SE']
const union = {
  tax: IVA,
  shipping: { carrier: { surcharge: 1, fallback: [{ upToKg: 2, amount: 32 }, { upToKg: 5, amount: 48 }] }, maxKg: 10, tax: IVA },
  business: { exemptNote: 'Operación exenta por entrega a una empresa de otro país de la UE: texto de ejemplo, lo escribe la gestoría.' }
}

export default defineShop({
  currency: 'eur',
  version: '2026-12-28-destinos',
  legalVersion: 'demo-1',
  returnPath: '/pedido/',
  // El mínimo de Stripe: en una demo interesa ver caducar los pagos.
  sessionMinutes: 30,
  country: 'ES',
  taxId: true,
  faceInvoices: true,
  euSalesLimit: 10000,
  // Precios reales de Packlink, sin cuenta: solo vale en una tienda de prueba.
  carrier: { provider: 'packlink', company: 'Correos', from: { country: 'ES', postalCode: '28001' }, boxCm: [40, 30, 15] },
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
      shipping: { amount: 7, tax: IVA },
      zones: [{
        name: 'canarias-ceuta-melilla',
        postalPrefixes: ['35', '38', '51', '52'],
        tax: { mode: 'exempt', removeIncludedPercent: 21, note: 'Operación exenta por envío fuera del territorio del IVA: texto de ejemplo, lo escribe la gestoría.' },
        shipping: { tiers: [{ upToKg: 2, amount: 14 }, { upToKg: 5, amount: 38 }, { upToKg: 10, amount: 47 }], tax: { mode: 'exempt' } },
        idDocument: true
      }]
    },
    ...Object.fromEntries(UNION.map(code => [code, union]))
  }
})

import { defineShop } from 'sansolea/shop'

// Tarifas inventadas, con la forma de una tienda real: península y Baleares a un precio; Canarias, Ceuta y
// Melilla sin IVA y por peso; y el resto de la UE a lo que cueste cada paquete.
const IVA = { mode: 'inclusive', ratePercent: 21 } as const

const EXENTA = 'Operación exenta por envío fuera del territorio del IVA: texto de ejemplo, lo escribe la gestoría.'

// Lo que se cobra si Packlink no responde, hasta 1, 2, 5 y 10 kg: el Correos más barato del 28/12/2026 con IVA, más el
// recargo de 1 €, redondeado hacia arriba.
const RESERVE: Record<string, number[]> = {
  AT: [12, 14, 27, 40], BE: [15, 22, 24, 34], BG: [24, 24, 27, 40], CZ: [17, 25, 28, 40],
  DE: [11, 14, 20, 28], DK: [9, 13, 35, 49], EE: [26, 26, 29, 42], FI: [31, 41, 44, 64],
  FR: [12, 16, 25, 31], GR: [31, 31, 33, 46], HR: [24, 24, 27, 38], HU: [27, 27, 29, 44],
  IE: [21, 27, 30, 44], IT: [14, 17, 29, 44], LT: [13, 20, 27, 40], LU: [11, 14, 27, 39],
  NL: [22, 23, 25, 34], PL: [15, 23, 27, 39], PT: [15, 23, 39, 53], RO: [13, 18, 29, 43],
  SE: [13, 19, 42, 57], SI: [15, 23, 28, 42]
}
// Correos no va: siempre a presupuesto.
const WITHOUT_SERVICE = ['CY', 'LV', 'MT', 'SK']

const union = (reserve?: number[]) => ({
  tax: IVA,
  shipping: { carrier: { surcharge: 1, ...(reserve ? { fallback: [1, 2, 5, 10].map((upToKg, index) => ({ upToKg, amount: reserve[index] })) } : {}) }, maxKg: 10, tax: IVA },
  business: { exemptNote: 'Operación exenta por entrega a una empresa de otro país de la UE: texto de ejemplo, lo escribe la gestoría.' }
})

export default defineShop({
  currency: 'eur',
  version: '2026-12-29-presupuestos',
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
  // Presupuestos: lo que no se cobra en la web. El IBAN es el de ejemplo de los bancos.
  quotes: {
    termsPath: '/condiciones/',
    validityDays: 15,
    transfer: { iban: 'ES91 2100 0418 4502 0005 1332' },
    exemptNotes: [EXENTA],
    logo: 'public/icon.svg'
  },
  // Compra a medias: un solo correo a quien lo pidió, media hora después de caducar el pago.
  recovery: { consentVersion: 'demo-1', delayMinutes: 30 },
  // Quien marca la casilla de las novedades. Sin lista de Brevo, solo se ven en el panel.
  contacts: { consentVersion: 'demo-1' },
  destinations: {
    ES: {
      tax: IVA,
      shipping: { amount: 7, tax: IVA },
      zones: [{
        name: 'canarias-ceuta-melilla',
        postalPrefixes: ['35', '38', '51', '52'],
        tax: { mode: 'exempt', removeIncludedPercent: 21, note: EXENTA },
        shipping: { tiers: [{ upToKg: 2, amount: 14 }, { upToKg: 5, amount: 38 }, { upToKg: 10, amount: 47 }], tax: { mode: 'exempt' } },
        idDocument: true
      }]
    },
    ...Object.fromEntries([...Object.keys(RESERVE), ...WITHOUT_SERVICE].map(code => [code, union(RESERVE[code])]))
  }
})

import { defineShop } from 'sansolea/shop'

// The other kind of shop: what there is on the shelf, one country at one price, no invoices of its own, in English.
const VAT = { mode: 'inclusive', ratePercent: 23 } as const

export default defineShop({
  currency: 'eur',
  version: '2026-12-29',
  legalVersion: 'demo-1',
  returnPath: '/basket/',
  sessionMinutes: 30,
  notices: { language: 'en', senderName: 'Drill & Dibble' },
  // Made up, like everything here. It signs the quotes; invoices are made elsewhere.
  seller: { name: 'Drill & Dibble, an invented shop', taxId: 'IE0000000X', address: ['4 Nowhere Lane', 'Ballynowhere', 'Ireland'], email: 'hello@drillanddibble.example' },
  invoices: { issuer: 'none' },
  quotes: { termsPath: '/terms/', language: 'en', timezone: 'Europe/Dublin', transfer: { iban: 'IE29 AIBK 9311 5212 3456 78' } },
  recovery: { consentVersion: 'demo-1', delayMinutes: 60 },
  destinations: {
    IE: { tax: VAT, shipping: { amount: 4.5, tax: VAT } }
  }
})

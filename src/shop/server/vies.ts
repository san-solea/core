import type { Catalog, ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'
import { validTaxId } from './fiscal-buyer.ts'
import { POSTAL_CODE_FORMATS } from './totals.ts'

// VAT numbers of companies of other member states, checked in VIES (European Commission).
const API = 'https://ec.europa.eu/taxation_customs/vies/rest-api'
const TIMEOUT_MS = 6000

export type VatCheck =
  // `requestIdentifier`: the reference that proves the question was made.
  | { status: 'valid', country: string, taxId: string, checkedAt: number, requestIdentifier: string | null, name: string | null, address: string | null }
  | { status: 'invalid' }
  | { status: 'unavailable', reason: string }

// In the test shop VIES's own test service is asked, where the number decides the answer: DE100 is valid, DE200 is
// not, DE300 does not answer. Nobody's real number is needed to try.
const TEST_NUMBER = /^[A-Z]{2}\d{3}$/

export function readTaxId (value: unknown, env: ShopEnv): string {
  // Greece is EL in tax numbers.
  const taxId = typeof value === 'string' && value.length <= 40 ? value.replace(/[\s.-]/g, '').toUpperCase().replace(/^GR/, 'EL') : ''
  if (!(env.COMMERCE_ENV === 'test' && TEST_NUMBER.test(taxId)) && !validTaxId(taxId)) throw new ShopError('invalid_tax_id')
  return taxId
}

// Country of the number if it is of another member state; the countries with a postal format are the ones of the EU.
export function foreignVatCountry (taxId: string, { country }: Pick<Catalog, 'country'>): string | null {
  const [, prefix] = taxId.match(/^([A-Z]{2})[A-Z0-9]+$/) ?? []
  const code = prefix === 'EL' ? 'GR' : prefix
  return code && code !== country && Object.hasOwn(POSTAL_CODE_FORMATS, code) ? prefix : null
}

const known = (value: unknown): string | null => typeof value === 'string' && value.trim() && !/^-+$/.test(value.trim()) ? value.trim().slice(0, 300) : null

// It never throws. «Not valid» and «no answer» are different things, and only «valid» takes the tax out.
export async function checkVat (env: ShopEnv, catalog: Catalog, taxId: string, now: number): Promise<VatCheck> {
  const unavailable = (reason: string): VatCheck => {
    console.error('shop_vies_failed', reason, taxId.slice(0, 2))
    return { status: 'unavailable', reason }
  }
  const country = taxId.slice(0, 2)
  let answer: any
  try {
    const response = await fetch(`${API}/${env.COMMERCE_ENV === 'test' ? 'check-vat-test-service' : 'check-vat-number'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        countryCode: country,
        vatNumber: taxId.slice(2),
        requesterMemberStateCode: catalog.country === 'GR' ? 'EL' : catalog.country,
        requesterNumber: catalog.seller!.taxId.replace(/[\s.-]/g, '').toUpperCase().replace(new RegExp(`^${catalog.country}`), '')
      })
    })
    answer = await response.json()
  } catch {
    return unavailable('VIES_UNREACHABLE')
  }
  if (answer?.valid === true) {
    // An answer about another number proves nothing.
    if (answer.countryCode !== country || String(answer.vatNumber).toUpperCase() !== taxId.slice(2)) return unavailable('VIES_MISMATCH')
    return { status: 'valid', country, taxId, checkedAt: now, requestIdentifier: known(answer.requestIdentifier), name: known(answer.name), address: known(answer.address) }
  }
  if (answer?.valid === false) return { status: 'invalid' }
  const code = String(answer?.errorWrappers?.[0]?.error ?? 'VIES_INVALID_ANSWER').slice(0, 60)
  return code === 'INVALID_INPUT' ? { status: 'invalid' } : unavailable(code)
}

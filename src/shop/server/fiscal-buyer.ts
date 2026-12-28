import { ShopError } from './http.ts'
import type { FiscalBuyer } from './invoice-data.ts'

const LINE = /^[^\p{Cc}]{1,120}$/u

// A Spanish NIF, NIE or CIF with its check character, or a foreign number with the prefix of its country. An
// issued invoice cannot be corrected here, so a slip of the finger stops before.
export function validTaxId (value: string): boolean {
  const id = value.replace(/^ES(?=[A-Z0-9]{9}$)/, '')
  const [, letter = '', digits = '', check = ''] = id.match(/^([XYZKLM]?)(\d{7,8})([A-Z])$/) ?? []
  if (check && letter.length + digits.length === 8) return 'TRWAGMYFPDXBNJZSQVHLCKE'[Number(`${letter === 'Y' ? 1 : letter === 'Z' ? 2 : ''}${digits}`) % 23] === check
  const [, number, control] = id.match(/^[A-HJNP-SUVW](\d{7})([0-9A-J])$/) ?? []
  if (number) {
    const sum = [...number].reduce((total, digit, index) => total + (index % 2 ? Number(digit) : [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][Number(digit)]), 0)
    const expected = (10 - sum % 10) % 10
    return control === String(expected) || control === 'JABCDEFGHI'[expected]
  }
  return !value.startsWith('ES') && /^[A-Z]{2}(?=.*\d)[A-Z0-9]{5,13}$/.test(value)
}

function line (value: unknown, code: string): string {
  const clean = typeof value === 'string' ? value.trim() : ''
  if (!LINE.test(clean)) throw new ShopError(code)
  return clean
}

const lines = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.length || value.length > 6) throw new ShopError('invalid_address')
  return value.map(entry => line(entry, 'invalid_address'))
}

// Who the invoice is for, from the cart. The tax ID comes already read (vies.ts).
export function readBilling (body: any): { name: string, address: string[] } {
  if (!body || typeof body !== 'object') throw new ShopError('invalid_name')
  return { name: line(body.name, 'invalid_name'), address: lines(body.address) }
}

// Name and address only when they are not the ones already printed on the simplified invoice.
export function readFiscalBuyer (body: any): FiscalBuyer {
  const taxId = typeof body.tax_id === 'string' ? body.tax_id.replace(/[\s.-]/g, '').toUpperCase() : ''
  if (!validTaxId(taxId)) throw new ShopError('invalid_tax_id')
  return {
    taxId,
    ...(body.name === undefined ? {} : { name: line(body.name, 'invalid_name') }),
    ...(body.address === undefined ? {} : { address: lines(body.address) })
  }
}

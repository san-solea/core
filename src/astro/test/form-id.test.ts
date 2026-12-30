import { expect, test } from 'vitest'
import { formPrefix } from '../form-id.ts'

test('the first copy of a form keeps the plain id; the next ones get their own', () => {
  const page = new Request('https://example.com/')
  expect([formPrefix(page, 'contacto'), formPrefix(page, 'reserva'), formPrefix(page, 'contacto')]).toEqual(['contacto', 'reserva', 'contacto:2'])
  expect(formPrefix(new Request('https://example.com/otra/'), 'contacto')).toBe('contacto')
})

import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { matchesCondition } from '../client/conditions.ts'
import { decodeEmail, encodeEmail, mailtoHref } from '../client/email.ts'
import { messagesFor } from '../client/messages.ts'
import { isDefinitive, isExpired } from '../client/pending.ts'

describe('client helpers', () => {
  test('protected email: round trip, international addresses, never in clear', () => {
    for (const address of ['hola@ejemplo.com', 'juan.pérez@ñandú.es']) {
      const encoded = encodeEmail(address)
      assert.equal(decodeEmail(encoded), address)
      assert.ok(!encoded.includes('@') && !encoded.includes(address.split('@')[1]))
    }
    assert.equal(mailtoHref('hola@ejemplo.com'), 'mailto:hola@ejemplo.com')
    assert.equal(mailtoHref('a?b#c%d@x.es'), 'mailto:a%3Fb%23c%25d@x.es')
  })

  test('conditions: OR of AND groups, braces optional, empty never matches', () => {
    const has = (...names: string[]) => (name: string) => names.includes(name)
    assert.equal(matchesCondition('{a} && {b}', has('a', 'b')), true)
    assert.equal(matchesCondition('{a} && {b}', has('a')), false)
    assert.equal(matchesCondition('a && b || c', has('c')), true)
    assert.equal(matchesCondition('', has('a')), false)
    assert.equal(matchesCondition(undefined, has('a')), false)
  })

  test('messages follow the form language with overrides and an English fallback', () => {
    assert.equal(messagesFor('es-ES').send, 'Enviar')
    assert.equal(messagesFor('fr').send, 'Send')
    assert.equal(messagesFor('es', { send: 'Mandar' }).send, 'Mandar')
  })

  test('pending copies: definitive rejections and old copies are dropped', () => {
    assert.deepEqual([400, 403, 404, 409, 413, 422].map(isDefinitive), [true, true, true, true, true, true])
    assert.deepEqual([200, 408, 429, 500, 503].map(isDefinitive), [false, false, false, false, false])
    const now = Date.UTC(2026, 11, 16)
    const item = (createdAt: unknown) => ({ submissionId: 'a', action: '/api/forms/submit', body: 'x=1', createdAt }) as never
    assert.equal(isExpired(item(now - 60000), now), false)
    assert.equal(isExpired(item(now - 8 * 24 * 3600000), now), true)
    assert.equal(isExpired(item(undefined), now), true)
  })
})

describe('tracking', () => {
  test('contact links and their labels', async () => {
    const { contactLink } = await import('../client/contact.ts')
    assert.deepEqual(contactLink('tel:+34600540974'), { type: 'phone', label: '34600540974' })
    assert.deepEqual(contactLink('https://wa.me/34600540974?text=hola'), { type: 'whatsapp', label: '34600540974' })
    assert.deepEqual(contactLink('mailto:a@b.es?subject=x'), { type: 'email_send', label: 'a@b.es' })
    assert.equal(contactLink('https://www.google.com/maps/search/?api=1&query=x')?.type, 'address')
    assert.equal(contactLink('https://maps.app.goo.gl/abc')?.type, 'address')
    assert.equal(contactLink('/contacto/'), null)
  })

  test('event names follow Google rules; none silences', async () => {
    const { eventName } = await import('../client/contact.ts')
    assert.equal(eventName(undefined), 'contact')
    assert.equal(eventName(''), 'contact')
    assert.equal(eventName('cita'), 'cita')
    assert.equal(eventName('none'), '')
    assert.equal(eventName('ga_x'), '')
    assert.equal(eventName('1bad'), '')
  })
})

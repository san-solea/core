import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { matchesCondition } from '../client/conditions.ts'
import { messagesFor } from '../client/messages.ts'
import { isDefinitive, isExpired } from '../client/pending.ts'

describe('client helpers', () => {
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

import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { matchesCondition } from '../client/conditions.ts'
import { messagesFor } from '../client/messages.ts'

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
})

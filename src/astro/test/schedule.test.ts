import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { instantOf, scheduleRules, stateOf, timesOf } from '../admin/schedule.ts'
import { messagesOf } from '../admin/rules.ts'

const iso = (value: unknown, zone?: string) => { const at = instantOf(value, zone); return at === null ? null : Number.isNaN(at) ? NaN : new Date(at).toISOString().replace(':00.000Z', 'Z') }

describe('dates of an entry', () => {
  test('without a zone, Spanish time, in winter and in summer', () => {
    assert.equal(iso('2027-01-05 10:00'), '2027-01-05T09:00Z')
    assert.equal(iso('2027-07-05T10:00:00'), '2027-07-05T08:00Z')
    // The day alone starts at midnight there, not in London.
    assert.equal(iso('2027-01-05'), '2027-01-04T23:00Z')
    assert.equal(iso('2027-07-05'), '2027-07-04T22:00Z')
    assert.equal(iso('2027-01-05 10:00', 'Atlantic/Canary'), '2027-01-05T10:00Z')
    assert.equal(iso('2027-01-05T10:00:00.000Z'), '2027-01-05T10:00Z')
    assert.equal(iso('2027-01-05T10:00:00-03:00'), '2027-01-05T13:00Z')
    assert.equal(iso('2027-01-05T10:00+0530'), '2027-01-05T04:30Z')
    assert.equal(iso('2027-01-05T10:00:00.001Z'), '2027-01-05T10:00:00.001Z')
    assert.equal(iso('0099-01-05T10:00:00Z'), '0099-01-05T10:00Z')
  })

  test('the night the clocks change', () => {
    // 28 March 2027: from 2:00 to 3:00. 2:30 does not exist.
    assert.equal(iso('2027-03-28 01:59'), '2027-03-28T00:59Z')
    assert.equal(iso('2027-03-28 02:30'), '2027-03-28T01:30Z')
    assert.equal(iso('2027-03-28 03:00'), '2027-03-28T01:00Z')
    assert.equal(iso('2027-03-28'), '2027-03-27T23:00Z')
    assert.equal(iso('2027-03-29'), '2027-03-28T22:00Z')
    // 31 October 2027: from 3:00 back to 2:00. 2:30 happens twice.
    assert.equal(iso('2027-10-31 01:30'), '2027-10-30T23:30Z')
    assert.equal(iso('2027-10-31 02:30'), '2027-10-31T00:30Z')
    assert.equal(iso('2027-10-31 03:00'), '2027-10-31T02:00Z')
    assert.equal(iso('2027-11-01'), '2027-10-31T23:00Z')
  })

  test('empty is not a date; what cannot be read is said', () => {
    for (const value of [undefined, null, '', '  ']) assert.equal(iso(value), null)
    for (const value of ['05/01/2027', '2027-02-31', '2027-00-05', '2027-13-01', '2027-01-05 25:00', '2027-01-05 12:00+01:60', 'mañana', true]) assert.ok(Number.isNaN(iso(value)), String(value))
  })

  test('waiting, live, retired', () => {
    const now = Date.parse('2027-01-05T09:00Z')
    const rule = { publish: 'fecha', retire: 'fin' }
    const is = (data: Record<string, unknown>) => stateOf(timesOf(data, rule), now)
    assert.equal(is({ fecha: '2027-01-05 10:00' }), 'live')
    assert.equal(is({ fecha: '2027-01-05 10:01' }), 'waiting')
    assert.equal(is({ fecha: '2026-01-01', fin: '2027-01-05 10:00' }), 'retired')
    assert.equal(is({ fin: '2027-01-06' }), 'live')
    assert.equal(is({}), 'live')
    // An event: its date does not publish it.
    assert.equal(stateOf(timesOf({ inicio: '2027-06-01' }, { retire: 'fin' }), now), 'live')
    assert.deepEqual(timesOf({ fecha: '2027-06-01', borrador: true }, { ...rule, draft: 'borrador' }), {})
  })
})

test('the CMS stops what would not work', () => {
  const [rule] = scheduleRules({ timeZone: 'Europe/Madrid', collections: { blog: { publish: 'fecha', retire: 'fin', page: '/{id}/', redirectField: 'destino' } } })
  const said = (data: Record<string, unknown>) => Object.keys(messagesOf(rule!, { data, collection: 'blog', locale: '_default', lang: 'es' })).join()
  assert.equal(said({ fecha: '2027-01-05', fin: '2027-01-06', destino: '/blog/' }), '')
  assert.equal(said({ fecha: '2027-01-05', fin: '2027-01-05' }), 'fin')
  assert.equal(said({ fecha: '5 de enero', fin: 'x' }), 'fecha,fin')
  for (const destino of ['blog', '//malo.test', 'http://a.test', '/a b', 'https://[', '/\\malo.test']) assert.equal(said({ destino }), 'destino', destino)
})

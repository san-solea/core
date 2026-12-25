import assert from 'node:assert/strict'
import { test } from 'vitest'
import { datePairs, isBefore, messagesOf, ownRules } from '../admin/rules.ts'
import type { CmsRule } from '../admin/rules.ts'
import { registerValidators } from '../admin/validators.ts'

const CONFIG = {
  collections: [
    { name: 'blog', fields: [{ name: 'title' }, { name: 'fecha', widget: 'datetime' }, { name: 'Actualizado', widget: 'datetime' }] },
    { name: 'web', files: [{ name: 'agenda', fields: [{ name: 'curso', widget: 'object', fields: [{ name: 'sesiones', widget: 'list', fields: [{ name: 'fechaInicio', widget: 'datetime' }, { name: 'fecha_fin', widget: 'datetime' }] }] }] }] },
    // Not a date, or not to be changed by a person: nothing to say.
    { name: 'otros', fields: [{ name: 'inicio' }, { name: 'fin' }, { name: 'date', widget: 'datetime' }, { name: 'updated', widget: 'hidden' }, { name: 'lastmod', widget: 'datetime', readonly: true }] }
  ]
}

// As much of Sveltia as the validators use.
function cms (rules: CmsRule[], lang: 'es' | 'en' = 'es') {
  const registered: any[] = []
  const count = registerValidators({ registerValidator: options => registered.push(options) }, rules, lang)
  return { count, registered }
}

test('compares days, hours and zones, and nothing it does not understand', () => {
  for (const [end, start] of [['2026-01-04', '2026-01-05'], ['2026-01-05 10:00:00', '2026-01-05 10:30:00'], ['2026-01-05T10:00Z', '2026-01-05T10:00-03:00'], ['2026-01-05T10:00+0200', '2026-01-05T09:00Z'], ['2026-01-03T10:00Z', '2026-01-05 10:00'], [new Date('2026-01-04'), '2026-01-05']]) assert.equal(isBefore(end, start), true, `${end} < ${start}`)
  for (const [end, start] of [['2026-01-05', '2026-01-05 18:00'], ['2026-01-05', '2026-01-05'], ['2026-01-05T10:00Z', '2026-01-05 12:00'], ['01/01/2026', '2026-01-05'], ['09:00', '18:00'], ['', '2026-01-05'], [undefined, '2026-01-05'], ['2026-01-05', null], [3, 5]]) assert.equal(isBefore(end, start), false, `${end} >= ${start}`)
})

test('finds in the configuration the dates that have an order', () => {
  assert.deepEqual(datePairs(CONFIG), [
    { collection: 'blog', within: [], start: 'fecha', end: 'Actualizado', of: 'published' },
    { collection: 'web', file: 'agenda', within: ['curso', 'sesiones'], start: 'fechaInicio', end: 'fecha_fin', of: 'start' }
  ])
  const inside = [{ name: 'inicio', widget: 'datetime' }, { name: 'fin', widget: 'datetime' }]
  assert.equal(datePairs({ collections: [{ name: 'x', fields: [{ name: 'l', widget: 'list', types: [{ name: 'a', fields: inside }, { name: 'b', fields: inside }] }, { name: 'o', widget: 'object', readonly: true, fields: inside }] }] }).length, 1)
  for (const odd of [null, undefined, {}, { collections: null }, { collections: [null, { name: 'x' }] }] as any[]) assert.deepEqual(datePairs(odd), [])
})

test('the message is in the exact field, also inside a list, and in the language of who edits', () => {
  const { count, registered: [blog, agenda] } = cms(ownRules(datePairs(CONFIG)))
  assert.equal(count, 2)
  assert.deepEqual([blog.collection, blog.file, agenda.collection, agenda.file], ['blog', undefined, 'web', 'agenda'])
  assert.deepEqual(blog.validate({ data: { fecha: '2026-01-05 10:00:00', Actualizado: '2026-01-05 09:00:00' } }), { Actualizado: 'Es anterior a la fecha de publicación (05/01/2026 10:00). Cambia una de las dos.' })
  assert.equal(blog.validate({ data: { fecha: '2026-01-05', Actualizado: '' } }), undefined)
  const sesiones = [{ fechaInicio: '2026-01-05', fecha_fin: '2026-01-06' }, { fechaInicio: '2026-01-05', fecha_fin: '2026-01-04' }, null]
  assert.deepEqual(agenda.validate({ data: { curso: { sesiones } } }), { 'curso.sesiones.1.fecha_fin': 'Es anterior a la fecha de inicio (05/01/2026). Cambia una de las dos.' })
  assert.equal(agenda.validate({ data: {} }), undefined)
  const english = cms(ownRules(datePairs(CONFIG)), 'en').registered[0]
  assert.deepEqual(english.validate({ data: { fecha: '2026-01-05', Actualizado: '2026-01-04' } }), { Actualizado: 'It is before the publication date (2026-01-05). Change one of the two.' })
})

test('only what a rule says clearly stops saving', () => {
  const says = (check: any) => cms([{ check }]).registered[0].validate({ data: { a: 1 }, collection: 'blog' })
  assert.deepEqual(says(() => ({ a: 'No.', b: '', c: 3 })), { a: 'No.' })
  assert.deepEqual(says(() => 'Falta algo.'), { '': 'Falta algo.' })
  for (const result of [['No.'], undefined, null, true, false, '', {}, 3, Promise.reject(new Error('red'))]) assert.equal(says(() => result), undefined)
  assert.equal(says(() => { throw new Error('x') }), undefined)
  assert.equal(says(({ data }: any) => data.x.y), undefined)
  assert.equal(cms([{ check: () => 'x' }]).registered[0].validate(undefined), undefined)
})

test('a notice is not registered, and the CMS opens without the function or with another one', () => {
  assert.deepEqual(cms([{ warn: true, check: () => 'x' }, { file: 'agenda', check: () => 'x' }, {} as CmsRule, null as unknown as CmsRule]), { count: 0, registered: [] })
  const rules: CmsRule[] = [{ collection: 'blog', check: () => 'x' }]
  assert.equal(registerValidators(undefined, rules, 'es'), 0)
  assert.equal(registerValidators({}, rules, 'es'), 0)
  assert.equal(registerValidators({ registerValidator: () => { throw new Error('changed') } }, rules, 'es'), 0)
  assert.equal(registerValidators({ registerValidator: () => {} }, undefined as unknown as CmsRule[], 'es'), 0)
  assert.deepEqual(messagesOf(rules[0]!, { data: {}, collection: 'blog', locale: '_default', lang: 'es' }), { '': 'x' })
})

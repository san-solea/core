import { describe, expect, test } from 'vitest'
import { spamReasons } from '../antispam.ts'
import { parseSubmission } from '../intake.ts'
import type { Manifest } from '../../types.ts'

const manifest: Manifest = {
  version: 1,
  site: 'example.test',
  forms: { '/alta/#alta': 'alta' },
  specs: {
    alta: {
      id: 'alta',
      lang: 'es',
      subject: 'Alta',
      to: ['owner@example.test'],
      account: '',
      confirm: null,
      fields: [
        ...['Web', 'Instagram', 'Facebook', 'Vídeo'].map(name => ({ name, type: 'text' as const })),
        { name: 'Nombre', type: 'text', required: true },
        { name: 'Resumen', type: 'area' }
      ]
    }
  }
}
const reasons = async (fields: Array<[string, string]>) => {
  const data = new FormData()
  for (const [name, value] of [['_form', 'alta'], ['_page', '/alta/'], ['_submission_id', '0123456789abcdef'], ['_gotcha', ''], ...fields] as Array<[string, string]>) data.append(name, value)
  if (!data.has('Nombre')) data.append('Nombre', 'Ana')
  return (await parseSubmission(data, manifest)).reasons
}
const a = 'https://a.test'
const b = 'https://b.test'
const c = 'https://c.test'
const d = 'https://d.test'

describe('too_many_urls', () => {
  test('one link in each optional one-line field is an answer, not spam', async () => {
    const links: Array<[string, string]> = [['Web', a], ['Instagram', b], ['Facebook', c], ['Vídeo', d]]
    expect(await reasons([...links, ['Resumen', 'Hola']])).toEqual([])
    expect(await reasons([...links, ['Resumen', `${a} ${b}`]])).toEqual([])
  })

  test('links in messages, required fields, among text or repeated still count', async () => {
    expect(await reasons([['Resumen', `${a} ${b} ${c}`]])).toEqual(['too_many_urls'])
    expect(await reasons([['Web', `${a} ${b} ${c} ${d}`]])).toEqual(['too_many_urls'])
    expect(await reasons([['Web', a], ['Web', b], ['Web', c], ['Web', d]])).toEqual(['too_many_urls'])
    expect(await reasons([['Nombre', a], ['Resumen', `${b} ${c}`]])).toEqual(['too_many_urls'])
    expect(await reasons([['Web', `Compra en ${a}`], ['Resumen', `${b} ${c}`]])).toEqual(['too_many_urls'])
    expect(spamReasons({ values: [`${a} ${b} ${c}`] })).toEqual(['too_many_urls'])
  })
})

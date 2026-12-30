import assert from 'node:assert/strict'
import { test } from 'vitest'
import { helpData, helpOf, helpText } from '../admin/help.ts'
import type { HelpInput } from '../admin/help.ts'

const input: HelpInput = { panel: { editing: true, manual: true, workflow: false, github: '' }, site: 'ejemplo.com', access: true, forms: true, shop: false }
const titles = (value: HelpInput) => helpText(value, 'es').blocks.map(block => block.title)
const textOf = (value: HelpInput) => JSON.stringify(helpText(value, 'es'))

test('the help only speaks of what the site has', () => {
  assert.deepEqual(titles(input), ['Entrar', 'Cambiar la web', 'Archivos e imágenes', 'Formularios', 'Correo'])
  assert.deepEqual(titles({ ...input, panel: { ...input.panel, editing: false }, shop: true }), ['Entrar', 'Pedidos', 'Formularios', 'Correo'])
  assert.deepEqual(titles({ ...input, forms: false }), ['Entrar', 'Cambiar la web', 'Archivos e imágenes', 'Correo'])
  assert.doesNotMatch(textOf({ ...input, panel: { editing: false, manual: true, workflow: false, github: '' } }), /Guardar|GitHub/)
})

test('it says how to enter and whether saving publishes', () => {
  const ways = helpText(input, 'es').blocks[0]!.lines
  assert.deepEqual(ways.map(line => line.if), ['google', 'code', undefined, undefined])
  assert.doesNotMatch(textOf({ ...input, access: false }), /Google|código/)
  assert.match(textOf({ ...input, access: false }), /cuenta de GitHub/)
  assert.match(textOf(input), /«Guardar» no publica/)
  assert.doesNotMatch(textOf({ ...input, panel: { ...input.panel, manual: false } }), /no publica|Guardar y publicar/)
})

test('nobody is sent where they cannot enter, and a draft is not said to be published', () => {
  const closed = { ...input, access: false, panel: { ...input.panel, editing: false } }
  assert.match(textOf(closed), /Todavía no se puede entrar/)
  assert.doesNotMatch(textOf(closed), /GitHub/)
  const draft = textOf({ ...input, panel: { ...input.panel, manual: false, workflow: true } })
  assert.match(draft, /borrador/)
  assert.doesNotMatch(draft, /se publica solo/)
})

test('the public part has neither the links nor the contact in clear', () => {
  const panel = { editing: true, manual: true, workflow: false, github: '', icon: '', login: '', plate: '', configured: false, title: '' }
  const data = helpOf({ site: 'ejemplo.com', forms: [], panel: { contact: 'ana@ejemplo.com', video: 'https://video.example/1', links: [{ label: 'Hoja', url: 'https://hoja.example' }] } as never }, panel, false)
  assert.doesNotMatch(data, /ana@|hoja\.example|Hoja/)
  assert.equal(decodeURIComponent(atob(JSON.parse(data).contact)), 'ana@ejemplo.com')
  assert.equal(JSON.parse(helpData(input)).contact, undefined)
})

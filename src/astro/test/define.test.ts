import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { buildManifest, defineForm, defineSite } from '../define.ts'
import type { SiteDefinition } from '../define.ts'
import { findSpec } from '../../server/forms/manifest.ts'

const contacto = defineForm({
  id: 'contacto',
  lang: 'es',
  subject: 'Contacto web',
  to: ['info@example.com'],
  fields: [
    { name: 'nombre', type: 'text', label: 'Nombre', required: true },
    { name: 'adjunto', type: 'file', max: 2, accept: 'image/*' }
  ]
})

describe('buildManifest', () => {
  test('definitions become a valid manifest selected by id', () => {
    const manifest = buildManifest(defineSite({ site: 'example.com', forms: [contacto] }))
    const spec = findSpec(manifest, '/cualquier/pagina/', 'contacto')
    assert.deepEqual(spec?.to, ['info@example.com'])
    assert.equal(spec?.account, '')
    assert.equal(spec?.confirm, null)
    assert.deepEqual(spec?.fields, [{ name: 'nombre', type: 'text', required: true }, { name: 'adjunto', type: 'file', max: 2, accept: 'image/*' }])
    assert.equal(findSpec(manifest, '/', 'otro'), null)
  })

  test('component-only field props do not reach the manifest', () => {
    const manifest = buildManifest({ site: 'example.com', forms: [contacto] })
    assert.ok(!JSON.stringify(manifest).includes('Nombre'))
  })

  test('requireOneOf: text of the language with the labels, or its own', () => {
    const either = defineForm({ ...contacto, fields: [{ name: 'tel', type: 'tel', label: 'Teléfono' }, { name: 'email', type: 'email' }], requireOneOf: ['tel', 'email'] })
    const rule = (form: Parameters<typeof defineForm>[0]) => findSpec(buildManifest({ site: 'example.com', forms: [form] }), '/', 'contacto')?.requireOneOf
    assert.deepEqual(rule(either), { fields: ['tel', 'email'], text: 'Rellena al menos uno de estos campos: Teléfono, email' })
    assert.equal(rule({ ...either, lang: 'en' })?.text, 'Fill in at least one of these fields: Teléfono, email')
    assert.equal(rule({ ...either, requireOneOfText: 'Con uno me basta' })?.text, 'Con uno me basta')
    assert.equal(rule(contacto), undefined)
    assert.throws(() => rule({ ...either, requireOneOf: ['tel', 'correo'] }), /forms_one_of_invalid_field:contacto#correo/)
    assert.throws(() => rule({ ...contacto, requireOneOfText: 'x' }), /forms_one_of_missing_fields:contacto/)
  })

  test('a condition that names nothing breaks the build and says how it is written', () => {
    const build = (showIf: string) => buildManifest({ site: 'example.com', forms: [defineForm({ ...contacto, fields: [{ name: 'tipo', type: 'select', options: ['Duda', { value: 'encargo', label: 'Un encargo' }] }, { name: 'dia', type: 'date', showIf }] })] })
    assert.ok(build('{tipo} = encargo'))
    assert.ok(build('{tipo}'))
    assert.throws(() => build('{tpo} = encargo'), /campo «dia»: `showIf` mira el campo «tpo», que no existe/)
    assert.throws(() => build('tipo = encargo'), /Se escribe `\{campo\}` o `\{campo\} = valor`/)
    assert.throws(() => build('{tipo} = Un encargo'), /sus opciones son: Duda, encargo/)
  })

  test('of the help, only the links reach the Worker, and what is wrong breaks the build', () => {
    const build = (panel: SiteDefinition['panel']) => buildManifest({ site: 'example.com', forms: [contacto], panel })
    const links = [{ label: 'Hoja', url: 'https://hoja.example' }]
    assert.deepEqual(build({ contact: 'ana@example.com', video: 'https://video.example', links }).links, links)
    assert.ok(!JSON.stringify(build({ contact: 'ana@example.com' })).includes('ana@'))
    for (const contact of ['https://wa.me/34600000000', 'tel:+34 600 000 000']) build({ contact })
    for (const contact of ['Ana', 'javascript:alert(1)', 'http://example.com']) assert.throws(() => build({ contact }), /panel\.contact/)
    assert.throws(() => build({ video: 'video.mp4' }), /panel\.video/)
    assert.throws(() => build({ links: [{ label: 'x', url: 'javascript:alert(1)' }] }), /forms_manifest_invalid_links/)
  })

  test('duplicate ids and invalid forms break the build', () => {
    assert.throws(() => buildManifest({ site: 'example.com', forms: [contacto, contacto] }), /forms_duplicate_id:contacto/)
    assert.throws(() => buildManifest({ site: 'example.com', forms: [{ ...contacto, to: ['no-es-correo'] }] }), /forms_manifest_invalid_spec:\*#contacto/)
    const geo = { ...contacto, fields: [{ name: 'lugar', type: 'geo' }] } as never
    assert.throws(() => buildManifest({ site: 'example.com', forms: [geo] }), /forms_field_unsupported:contacto#lugar/)
  })
})

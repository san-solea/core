import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { buildManifest, defineForm, defineSite } from '../define.ts'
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

  test('duplicate ids and invalid forms break the build', () => {
    assert.throws(() => buildManifest({ site: 'example.com', forms: [contacto, contacto] }), /forms_duplicate_id:contacto/)
    assert.throws(() => buildManifest({ site: 'example.com', forms: [{ ...contacto, to: ['no-es-correo'] }] }), /forms_manifest_invalid_spec:\*#contacto/)
    const geo = { ...contacto, fields: [{ name: 'lugar', type: 'geo' }] } as never
    assert.throws(() => buildManifest({ site: 'example.com', forms: [geo] }), /forms_field_unsupported:contacto#lugar/)
  })
})

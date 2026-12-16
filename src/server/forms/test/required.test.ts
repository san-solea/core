import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { missesRequired, parseSubmission } from '../intake.ts'
import { validateManifest } from '../manifest.ts'
import { manifest as base } from './helpers.ts'
import type { FieldSpec, Manifest, StoredFile } from '../../types.ts'

const specs: FieldSpec[] = [
  { name: 'nombre', type: 'text', required: true },
  { name: 'acepto', type: 'checkbox', required: true },
  { name: 'motivo', type: 'select' },
  { name: 'detalle', type: 'text', required: true, showIf: '{motivo}' },
  { name: 'telefono', type: 'tel', reqIf: '{llamar}' },
  { name: 'llamar', type: 'checkbox' },
  { name: 'cv', type: 'file', showIf: '{motivo}', reqIf: '{motivo}' }
]
const file = { field: 'cv' } as StoredFile
const ok: Array<[string, string]> = [['nombre', 'Ana'], ['acepto', '✅'], ['llamar', '❌']]

describe('required fields on the server', () => {
  test('required and checked boxes', () => {
    assert.equal(missesRequired(specs, ok, []), false)
    assert.equal(missesRequired(specs, [['acepto', '✅']], []), true)
    assert.equal(missesRequired(specs, [['nombre', 'Ana'], ['acepto', '❌']], []), true)
  })

  test('a required field hidden by showIf does not count, even if it travels empty', () => {
    assert.equal(missesRequired(specs, [...ok, ['detalle', '']], []), false)
    assert.equal(missesRequired(specs, [...ok, ['motivo', 'Empleo'], ['detalle', 'x']], []), true)
    assert.equal(missesRequired(specs, [...ok, ['motivo', 'Empleo'], ['detalle', 'x']], [file]), false)
  })

  test('reqIf follows other fields', () => {
    assert.equal(missesRequired(specs, [...ok.slice(0, 2), ['llamar', '✅']], []), true)
    assert.equal(missesRequired(specs, [...ok.slice(0, 2), ['llamar', '✅'], ['telefono', '600']], []), false)
  })

  test('the manifest rejects malformed rules', () => {
    const withField = (field: object): Manifest => ({ ...base, specs: { ...base.specs, contact: { ...base.specs.contact, fields: [field as FieldSpec] } } })
    assert.throws(() => validateManifest(withField({ name: 'a', type: 'text', required: 'yes' })), /forms_manifest_invalid_spec/)
    assert.throws(() => validateManifest(withField({ name: 'a', type: 'text', showIf: 7 })), /forms_manifest_invalid_spec/)
    assert.ok(validateManifest(withField({ name: 'a', type: 'text', required: true, reqIf: '{b}' })))
  })

  test('a submission without a required field is kept for review', async () => {
    const [key, ref] = Object.entries(base.forms)[0]
    const [page, id] = key.split('#')
    const manifest: Manifest = { ...base, specs: { ...base.specs, [ref]: { ...base.specs[ref], fields: [{ name: 'nombre', type: 'text', required: true }] } } }
    const form = (nombre: string) => {
      const data = new FormData()
      for (const [name, value] of [['_submission_id', 'a1b2c3d4-0000-4000-8000-000000000001'], ['_page', page], ['_form', id], ['_gotcha', ''], ['nombre', nombre]]) data.append(name, value)
      return data
    }
    assert.ok((await parseSubmission(form(''), manifest)).reasons.includes('required_missing'))
    assert.ok(!(await parseSubmission(form('Ana'), manifest)).reasons.includes('required_missing'))
  })
})

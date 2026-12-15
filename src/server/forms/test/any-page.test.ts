import assert from 'node:assert/strict'
import { afterAll as after, beforeAll as before, beforeEach, describe, test } from 'vitest'
import { createFormsWorker } from '../worker.ts'
import { findSpec, validateManifest } from '../manifest.ts'
import { ADMIN_TOKEN, createBindings, createFakeGoogle, credentials, manifest as base, submitRequest, withLength } from './helpers.ts'
import type { Env, Manifest } from '../../types.ts'

// Astro projects key forms by id alone (`*#id`): the page is only data.
const manifest: Manifest = {
  ...base,
  forms: { ...base.forms, '*#contacto': 'contact', '/es/#form-footer': 'footer', '*#form-footer': 'cv' }
}
manifest.specs = { ...base.specs, contact: { ...base.specs.contact, id: 'contacto' } }

let bindings: Awaited<ReturnType<typeof createBindings>>
let env: Env

before(async () => { bindings = await createBindings() })
after(async () => { await bindings.dispose() })
beforeEach(async () => {
  for (const table of ['forms_drive_files', 'forms_drive_folders', 'forms_uploads', 'forms_jobs', 'forms_submissions', 'forms_rate']) await bindings.db.prepare(`DELETE FROM ${table}`).run()
  env = {
    FORMS_DB: bindings.db,
    FORMS_FILES: bindings.kv,
    FORMS_PROVIDER: 'gmail',
    FORMS_GMAIL_CREDENTIALS: JSON.stringify(credentials),
    FORMS_GMAIL_DEFAULT: 'main',
    FORMS_ADMIN_TOKEN: ADMIN_TOKEN
  }
})

describe('forms keyed by id for any page', () => {
  test('findSpec: the exact page wins, `*` covers the rest, unknown ids stay unknown', () => {
    assert.equal(findSpec(manifest, '/en/anything/', 'contacto')?.id, 'contacto')
    assert.equal(findSpec(manifest, '/es/', 'form-footer')?.id, 'form-footer')
    assert.equal(findSpec(manifest, '/en/', 'form-footer')?.id, 'form-cv')
    assert.equal(findSpec(manifest, '/en/anything/', 'nope'), null)
    assert.equal(findSpec(manifest, '/es/', 'constructor'), null)
    assert.equal(findSpec(manifest, '*', 'contacto')?.id, 'contacto')
  })

  test('the manifest validates and an empty page is accepted', () => {
    validateManifest(manifest)
    assert.equal(findSpec(manifest, '', 'contacto')?.id, 'contacto')
    assert.throws(() => validateManifest({ ...manifest, forms: { '*#x': 'missing' } }), /forms_manifest_invalid_spec:\*#x/)
  })

  test('a submission from any page is stored with that page and the id-only recipients', async () => {
    const google = createFakeGoogle()
    const worker = createFormsWorker(manifest, { fetch: google.fetch })
    const fields: [string, string][] = [['Nombre', 'Ana'], ['Email', 'ana@example.org'], ['Mensaje', 'Hola']]
    const { id, request } = submitRequest(fields, { page: '/en/contact/', form: 'contacto' })
    const response = await worker.fetch(await withLength(request), env, null)
    assert.equal(response.status, 200)
    const row = await bindings.db.prepare('SELECT page, form_key FROM forms_submissions WHERE id = ?').bind(id).first<{ page: string, form_key: string }>()
    assert.equal(row!.page, '/en/contact/')
    assert.equal(row!.form_key, '/en/contact/#contacto')
    assert.ok(google.state.sent.some(mail => /^To: owner@/m.test(mail.mime)))
    const unknown = submitRequest(fields, { page: '/en/contact/', form: 'otro' })
    assert.equal((await worker.fetch(await withLength(unknown.request), env, null)).status, 404)
  })
})

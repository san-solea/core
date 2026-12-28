import assert from 'node:assert/strict'
import { beforeAll as before, beforeEach, test } from 'vitest'
import { createFormsWorker } from '../worker.ts'
import { createBindings, manifest, submitRequest, withLength } from './helpers.ts'
import type { TestField } from './helpers.ts'
import type { Env } from '../../types.ts'

// The browser sends the form by itself: no script, no `_submission_id`.
let bindings: Awaited<ReturnType<typeof createBindings>>
before(async () => { bindings = await createBindings() })
beforeEach(async () => { for (const table of ['forms_jobs', 'forms_submissions', 'forms_rate']) await bindings.db.prepare(`DELETE FROM ${table}`).run() })

const required = structuredClone(manifest)
required.specs.contact!.fields[0]!.required = true
const send = async (fields: TestField[], options = {}, headers: Record<string, string> = { 'sec-fetch-mode': 'navigate' }) => {
  const { request } = submitRequest(fields, { id: '', urlencoded: true, headers, ...options })
  const env: Env = { FORMS_DB: bindings.db, FORMS_FILES: bindings.kv }
  return createFormsWorker(required).fetch(await withLength(request), env)
}
const stored = async () => (await bindings.db.prepare('SELECT status, reasons, fields FROM forms_submissions').all<{ status: string, reasons: string, fields: string }>()).results

test('without the script the message is stored and the answer is a page', async () => {
  const fields: TestField[] = [['Nombre', 'Ana'], ['Email', 'ana@example.test'], ['Mensaje', 'Hola']]
  const response = await send(fields)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type')!, /text\/html/)
  const html = await response.text()
  assert.match(html, /<html lang="es">.*Enviado correctamente.*href="\/es\/contacto\/"/)
  assert.equal((await stored())[0]!.status, 'accepted')
  // A double click or a reload is the same message.
  assert.equal((await send(fields)).status, 200)
  assert.equal((await stored()).length, 1)
  await send([['Nombre', 'Ana'], ['Email', 'ana@example.test'], ['Mensaje', 'Otra cosa']])
  assert.equal((await stored()).length, 2)
})

test('what the browser could not check waits for a person instead of getting lost', async () => {
  await send([['Email', 'ana@example.test'], ['Mensaje', 'Hola']])
  assert.deepEqual((await stored()).map(row => [row.status, row.reasons]), [['review', '["required_missing"]']])
})

test('of a file only its name arrives: the owner gets it and the visitor is told', async () => {
  const response = await send([['Nombre', 'Ana'], ['CV', 'cv.pdf']], { page: '/es/empleo/', form: 'form-cv' })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /Enviado correctamente.*solo ha llegado su nombre/)
  const [row] = await stored()
  assert.deepEqual([row!.status, row!.reasons, row!.fields], ['accepted', '["file_unsent"]', '[["Nombre","Ana"],["CV","cv.pdf"]]'])
  // A file named like the reference of an upload is still a name.
  assert.equal((await send([['Nombre', 'Eva'], ['CV', '0']], { page: '/es/empleo/', form: 'form-cv' })).status, 200)
})

test('errors are pages too, and the way back never leaves the site', async () => {
  const unknown = await send([['Nombre', 'Ana']], { form: 'nope', page: '//evil.test/' })
  assert.equal(unknown.status, 404)
  assert.match(await unknown.text(), /No se pudo enviar.*href="\/"/)
  assert.match(await (await send([['Nombre', 'Ana']], { form: 'nope', page: '/\t/evil.test/' })).text(), /href="\/"/)
  assert.equal((await send([['Nombre', 'Ana']], { origin: 'https://evil.test' })).status, 403)
  assert.equal((await stored()).length, 0)
})

test('a French form answers in French, and the page brings its own security headers', async () => {
  const french = structuredClone(required)
  for (const spec of Object.values(french.specs)) spec.lang = 'fr'
  const answer = async (fields: TestField[], options = {}) => {
    const { request } = submitRequest(fields, { id: '', urlencoded: true, headers: { 'sec-fetch-mode': 'navigate' }, ...options })
    return createFormsWorker(french).fetch(await withLength(request), { FORMS_DB: bindings.db, FORMS_FILES: bindings.kv })
  }
  const sent = await answer([['Nombre', 'Ana'], ['Email', 'ana@example.test'], ['Mensaje', 'Bonjour']])
  assert.equal(sent.status, 200)
  assert.match(await sent.text(), /<html lang="fr">.*Message envoyé.*Retour au site/)
  assert.match(sent.headers.get('content-security-policy')!, /default-src 'none'.*frame-ancestors 'self'/)
  assert.match(await (await answer([['Nombre', 'Ana']], { form: 'nope' })).text(), /L’envoi a échoué.*Réessayez/)
})

test('a script without an identifier still gets the JSON error', async () => {
  const response = await send([['Nombre', 'Ana']], {}, { 'sec-fetch-mode': 'cors' })
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { result: 'error', error: 'invalid_submission_id' })
})

test('without any of the fields of `requireOneOf` nothing is stored and the visitor reads why', async () => {
  const either = structuredClone(manifest)
  either.specs.contact!.fields.push({ name: 'Teléfono', type: 'tel' })
  either.specs.contact!.requireOneOf = { fields: ['Teléfono', 'Email'], text: 'Déjame tu <teléfono> o tu correo.' }
  const answer = async (fields: TestField[], headers: Record<string, string> = { 'sec-fetch-mode': 'navigate' }) => {
    const { request } = submitRequest(fields, { urlencoded: true, headers })
    return createFormsWorker(either).fetch(await withLength(request), { FORMS_DB: bindings.db, FORMS_FILES: bindings.kv })
  }
  const page = await answer([['Nombre', 'Ana'], ['Email', ''], ['Teléfono', '']])
  assert.equal(page.status, 422)
  assert.match(await page.text(), /No se pudo enviar.*Déjame tu &lt;teléfono&gt; o tu correo\. Tu mensaje no se ha enviado: vuelve atrás/)
  const json = await answer([['Nombre', 'Ana']], { 'sec-fetch-mode': 'cors' })
  assert.equal(json.status, 422)
  assert.deepEqual(await json.json(), { result: 'error', error: 'one_of_missing' })
  assert.equal((await stored()).length, 0)
  assert.equal((await answer([['Nombre', 'Ana'], ['Email', ''], ['Teléfono', '600 000 000']])).status, 200)
  assert.equal((await answer([['Nombre', 'Ana'], ['Email', 'ana@example.test'], ['Teléfono', '']])).status, 200)
  assert.deepEqual((await stored()).map(row => row.status), ['accepted', 'accepted'])
  // A message stored before the rule existed keeps its receipt when it is retried.
  const { id, request } = submitRequest([['Nombre', 'Eva']], { urlencoded: true })
  const retry = await withLength(request)
  const env: Env = { FORMS_DB: bindings.db, FORMS_FILES: bindings.kv }
  assert.equal((await createFormsWorker(manifest).fetch(retry.clone(), env)).status, 200)
  const again = await createFormsWorker(either).fetch(retry, env)
  assert.equal(again.status, 200)
  assert.equal((await again.json() as { submissionId: string }).submissionId, id)
})

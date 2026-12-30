import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPublishedForms } from '../publish/forms.ts'

const receipt = () => Response.json({ result: 'error', error: 'form_unknown' }, { status: 404 })

test('checks the public origin with an unknown form and accepts the Worker JSON', async () => {
  await checkPublishedForms('https://web.example/contacto/', {
    fetch: async (target, options) => {
      assert.equal(String(target), 'https://web.example/api/forms/submit')
      assert.equal(options?.method, 'POST')
      assert.equal(new Headers(options?.headers).get('origin'), 'https://web.example')
      assert.equal(options?.redirect, 'manual')
      const body = options?.body as URLSearchParams
      assert.match(body.get('_form') ?? '', /^vigilancia-inexistente-/)
      assert.match(body.get('_page') ?? '', /^\/vigilancia-inexistente-/)
      assert.ok(body.get('_submission_id'))
      return receipt()
    },
    attempts: 1
  })
})

test('reports the static proxy 404 even when its HTML contains the error code', async () => {
  await assert.rejects(checkPublishedForms('https://web.example', {
    fetch: async () => new Response('<h1>404 form_unknown</h1>', {
      status: 404, headers: { 'Content-Type': 'text/html' }
    }),
    attempts: 1
  }), /HTTP 404 sin form_unknown en JSON/)
})

test('retries on the canonical www host and never follows an external redirect', async () => {
  const targets: string[] = []
  await checkPublishedForms('https://web.example', {
    fetch: async (url, options) => {
      targets.push(String(url))
      const origin = new URL(String(url)).origin
      assert.equal(new Headers(options?.headers).get('origin'), origin)
      if (targets.length === 1) return Response.redirect('https://otro.example/api/forms/submit', 307)
      if (targets.length === 2) return Response.redirect('https://www.web.example/api/forms/submit', 301)
      return receipt()
    },
    delayMs: 0
  })
  assert.deepEqual(targets, [
    'https://web.example/api/forms/submit',
    'https://web.example/api/forms/submit',
    'https://www.web.example/api/forms/submit'
  ])
})

import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { composeSiteWorker } from '../site-worker.ts'
import { manifest } from '../../server/forms/test/helpers.ts'
import type { Env } from '../../server/types.ts'

const ctx = { waitUntil () {}, passThroughOnException () {} } as unknown as ExecutionContext
const astro = new Response('astro')
const worker = composeSiteWorker({ forms: manifest }, async () => astro)
const call = (path: string) => worker.fetch(new Request(`https://example.test${path}`), {} as Env, ctx)

describe('site worker', () => {
  test('/api/forms and /api/mail go to the server, the rest to Astro', async () => {
    assert.equal(await call('/'), astro)
    assert.equal(await call('/api/formsx'), astro)
    assert.equal(await call('/blog/'), astro)
    assert.equal((await call('/api/forms/nada')).status, 404)
    assert.equal((await call('/api/mail/admin/x')).status, 401)
  })

  test('an invalid manifest breaks the Worker at load, not a submission', () => {
    assert.throws(() => composeSiteWorker({ forms: { ...manifest, forms: { '*#x': 'missing' } } }, async () => astro), /forms_manifest_invalid_spec/)
  })
})

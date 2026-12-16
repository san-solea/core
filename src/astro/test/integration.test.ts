import assert from 'node:assert/strict'
import { test } from 'vitest'
import sansolea from '../integration.ts'

test('injects the prerendered CMS shell and admin panels', () => {
  const routes: { pattern: string, entrypoint: string, prerender: boolean }[] = []
  sansolea().hooks['astro:config:setup']({
    config: { root: { href: 'file:///project/' } },
    updateConfig: () => {},
    injectRoute: route => routes.push(route)
  })
  assert.deepEqual(routes.map(route => route.pattern), ['/admin', '/admin/forms', '/admin/mail'])
  assert.ok(routes.every(route => route.prerender && route.entrypoint.startsWith('sansolea/astro/admin/')))
})

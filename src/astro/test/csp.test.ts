import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { checkCsp, googleAdsSources, runCspBuild } from '../csp.ts'
import type { CspOptions } from '../csp.ts'

const sha = (code: string) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`

function build (files: Record<string, string>, options: CspOptions = {}, own: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'csp-'))
  const publicDir = mkdtempSync(join(tmpdir(), 'csp-public-'))
  for (const name of ['admin', 'fr']) mkdirSync(join(dir, name))
  for (const [name, html] of Object.entries(files)) writeFileSync(join(dir, name), html)
  for (const name of own) writeFileSync(join(publicDir, name), files[name]!)
  const warnings: string[] = []
  runCspBuild(dir, publicDir, 'https://example.com', options, { info: () => {}, warn: m => { warnings.push(m) }, error: () => {} })
  return { warnings, read: (name: string) => readFileSync(join(dir, name), 'utf8') }
}
const page = (head = '', body = '') => `<!doctype html><html lang="es"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`

test('each page gets the hashes of its own inline scripts, after the charset', () => {
  const { read, warnings } = build({
    'index.html': page('<script>a = "$&"\r\nb</script>', '<script type="module" data-x="1 > 0">c()</script><script type="application/ld+json">{}</script><script src="/x.js"></script>'),
    'fr/index.html': page()
  })
  const html = read('index.html')
  assert.match(html, /<head><meta charset="utf-8"><meta http-equiv="content-security-policy" content="default-src 'self'; /)
  assert.ok(html.includes(`script-src 'self' ${sha('a = "$&"\nb')} ${sha('c()')};`), html)
  assert.ok(html.includes('<script>a = "$&"\r\nb</script>'))
  assert.match(read('fr/index.html'), /script-src 'self'; style-src/)
  assert.doesNotMatch(html, /google/)
  assert.deepEqual(warnings, [])
})

test('GA4 is allowed where it is, and the project adds its own sources', () => {
  const { read } = build({ 'index.html': page('<script>load("https://www.googletagmanager.com/gtag/js")</script>') }, { 'frame-src': ['https://www.youtube-nocookie.com'], 'object-src': ["'self'"] })
  const html = read('index.html')
  assert.match(html, /script-src 'self' https:\/\/\*\.googletagmanager\.com 'sha256-/)
  assert.match(html, /connect-src 'self' https:\/\/\*\.google-analytics\.com/)
  assert.match(html, /object-src 'self';.*frame-src 'self' https:\/\/www\.youtube-nocookie\.com/)
})

test('the panels, the loose files of public/ and a page with its own policy stay as they were', () => {
  const own = page('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">')
  const files = { 'admin/index.html': page(), 'demo.html': page('<script>x</script>'), 'index.html': own }
  const { read } = build(files, {}, ['demo.html'])
  for (const [name, html] of Object.entries(files)) assert.equal(read(name), html, name)
})

test('without a charset first, the policy goes before anything that loads', () => {
  const { read } = build({ 'index.html': '<html><head><script>x</script><meta charset="utf-8"></head></html>' })
  assert.match(read('index.html'), /<head><meta http-equiv="content-security-policy"[^>]*><script>/)
})

test('warns about what the browser will block', () => {
  const body = '<iframe src="https://maps.google.com/x"></iframe><img src="https://example.com/a.png"><img src="//cdn.test/a.png"><button onclick="x()">x</button><script>s = "<iframe src=https://no.test>"</script>'
  const { warnings } = build({ 'index.html': page('', body) })
  assert.deepEqual(warnings.map(text => /bloqueará (.*) en index\.html/.exec(text)?.[1]), ['https://maps.google.com (frame-src)', 'https://cdn.test (img-src)', 'atributo onclick="…" (pásalo a un <script>)'])
  assert.deepEqual(build({ 'index.html': page('', body) }, { 'frame-src': ['https://*.google.com'], 'img-src': ['https:'], 'script-src': ["'unsafe-inline'"] }).warnings, [])
})

test('a commented tag is not the real one', () => {
  const { read } = build({ 'index.html': `<!-- <head> -->${page('<!-- <meta http-equiv="content-security-policy" content="x"> -->')}` })
  assert.match(read('index.html'), /<!-- <head> --><!doctype html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="content-security-policy" content="default-src/)
})

test('warns about image variants and about <ClientRouter>', () => {
  const { warnings } = build({ 'index.html': page('<meta name="astro-view-transitions-enabled" content="true">', '<img src="/a.png" srcset="/a.png 1x, https://cdn.test/a.png 2x"><picture><source srcset="https://b.test/a.avif"></picture>') })
  assert.equal(warnings.length, 3)
  assert.match(warnings.join('\n'), /cdn\.test \(img-src\)[^]*b\.test \(img-src\)[^]*ClientRouter/)
})

test('refuses what a <meta> cannot carry', () => {
  assert.throws(() => checkCsp({ 'frame-ancestors': ["'self'"] }), /_headers/)
  assert.throws(() => checkCsp({ 'frame-src': ['https://a.test; script-src *'] }), /lista de orígenes/)
  assert.throws(() => checkCsp({ 'script-src-elem': ['https://a.test'] }), /usa «script-src»/)
  assert.throws(() => checkCsp({ 'frame-src': 'https://a.test' as unknown as string[] }), /lista de orígenes/)
})

test('CSP allows the hosts used by message forms and by the WhatsApp redirect only where needed', () => {
  const { read, warnings } = build({
    'index.html': page('', '<form method="get" action="https://wa.me/12025550123" data-solea-message></form><form method="get" action="https://t.me/solea_ci" data-solea-message></form>'),
    'fr/index.html': page('', '<form method="get" action="https://wa.me.example/12025550123" data-solea-message></form>')
  })
  assert.match(read('index.html'), /form-action 'self' https:\/\/wa.me https:\/\/api.whatsapp.com https:\/\/web.whatsapp.com https:\/\/www.whatsapp.com https:\/\/t.me"/)
  assert.match(read('fr/index.html'), /form-action 'self'"/)
  assert.match(warnings.join(' '), /wa.me.example \(form-action\)/)
})

test('the Ads frame-src keeps the frames that the site allowed through default-src', () => {
  const video = 'https://video.test'
  assert.ok(googleAdsSources([], { 'default-src': [video] })['frame-src']!.includes(video))
  assert.deepEqual(googleAdsSources([], { 'default-src': [video], 'frame-src': ['https://a.test'] })['frame-src'], ['https://www.googletagmanager.com'])
})

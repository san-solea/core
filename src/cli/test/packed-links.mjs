import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parsePage, tags } from '../../astro/seo/html.ts'

const social = 'https://social.example/solea'
const maps = 'https://maps.app.goo.gl/solea-ci'
const reviews = 'https://reviews.example/solea'
const whatsapp = 'https://wa.me/12025550123?text=Hola%20Mar%C3%ADa%0AL%C3%ADnea%202'
const telegram = 'https://t.me/solea_ci?text=Hola'
const agency = 'https://seacomoseo.com/'
const privacy = '/privacidad/'
const legal = '/aviso-legal/'
const returns = '/devoluciones/'
const always = [social, maps, reviews, privacy, legal, whatsapp, telegram]
const homeOnly = [agency, returns]

if (process.argv[2] === 'prepare') {
  const change = (file, from, to) => {
    const text = readFileSync(file, 'utf8')
    assert.ok(text.includes(from), `${file}: ${from}`)
    writeFileSync(file, text.replace(from, to))
  }
  change('astro.config.mjs', "locales: ['es']", "locales: ['es', { path: 'english', codes: ['en'] }]")
  change('astro.config.mjs', 'sansolea({ seo:', 'sansolea({ csp: {}, seo:')
  change('src/site.ts', 'analytics: AnalyticsOptions = {}', "analytics: AnalyticsOptions = { custom: '<meta name=ci-tracking content=active>' }")
  change('src/site.ts', '{ socials: [] }', JSON.stringify({
    socials: [{ label: 'Red social', href: social }], maps, reviews, whatsapp, telegram,
    storePolicies: [{ label: 'Devoluciones', href: returns }]
  }))
  mkdirSync('src/pages/english')
  const page = (title, body, depth = '../../') => `---
import Base from '${depth}layouts/Base.astro'
${body.includes('ObfuscatedLink') ? "import ObfuscatedLink from 'sansolea/astro/ObfuscatedLink.astro'" : ''}
---
<Base title="${title}" description="This is a distinct description long enough for ${title}.">
  <h1>${title}</h1>
  ${body}
</Base>
`
  writeFileSync('src/pages/english/index.astro', page('English home',
    '<a href="/english/about/">About</a> <ObfuscatedLink href="/privacidad/" class="text-red-600 no-underline">Privacy</ObfuscatedLink>'))
  writeFileSync('src/pages/english/about.astro', page('About in English', ''))
  // The same form twice with the link in line, and once with the link apart (`consentAfter`).
  const form = body => `<Form id="contacto"><Fragment slot="consent">Acepto la</Fragment>${body}</Form>`
  const inline = form('<ObfuscatedLink slot="consentLink" href="/privacidad/">política</ObfuscatedLink>')
  const apart = form('<p slot="consentAfter"><ObfuscatedLink href="/privacidad/">Leer más</ObfuscatedLink></p>')
  writeFileSync('src/pages/casillas.astro', page('Casillas', inline + inline + apart, '../')
    .replace('---\n', "---\nimport Form from 'sansolea/astro/Form.astro'\n"))
  writeFileSync('src/pages/devoluciones.astro', page('Devoluciones', '', '../'))
} else {
  assert.equal(process.argv[2], 'check')
  const assets = '.cloudflare/output/v1/workers/default/assets'
  const read = path => readFileSync(`${assets}${path}index.html`, 'utf8')
  for (const path of ['/', '/english/', '/contacto/', '/english/about/']) {
    const html = read(path)
    const page = parsePage(path, html)
    for (const href of always) {
      assert.ok(!page.links.includes(href), `${path}: ${href} appears as href`)
      assert.ok(page.obfuscatedLinks.includes(href), `${path}: ${href} missing from the obfuscated links`)
    }
    const home = path === '/' || path === '/english/'
    for (const href of homeOnly) {
      assert.deepEqual(page.anchors.filter(anchor => anchor.href === href), home ? [{ href, rel: undefined }] : [], `${path}: ${href}`)
      assert.equal(page.obfuscatedLinks.includes(href), !home)
    }
    const controls = tags(html, 'button').filter(item => item['data-solea-link'])
    assert.ok(controls.length >= always.length && controls.every(item => item.role === 'link' && ['button', 'submit'].includes(item.type)))
    const forms = tags(html, 'form').filter(item => item['data-solea-message'] !== undefined)
    assert.deepEqual(forms.map(({ action, method, rel, target }) => [action, method, rel, target]), [
      ['https://wa.me/12025550123', 'get', 'noopener', '_blank'], ['https://t.me/solea_ci', 'get', 'noopener', '_blank']
    ])
    const meta = tags(html, 'meta').find(item => item['http-equiv'] === 'content-security-policy')
    assert.match(meta?.content ?? '', /form-action 'self' https:\/\/wa.me https:\/\/api.whatsapp.com[^;]+https:\/\/t.me/)
    if (path === '/') assert.ok(page.jsonLd.some(json => JSON.parse(json).some(node => node.sameAs?.includes(social) && node.location?.hasMap === maps)))
    if (path === '/english/') assert.equal(page.lang, 'en')
    if (path === '/contacto/') {
      const field = tags(html, 'input').find(item => item.name === 'text' && item.value?.startsWith('Hola María'))
      assert.equal(field?.value, 'Hola María\nLínea 2')
      // The legal link follows the checkbox sentence, outside its label.
      const consent = tags(html, 'input').find(item => item['data-consent'] !== undefined)
      assert.ok(consent?.id && consent['aria-labelledby'] === `${consent.id}-text`)
      const line = html.slice(html.indexOf(`id="${consent.id}-text"`))
      assert.match(line, new RegExp(`^[^>]*><label for="${consent.id}"[^>]*>\\s*Acepto la\\s*</label> <button[^>]*data-solea-link[^>]*>política de privacidad</button>`))
    }
    if (!home) assert.ok(!html.includes(agency) && !html.includes(social) && !html.includes(maps) && !html.includes(reviews))
  }

  const boxes = read('/casillas/')
  const ids = tags(boxes, 'input').filter(item => item['data-consent'] !== undefined).map(item => item.id)
  assert.ok(ids.length === 3 && ids[0] && ids[1] && ids[0] !== ids[1] && !ids[2])
  for (const id of ids.slice(0, 2)) assert.ok(boxes.includes(`<label for="${id}"`))
  // Each copy keeps its own field ids, and every label leads to a field of its own copy.
  const elementIds = [...boxes.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(elementIds).size, elementIds.length)
  for (const id of ['contacto-email', 'contacto:2-email', 'contacto:3-email']) assert.ok(boxes.includes(`for="${id}"`) && elementIds.includes(id), id)
  assert.match(boxes, /<label class="sform__consent">\s*<input type="checkbox" data-consent required>\s*<span>Acepto la<\/span>\s*<\/label>\s*<p[^>]*>\s*<button/)

  for (const path of [legal, privacy]) assert.equal(parsePage(path, read(path)).robots, 'noindex')
  assert.notEqual(parsePage(returns, read(returns)).robots, 'noindex')
  const llms = readFileSync(`${assets}/llms.txt`, 'utf8')
  assert.match(llms, /## Legales[\s\S]+\/aviso-legal\/[\s\S]+\/privacidad\//)
  assert.match(llms, /## Perfiles sociales[\s\S]+https:\/\/social.example\/solea/)
}

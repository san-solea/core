import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parsePage, tags } from '../../astro/seo/html.ts'

const social = 'https://social.example/solea'
const maps = 'https://maps.app.goo.gl/solea-ci'
const reviews = 'https://reviews.example/solea'
const agency = 'https://seacomoseo.com/'
const privacy = '/privacidad/'
const legal = '/aviso-legal/'
const destinations = [social, maps, reviews, agency, privacy, legal]

if (process.argv[2] === 'prepare') {
  const change = (file, from, to) => {
    const text = readFileSync(file, 'utf8')
    assert.ok(text.includes(from), `${file}: ${from}`)
    writeFileSync(file, text.replace(from, to))
  }
  change('astro.config.mjs', "locales: ['es']", "locales: ['es', { path: 'english', codes: ['en'] }]")
  change('src/site.ts', 'analytics: AnalyticsOptions = {}', "analytics: AnalyticsOptions = { custom: '<meta name=ci-tracking content=active>' }")
  change('src/site.ts', '{ socials: [] }', JSON.stringify({ socials: [{ label: 'Red social', href: social }], maps, reviews }))
  mkdirSync('src/pages/english')
  const page = (title, body) => `---
import Base from '../../layouts/Base.astro'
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
} else {
  assert.equal(process.argv[2], 'check')
  const assets = '.cloudflare/output/v1/workers/default/assets'
  const read = path => readFileSync(`${assets}${path}index.html`, 'utf8')
  for (const path of ['/', '/english/']) {
    const html = read(path)
    const page = parsePage(path, html)
    for (const href of destinations) {
      assert.deepEqual(page.anchors.filter(anchor => anchor.href === href), [{ href, rel: undefined }], `${path}: ${href}`)
    }
    assert.ok(!page.obfuscatedLinks.includes(agency))
    if (path === '/') assert.ok(page.jsonLd.some(json => JSON.parse(json).some(node => node.sameAs?.includes(social))))
    if (path === '/english/') {
      assert.equal(page.lang, 'en')
      assert.deepEqual(page.obfuscatedLinks, [privacy])
    }
  }

  for (const path of ['/contacto/', '/english/about/']) {
    const html = read(path)
    const page = parsePage(path, html)
    for (const href of destinations) {
      assert.ok(!html.includes(href), `${path}: ${href} appears in the HTML`)
      assert.ok(page.obfuscatedLinks.includes(href), `${path}: ${href} missing from the obfuscated links`)
    }
    const controls = tags(html, 'span').filter(item => item['data-solea-link'])
    assert.ok(controls.every(item => item.role === 'link' && item.tabindex === '0'))
    assert.equal(controls.filter(item => item['data-solea-target'] === '_blank').length, path === '/contacto/' ? 1 : 0)
  }

  for (const path of [legal, privacy]) assert.equal(parsePage(path, read(path)).robots, 'noindex')
  const llms = readFileSync(`${assets}/llms.txt`, 'utf8')
  assert.match(llms, /## Legales[\s\S]+\/aviso-legal\/[\s\S]+\/privacidad\//)
}

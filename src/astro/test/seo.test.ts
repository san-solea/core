import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { audit } from '../seo/audit.ts'
import type { AuditResult } from '../seo/audit.ts'
import { runSeoBuild } from '../seo/build.ts'
import { llms, robots, sitemap } from '../seo/files.ts'
import { parsePage } from '../seo/html.ts'
import { countRules, slashRules, withSlashRules } from '../seo/redirects.ts'
import * as schema from '../seo/jsonld.ts'

const ORIGIN = 'https://example.com'

interface Head {
  title?: string | null
  description?: string | null
  canonical?: string | null
  extra?: string
  lang?: string | null
  body?: string
}

function html (path: string, head: Head = {}): string {
  const { title = 'Título de la página', description = 'Una descripción suficientemente larga para pasar el aviso de longitud mínima.', canonical = `${ORIGIN}${path}`, extra = '', lang = 'es', body = '<h1>Hola</h1>' } = head
  return `<!doctype html><html${lang ? ` lang="${lang}"` : ''}><head><meta charset="utf-8">${title === null ? '' : `<title>${title}</title>`}${description === null ? '' : `<meta name="description" content="${description}">`}${canonical === null ? '' : `<link rel="canonical" href="${canonical}">`}<meta property="og:title" content="t"><meta property="og:description" content="d"><meta property="og:image" content="${ORIGIN}/i.png">${extra}</head><body>${body}</body></html>`
}

const parse = (path: string, head?: Head) => parsePage(path, html(path, head))
const lines = ({ errors, warnings }: AuditResult) => ({ errors, warnings })
const run = (pages: ReturnType<typeof parse>[], assets: string[] = []) => lines(audit(pages, { origin: ORIGIN, ignoreLinks: ['/api/'], assetExists: path => assets.includes(path) }))

test('parsePage reads the head, links, ids and structured data', () => {
  const page = parse('/', {
    extra: '<link rel="alternate" hreflang="en" href="/en/"><meta name="robots" content="noindex"><script type="application/ld+json">{"a":1}</script>',
    body: '<h1>A &amp; B</h1><a href="/x/#s">x</a><img src="a.png"><img src="b.png" alt=""><h2 id="s">s</h2><script>var a = "<h1>"</script>'
  })
  assert.equal(page.title, 'Título de la página')
  assert.equal(page.canonical, `${ORIGIN}/`)
  assert.equal(page.robots, 'noindex')
  assert.deepEqual(page.alternates, [{ lang: 'en', href: '/en/' }])
  assert.equal(page.h1, 1)
  assert.equal(page.imagesWithoutAlt, 1)
  assert.deepEqual(page.links, ['/x/#s'])
  assert.ok(page.ids.has('s'))
  assert.deepEqual(page.jsonLd, ['{"a":1}'])
})

test('a bare attribute counts as present (Astro writes alt="" as alt)', () => {
  const page = parsePage('/', html('/', { body: '<h1>x</h1><img src="a.png" alt><img src=b.png alt="Foto"><img src="c.png" data-x="1">' }))
  assert.equal(page.imagesWithoutAlt, 1)
})

test('a complete page passes the audit', () => {
  assert.deepEqual(run([parse('/'), parse('/blog/', { title: 'Blog', description: 'Las entradas del blog con todas las novedades, guías y consejos del sitio.', body: '<h1>Blog</h1><a href="/">inicio</a><a href="https://otro.com/">fuera</a><a href="mailto:a@b.c">m</a>' })]), { errors: [], warnings: [] })
})

test('the audit reports missing SEO basics as errors', () => {
  const { errors } = run([parse('/', { title: null, description: null, canonical: null, lang: null, body: '<p>sin h1</p><img src="a.png">' })])
  assert.deepEqual(errors.map(error => error.replace('/: ', '')), [
    'falta lang en <html>', 'falta <title>', 'falta meta description', 'falta rel=canonical', 'falta <h1>', '1 imagen(es) sin alt (usa alt="" si es decorativa)'
  ])
})

test('the audit rejects a canonical outside the site or pointing nowhere', () => {
  const { errors } = run([parse('/', { canonical: 'https://otro.com/' }), parse('/a/', { canonical: `${ORIGIN}/no-existe/` })])
  assert.equal(errors.length, 2)
  assert.match(errors[0]!, /fuera del sitio/)
  assert.match(errors[1]!, /no existe/)
})

test('an address that cannot be decoded is a broken link, not a broken build', () => {
  const { errors } = run([parse('/', { body: '<h1>a</h1><a href="/categor%EDa/">c</a><a href="#50%">d</a>' })])
  assert.deepEqual(errors, ['/: enlace roto «/categor%EDa/»', '/: el ancla «#50%» no existe en /'])
})

test('the audit finds broken links and anchors, and accepts assets and ignored prefixes', () => {
  const pages = [
    parse('/', { body: '<h1>a</h1><a href="/roto/">r</a><a href="/blog/#falta">a</a><a href="/blog/#ok">b</a><a href="#local">l</a><a href="/doc.pdf">d</a><a href="/api/x">api</a><a href="/blog">sin barra</a><span id="local"></span>' }),
    parse('/blog/', { body: '<h1>b</h1><h2 id="ok">ok</h2>' })
  ]
  const { errors } = run(pages, ['/doc.pdf'])
  assert.deepEqual(errors, ['/: enlace roto «/roto/»', '/: el ancla «#falta» no existe en /blog/'])
})

test('duplicate titles and descriptions are warnings; noindex pages are not audited for content', () => {
  const { errors, warnings } = run([parse('/'), parse('/a/'), parse('/gracias/', { title: null, extra: '<meta name="robots" content="noindex">' })])
  assert.deepEqual(errors, [])
  assert.deepEqual(warnings, ['/a/: mismo <title> que /', '/a/: misma description que /'])
})

test('hreflang needs a self reference, existing targets and a way back', () => {
  const es = (alt: string) => parse('/', { extra: alt })
  assert.deepEqual(run([es('<link rel="alternate" hreflang="es" href="/"><link rel="alternate" hreflang="en" href="/en/">'), parse('/en/', { extra: '<link rel="alternate" hreflang="en" href="/en/"><link rel="alternate" hreflang="es" href="/">', title: 'Title', description: 'An English description long enough to avoid the minimum length warning.' })]).errors, [])
  const bad = run([es('<link rel="alternate" hreflang="en" href="/en/">'), parse('/en/', { title: 'Title', description: 'An English description long enough to avoid the minimum length warning.' })])
  assert.deepEqual(bad.errors, ['/: hreflang sin referencia a sí misma', '/: hreflang en no es recíproco (/en/ no enlaza de vuelta)'])
  assert.match(run([es('<link rel="alternate" hreflang="es" href="/"><link rel="alternate" hreflang="fr" href="/fr/">')]).errors[0]!, /no existe/)
})

test('invalid JSON-LD is an error', () => {
  assert.match(run([parse('/', { extra: '<script type="application/ld+json">{no json}</script>' })]).errors[0]!, /JSON-LD/)
})

test('sitemap lists indexable pages once, with hreflang and a real lastmod only', () => {
  const pages = [
    parse('/', { extra: '<link rel="alternate" hreflang="es" href="/"><link rel="alternate" hreflang="en" href="/en/">' }),
    parse('/blog/hola/', { extra: '<meta property="article:modified_time" content="2026-12-01">' }),
    parse('/gracias/', { extra: '<meta name="robots" content="noindex">' }),
    parse('/404', {})
  ]
  const xml = sitemap(pages, ORIGIN, ['/dinamica'])
  assert.equal(xml.match(/<loc>/g)?.length, 3)
  assert.match(xml, /<loc>https:\/\/example\.com\/<\/loc>\n {4}<xhtml:link rel="alternate" hreflang="es" href="https:\/\/example\.com\/"\/>/)
  assert.match(xml, /<lastmod>2026-12-01<\/lastmod>/)
  assert.equal(xml.match(/lastmod/g)?.length, 2)
  assert.doesNotMatch(xml, /gracias|404/)
  assert.match(xml, /<loc>https:\/\/example\.com\/dinamica<\/loc>/)
})

test('robots opens the site to every crawler except admin, API and the project\'s paths', () => {
  assert.equal(robots(ORIGIN, { disallow: ['/gracias/'] }), 'User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\nDisallow: /gracias/\n\nSitemap: https://example.com/sitemap.xml\n')
})

test('llms.txt groups pages by section', () => {
  const pages = [
    parse('/', { description: 'Resumen del sitio con la longitud necesaria para el aviso.', extra: '<meta property="og:site_name" content="Mi marca">' }),
    parse('/blog/hola/', { title: 'Hola [mundo]', description: 'Entrada' })
  ]
  assert.equal(llms(pages, ORIGIN, { sections: { blog: 'Artículos' } }), [
    '# Mi marca', '', '> Resumen del sitio con la longitud necesaria para el aviso.', '',
    '## Páginas', '', '- [t](https://example.com/): Resumen del sitio con la longitud necesaria para el aviso.', '',
    '## Artículos', '', '- [t](https://example.com/blog/hola/): Entrada', ''
  ].join('\n'))
})

test('a > inside an attribute does not cut the tag', () => {
  const page = parse('/', { description: "Potencia > 50 kW y 'comillas' en la descripción de la página", body: '<h1 title="a > b">Hola</h1><img src="/x.png" title="1 > 0" alt="x"><a title="ver >" href="/y/">y</a>' })
  assert.equal(page.description, "Potencia > 50 kW y 'comillas' en la descripción de la página")
  assert.deepEqual([page.h1, page.imagesWithoutAlt, page.links, page.text.replace(/\s+/g, ' ').trim()], [1, 0, ['/y/'], 'Hola y'])
})

test('runSeoBuild writes the files, keeps the project\'s own and fails on errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seo-'))
  mkdirSync(join(dir, 'blog'))
  mkdirSync(join(dir, 'admin'))
  writeFileSync(join(dir, 'index.html'), html('/'))
  writeFileSync(join(dir, 'blog', 'index.html'), html('/blog/', { body: '<h1>b</h1><a href="/">i</a>' }))
  writeFileSync(join(dir, 'admin', 'index.html'), '<html><body>sin SEO</body></html>')
  writeFileSync(join(dir, 'robots.txt'), 'User-agent: *\nDisallow: /\n')
  writeFileSync(join(dir, 'google1a2b3c.html'), 'google-site-verification: google1a2b3c.html')
  const messages: string[] = []
  const logger = { info: (m: string) => messages.push(m), warn: (m: string) => messages.push(m), error: (m: string) => messages.push(m) }
  runSeoBuild(dir, ORIGIN, {}, logger)
  assert.match(readFileSync(join(dir, 'sitemap.xml'), 'utf8'), /\/blog\//)
  assert.doesNotMatch(readFileSync(join(dir, 'sitemap.xml'), 'utf8'), /admin/)
  assert.equal(readFileSync(join(dir, 'robots.txt'), 'utf8'), 'User-agent: *\nDisallow: /\n')
  assert.ok(existsSync(join(dir, 'llms.txt')))
  assert.ok(messages.some(message => message.startsWith('SEO: 2 páginas, sin errores')))
  assert.ok(messages.some(message => message.startsWith('google1a2b3c.html: ')))

  writeFileSync(join(dir, 'blog', 'index.html'), html('/blog/', { title: null }))
  assert.throws(() => runSeoBuild(dir, ORIGIN, {}, logger), /1 errores de SEO/)
  assert.doesNotThrow(() => runSeoBuild(dir, ORIGIN, { audit: 'warn' }, logger))

  // Astro's logger is a class: its methods need `this`, so errors must be reported as method calls.
  class StrictLogger {
    lines: string[] = []
    info (m: string) { this.lines.push(m) }
    warn (m: string) { this.lines.push(`warn ${m}`) }
    error (m: string) { this.lines.push(`error ${m}`) }
  }
  const strict = new StrictLogger()
  assert.throws(() => runSeoBuild(dir, ORIGIN, {}, strict), /1 errores de SEO/)
  assert.ok(strict.lines.some(line => line.startsWith('error /blog/')))
  runSeoBuild(dir, ORIGIN, { audit: 'warn' }, strict)
  assert.ok(strict.lines.some(line => line.startsWith('warn /blog/')))
})

test('schema builders drop empty fields and serialization cannot close the script tag', () => {
  assert.equal('email' in schema.organization({ name: 'X', url: ORIGIN, email: 'a@b.es' } as never), false)
  const org = schema.organization({ type: 'Dentist', name: 'Clínica', url: ORIGIN, address: { locality: 'Zaragoza' }, geo: { latitude: 41.6, longitude: -0.9 } })
  assert.deepEqual(org, { '@context': 'https://schema.org', '@type': 'Dentist', name: 'Clínica', url: ORIGIN, address: { '@type': 'PostalAddress', addressLocality: 'Zaragoza' }, geo: { '@type': 'GeoCoordinates', latitude: 41.6, longitude: -0.9 } })
  assert.equal(schema.breadcrumbs([{ name: 'Inicio', url: ORIGIN }, { name: 'Blog', url: `${ORIGIN}/blog/` }])['itemListElement' as never] !== undefined, true)
  assert.equal(schema.article({ headline: 'H', url: ORIGIN, author: 'Ana' })['author' as never] !== undefined, true)
  assert.equal(schema.faq([{ question: 'q', answer: 'a' }])['@type' as never], 'FAQPage')
  assert.doesNotMatch(schema.serializeJsonLd(schema.webSite({ name: '</script><b>', url: ORIGIN })), /</)
})

test('every address answers with and without its final slash, once and without loops', () => {
  const project = '# viejas\n/antigua /blog/ 301\n/contacto /#contacto 301\n/ficha/ /ficha 301\n/doc.pdf /u/doc.pdf 301\n/fijada /otra/ 302\n/fijada/ /otra/ 302\n/blog /noticias/ 301\n/media/* /u/:splat 301\n'
  assert.deepEqual(slashRules(['/', '/blog/', '/cañón/', '/admin/', '/404', '/sin-barra'], project, ORIGIN).map(({ from, to, status }) => `${from} ${to} ${status}`), [
    '/ca%C3%B1%C3%B3n /ca%C3%B1%C3%B3n/ 301', '/admin /admin/ 301', '/sin-barra/ /sin-barra 301',
    '/antigua/ /blog/ 301', '/contacto/ /#contacto 301'
  ])
})

test('the same address written in another way does not loop', () => {
  const added = (project: string, pages: string[] = []) => slashRules(pages, project, ORIGIN).map(({ from, to }) => `${from} ${to}`)
  assert.deepEqual(added('/diseño /dise%C3%B1o/ 301', ['/diseño/']), [])
  assert.deepEqual(added('/ficha/ https://example.com/ficha 301\n/vieja https://example.com/vieja/ 301'), [])
  // The same path of another site is not a loop.
  assert.deepEqual(added('/docs https://docs.example.org/docs/ 301'), ['/docs/ https://docs.example.org/docs/'])
  // Netlify conditions are not a rule for Cloudflare.
  assert.deepEqual(added('/vieja id=:id /nueva 301'), [])
})

test('the added rules go before the project’s, which Cloudflare reads in order', () => {
  const { text } = withSlashRules(['/', '/a/'], '/viejo/* / 301\n', ORIGIN)
  assert.match(text, /^# Generado[^\n]*\n\/a \/a\/ 301\n\n\/viejo\/\* \/ 301\n$/)
  assert.deepEqual(countRules('/a /b 301\n/c/* /d 301\n/e /f 301\n'), { fixed: 1, dynamic: 2 })
  const many = Array.from({ length: 2000 }, (_, index) => `/${index}.html / 301`).join('\n')
  assert.deepEqual(withSlashRules(['/a/'], many, ORIGIN), { text: many, added: 0, total: 2001 })
})

test('the build writes them, says when Cloudflare would drop rules and can be told not to', () => {
  const build = (redirects: string | null, options = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'solea-redirects-'))
    mkdirSync(join(dir, 'blog'))
    writeFileSync(join(dir, 'index.html'), html('/'))
    writeFileSync(join(dir, 'blog', 'index.html'), html('/blog/'))
    if (redirects !== null) writeFileSync(join(dir, '_redirects'), redirects)
    const errors: string[] = []
    runSeoBuild(dir, ORIGIN, { audit: false, ...options }, { info: () => {}, warn: () => {}, error: message => { errors.push(message) } })
    return { errors, text: existsSync(join(dir, '_redirects')) ? readFileSync(join(dir, '_redirects'), 'utf8') : null }
  }
  assert.match(build(null).text!, /^\/blog \/blog\/ 301$/m)
  assert.equal(build(null, { slashRedirects: false }).text, null)
  const late = `/x/* / 301\n${Array.from({ length: 100 }, (_, index) => `/${index} / 301`).join('\n')}`
  assert.match(build(late).errors.join(), /101 reglas desde la primera/)
})

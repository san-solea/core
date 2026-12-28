import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { encodeLink } from '../link-target.ts'
import { audit } from '../seo/audit.ts'
import type { AuditResult } from '../seo/audit.ts'
import { runSeoBuild, together } from '../seo/build.ts'
import { llms, robots, sitemap } from '../seo/files.ts'
import { parsePage } from '../seo/html.ts'
import { headerRobots } from '../seo/headers.ts'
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
  assert.deepEqual(run([parse('/', { body: '<h1>Hola</h1><a href="/blog/">blog</a>' }), parse('/blog/', { title: 'Blog', description: 'Las entradas del blog con todas las novedades, guías y consejos del sitio.', body: '<h1>Blog</h1><a href="/">inicio</a><a href="https://otro.com/">fuera</a><a href="mailto:a@b.c">m</a>' })]), { errors: [], warnings: [] })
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
  const { errors, warnings } = run([parse('/', { body: '<h1>Hola</h1><a href="/a/">a</a>' }), parse('/a/'), parse('/gracias/', { title: null, extra: '<meta name="robots" content="noindex">' })])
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
    parse('/404', {}),
    parse('/administracion/', {})
  ]
  const xml = sitemap(pages, ORIGIN, ['/dinamica'])
  assert.equal(xml.match(/<loc>/g)?.length, 4)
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

test('the same warning in many pages is one line', () => {
  assert.deepEqual(together(['/: falta og:image', '/: <title> de 73', '/a/: falta og:image', '/b/: falta og:image', '/c/: falta og:image', '/d/: falta og:image', 'sin página']), [
    '/: falta og:image (también en /a/, /b/, /c/ y 1 más)', '/: <title> de 73', 'sin página'
  ])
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

const NOINDEX = '<meta name="robots" content="noindex, follow">'
// Pages with only the links between them: `{ '/': ['/a/', '/b/ nofollow'] }`.
const web = (links: Record<string, string[]>, heads: Record<string, Head> = {}) => Object.entries(links).map(([path, targets]) => parse(path, {
  title: `Título de ${path}`,
  description: `Una descripción propia y suficientemente larga para la página ${path}`,
  body: `<h1>x</h1>${targets.map(target => { const [href, rel] = target.split(' '); return `<a href="${href}"${rel ? ` rel="noopener ${rel}"` : ''}>x</a>` }).join('')}`,
  ...heads[path]
}))
const advice = (...args: Parameters<typeof web>) => run(web(...args)).warnings

test('an indexable page without links from others is a warning; its own, comments and noindex pages do not count', () => {
  assert.deepEqual(advice({ '/': ['/a/'], '/a/': [], '/sola/': ['/sola/', '#x'], '/gracias/': [] }, { '/gracias/': { extra: NOINDEX }, '/sola/': { body: '<h1 id="x">x</h1><a href="/sola/">yo</a>' }, '/a/': { body: '<h1>a</h1><!-- <a href="/sola/">x</a> -->' } }),
    ['páginas indexables que ninguna otra enlaza (1): /sola/. Enlázalas o ponles noindex'])
})

test('more than three clicks from the home, through indexable pages only', () => {
  const chain = { '/': ['/1/'], '/1/': ['/2/'], '/2/': ['/3'], '/3/': ['/4/'], '/4/': ['/5/'], '/5/': [] }
  assert.deepEqual(advice(chain), ['páginas indexables a más de 3 clics de la portada (2): /5/ a 5, /4/ a 4'])
  // The shortest way counts.
  assert.deepEqual(advice({ ...chain, '/': ['/1/', '/3/'] }), [])
  const hidden = advice({ '/': ['/etiqueta/'], '/etiqueta/': ['/a/'], '/a/': [] }, { '/etiqueta/': { extra: NOINDEX } })
  assert.equal(hidden.length, 2)
  assert.match(hidden[0]!, /no se llega desde la portada .*\(1\): \/a\/\. /)
  assert.match(hidden[1]!, /noindex con enlaces normales \(1\): \/etiqueta\//)
  // The link opens the hidden page, not the one it names as canonical.
  assert.match(advice({ '/': ['/oculta/'], '/oculta/': [], '/a/': [] }, { '/oculta/': { extra: NOINDEX, canonical: `${ORIGIN}/a/` } }).join(), /ninguna otra enlaza \(1\): \/a\//)
  // A link to a copy counts for the original, and the copy is not asked for links.
  assert.deepEqual(advice({ '/': ['/copia/'], '/copia/': [], '/a/': [] }, { '/copia/': { canonical: `${ORIGIN}/a/` } }), [])
})

test('the home of each language is a way in, and a site without a prerendered home is not measured', () => {
  const alternates = '<link rel="alternate" hreflang="es" href="/"><link rel="alternate" hreflang="en" href="/en/">'
  const links = { '/': ['/en/'], '/en/': ['/en/1/'], '/en/1/': ['/en/2/'], '/en/2/': ['/en/3/'], '/en/3/': [] }
  assert.equal(advice(links).length, 1)
  assert.deepEqual(advice(links, { '/': { extra: alternates }, '/en/': { extra: alternates } }), [])
  assert.deepEqual(advice({ '/a/': [], '/b/': [] }), [])
})

test('internal and external links with nofollow are one warning, whatever their number, and lead nowhere', () => {
  const warnings = advice({ '/': ['/a/', '/b/', '/legal/ nofollow', 'https://otro.com/ nofollow', '/api/x nofollow'], '/a/': ['/legal/ nofollow', '/b/ nofollow'], '/b/': [], '/legal/': [] })
  assert.equal(warnings.length, 2)
  assert.match(warnings[0]!, /no se llega desde la portada .*\(1\): \/legal\/\. /)
  assert.match(warnings[1]!, /rel=nofollow.*\(3\): \/legal\/ \(desde 2 páginas\), https:\/\/otro.com\/ \(desde \/\), \/b\/ \(desde \/a\/\)$/)
})

test('a large site gets one line for each kind, with every page in the report', () => {
  const pages = web(Object.fromEntries([['/', []], ...Array.from({ length: 40 }, (_, index) => [`/${index}/`, []])]))
  const { warnings, issues } = audit(pages, { origin: ORIGIN, assetExists: () => false })
  assert.deepEqual(warnings, ['páginas indexables que ninguna otra enlaza (40): /0/, /1/, /2/, /3/, /4/ y 35 más. Enlázalas o ponles noindex'])
  assert.equal(issues.filter(issue => issue.code === 'orphan').length, 40)
})

test('a prefix to ignore may hold pages of the build', () => {
  const pages = web({ '/': ['/blog/a/', '/blog/servidor/'], '/blog/a/': [] })
  assert.deepEqual(audit(pages, { origin: ORIGIN, ignoreLinks: ['/blog/'], assetExists: () => false }).warnings, [])
})

test('a relative canonical starts from its page', () => {
  const pages = web({ '/': ['/blog/'], '/blog/': [] }, { '/blog/': { canonical: './' } })
  assert.deepEqual(run(pages), { errors: [], warnings: [] })
  assert.match(sitemap(pages, ORIGIN), /<loc>https:\/\/example\.com\/blog\/<\/loc>/)
})

test('a canonical with accents is found', () => {
  assert.deepEqual(run([parse('/', { body: '<h1>x</h1><a href="/caña/">c</a>' }), parse('/caña/', { title: 'Caña', description: 'Una descripción distinta y suficientemente larga para la página.', canonical: `${ORIGIN}/ca%C3%B1a/` })]), { errors: [], warnings: [] })
})

test('sitemap leaves out copies of another page and what `none` hides', () => {
  const pages = [parse('/'), parse('/a/', { canonical: `${ORIGIN}/a` }), parse('/copia/', { canonical: `${ORIGIN}/oculta/` }), parse('/oculta/', { extra: '<meta name="robots" content="none">' }), parse('/fotos/', { extra: '<meta name="robots" content="max-image-preview:none">' })]
  assert.deepEqual([...sitemap(pages, ORIGIN).matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), [`${ORIGIN}/`, `${ORIGIN}/a`, `${ORIGIN}/fotos/`])
})

test('X-Robots-Tag of _headers: patterns, removal, robots and addresses', () => {
  const of = (text: string, path: string, origin = ORIGIN) => headerRobots(text, origin)(path).join(', ')
  const block = (pattern: string, ...headers: string[]) => `${pattern}\n${headers.map(header => `  ${header}\n`).join('')}`
  assert.equal(of(block('/privado/*', 'X-Robots-Tag: noindex, nofollow'), '/privado/a/'), 'noindex, nofollow')
  assert.equal(of(block('/privado/*', 'X-Robots-Tag: noindex'), '/publico/'), '')
  assert.equal(of(block('/:tipo/fin/', 'x-robots-tag: noindex'), '/a/fin/'), 'noindex')
  assert.equal(of(block('/:tipo/fin/', 'x-robots-tag: noindex'), '/a/b/fin/'), '')
  assert.equal(of(block('/caña/', 'X-Robots-Tag: noindex'), '/caña/'), 'noindex')
  assert.equal(of(block('/*', 'X-Robots-Tag: noindex') + block('/a/', '! X-Robots-Tag'), '/a/'), '')
  // Cloudflare sorts by pattern, whatever the order of the file, and detaches before assigning.
  assert.equal(of(block('/a/', '! X-Robots-Tag') + block('/*', 'X-Robots-Tag: noindex'), '/a/'), '')
  assert.equal(of(block('/a/', 'X-Robots-Tag: noindex') + block('/a/', '! X-Robots-Tag'), '/a/'), 'noindex')
  assert.equal(of(block('/:x/', 'X-Robots-Tag: noindex') + block('/0/', '! X-Robots-Tag'), '/0/'), 'noindex')
  assert.equal(of(block('/*', 'X-Robots-Tag: otherbot: noindex, googlebot: nofollow'), '/'), 'nofollow')
  // The block of the template for workers.dev, on its own domain and before having one.
  const preview = block('https://:worker.:account.workers.dev/*', 'X-Robots-Tag: noindex')
  assert.equal(of(preview, '/'), '')
  assert.equal(of(preview, '/', 'https://web.cuenta.workers.dev'), '')
  assert.equal(of(block('https://example.com/a/*', 'X-Robots-Tag: noindex'), '/a/b/'), 'noindex')
})

test('the build applies _headers and drops from sitemapExtra what is not indexable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'solea-headers-'))
  for (const name of ['interna', 'gracias']) mkdirSync(join(dir, name))
  writeFileSync(join(dir, 'index.html'), html('/'))
  writeFileSync(join(dir, 'interna', 'index.html'), html('/interna/', { title: null }))
  writeFileSync(join(dir, 'gracias', 'index.html'), html('/gracias/', { extra: NOINDEX }))
  writeFileSync(join(dir, '_headers'), '/interna/*\n  X-Robots-Tag: noindex\n')
  const warnings: string[] = []
  runSeoBuild(dir, ORIGIN, { sitemapExtra: ['/', '/gracias/', '/admin/', '/catalogo/'] }, { info: () => {}, warn: message => { warnings.push(message) }, error: () => {} })
  assert.deepEqual([...readFileSync(join(dir, 'sitemap.xml'), 'utf8').matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), [`${ORIGIN}/`, `${ORIGIN}/catalogo/`])
  assert.deepEqual(warnings.map(warning => warning.split(' ')[1]), ['/gracias/', '/admin/'])
  assert.doesNotThrow(() => runSeoBuild(dir, ORIGIN, { sitemapExtra: ['http://['] }, { info: () => {}, warn: () => {}, error: () => {} }))
})

test('the audit checks obfuscated destinations without counting them as regular links', () => {
  const hidden = (href: string) => `<span role="link" data-solea-link="${encodeLink(href)}">Enlace</span>`
  const pages = [
    parse('/', { body: `<h1>Inicio</h1>${hidden('/oculta/')}${hidden('/privacidad/#derechos')}${hidden('/privacidad/#falta')}${hidden('/roto/')}${hidden('/a.pdf')}${hidden('/api/action')}${hidden('https://otro.example/r/')}${hidden('java\tscript:alert(1)')}<span role="link" data-solea-link="!">mal</span>` }),
    parse('/oculta/'),
    parse('/privacidad/', { extra: '<meta name="robots" content="noindex">', body: '<h1 id="derechos">Privacidad</h1>' })
  ]
  const { errors, warnings } = run(pages, ['/a.pdf'])
  assert.deepEqual(errors, [
    '/: enlace ofuscado no válido', '/: enlace ofuscado no válido',
    '/: el ancla «#falta» no existe en /privacidad/', '/: enlace roto «/roto/»'
  ])
  assert.match(warnings.join('\n'), /solo por enlaces ofuscados \(1\): \/oculta\//)
  assert.doesNotMatch(warnings.join('\n'), /ninguna otra enlaza|\/privacidad/)
  assert.deepEqual(pages[0]!.links, [])
  pages[0] = parse('/', { body: `<h1>Inicio</h1>${hidden('/oculta/')}<a href="/oculta">Enlace normal</a>` })
  assert.doesNotMatch(run(pages).warnings.join('\n'), /solo por enlaces ofuscados/)
})

test('llms lists legal documents separately and leaves out utilities and other noindex pages', () => {
  const noindex = { extra: '<meta name="robots" content="noindex">' }
  const pages = [
    parse('/'), parse('/privacidad/', noindex), parse('/aviso-legal/', noindex), parse('/en/privacy/', noindex),
    parse('/gracias/', noindex), parse('/en/search/', noindex), parse('/404'), parse('/mapa/'), parse('/admin/ajustes/'), parse('/blog/mapa/'),
    parse('/privacidad-antigua/', { ...noindex, canonical: `${ORIGIN}/privacidad/` })
  ]
  const result = llms(pages, ORIGIN, { legalPaths: ['/en/privacy/', '/privacidad-antigua/'] })
  const [main, legal] = result.split('## Legales')
  assert.doesNotMatch(main!, /privacidad|aviso-legal|privacy|gracias|search|404|admin|example\.com\/mapa/)
  assert.match(main!, /\/blog\/mapa\//)
  assert.deepEqual(legal!.match(/https:\/\/example\.com[^)]+/g), [
    `${ORIGIN}/aviso-legal/`, `${ORIGIN}/en/privacy/`, `${ORIGIN}/privacidad/`
  ])
  assert.doesNotMatch(sitemap(pages, ORIGIN), /privacidad|aviso-legal|privacy/)
})

test('the auditor distinguishes normal links to noindex pages from encoded links and local fragments', () => {
  const hidden = `<button role="link" data-solea-link="${encodeLink('/privacidad/')}">Privacidad</button>`
  const pages = [
    parse('/', { body: `<h1>Inicio</h1><a href="/privacidad/">Privacidad</a>${hidden}` }),
    parse('/privacidad/', { extra: NOINDEX, body: '<h1 id="a">Privacidad</h1><a href="/privacidad/#a">Volver arriba</a><a href="?pagina=2">Ver otra sección</a><a href="https://otro.example/" rel="nofollow">Fuera</a>' })
  ]
  const { issues } = audit(pages, { origin: ORIGIN, assetExists: () => false })
  assert.deepEqual(issues.filter(issue => ['noindex-link', 'nofollow'].includes(issue.code)).map(({ page, code, target }) => [page, code, target]), [
    ['/', 'noindex-link', '/privacidad/'], ['/privacidad/', 'nofollow', 'https://otro.example/']
  ])
  assert.deepEqual(pages[0]!.obfuscatedLinks, ['/privacidad/'])
})

test('llms includes only external organization profiles from the home structured data', () => {
  const pages = [parse('/', {
    extra: `<script type="application/ld+json">${JSON.stringify(schema.graph(
      schema.organization({ name: 'Soleá', url: ORIGIN, sameAs: ['https://social.example/solea', 'https://social.example/solea', ORIGIN + '/equipo/', 'javascript:alert(1)'] }),
      { '@type': 'Person', name: 'Author', sameAs: 'https://social.example/author' }
    ))}</script>`
  })]
  const text = llms(pages, ORIGIN)
  assert.match(text, /## Perfiles sociales\n\n- \[social.example\]\(https:\/\/social.example\/solea\)/)
  assert.equal(text.match(/social.example\/solea/g)?.length, 1)
  assert.doesNotMatch(text, /javascript:|equipo|author/)
})

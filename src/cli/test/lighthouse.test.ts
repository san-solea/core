import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { lighthouse, median, pageSpeed, readReport } from '../lighthouse.ts'
import type { Report } from '../lighthouse.ts'
import type { Project } from '../project.ts'

let clock = 0
const sample = (performance = 1, { crawlable = 1, title = 1, lcp = 1000 } = {}): Report => ({
  fetchTime: `t${++clock}`,
  categories: {
    performance: { score: performance, auditRefs: [] },
    accessibility: { score: 1, auditRefs: [] },
    'best-practices': { score: 1, auditRefs: [] },
    seo: { score: crawlable ? 1 : 0.69, auditRefs: [{ id: 'is-crawlable', weight: 4 }, { id: 'document-title', weight: 1 }, { id: 'canonical', weight: 1 }, { id: 'structured-data', weight: 0 }] }
  },
  audits: {
    'is-crawlable': { score: crawlable }, 'document-title': { score: title }, canonical: { score: 1 }, 'structured-data': { score: null },
    'largest-contentful-paint': { score: 1, numericValue: lcp }, 'total-blocking-time': { score: 1, numericValue: 12.4 }, 'cumulative-layout-shift': { score: 1, numericValue: 0.0123 }
  }
})

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
const failure = (status: number, message: string): Response => json({ error: { code: status, message } }, status)
const unreachable = (): Response => failure(400, 'Lighthouse returned error: FAILED_DOCUMENT_REQUEST. (Details: net::ERR_CONNECTION_FAILED)')

describe('readReport', () => {
  it('leaves is-crawlable out of SEO only when the page is noindex', () => {
    assert.equal(readReport(sample(1, { crawlable: 0 })).scores.seo, 69)
    assert.equal(readReport(sample(1, { crawlable: 0 }), true).scores.seo, 100)
    assert.equal(readReport(sample(1, { crawlable: 0, title: 0 }), true).scores.seo, 50)
  })

  it('a page that could not be scored is an error, never a pass', () => {
    const report = sample()
    report.categories.performance.score = null
    assert.throws(() => readReport(report), /performance/)
    const broken = sample(1, { crawlable: 0 })
    broken.audits.canonical.score = null
    assert.throws(() => readReport(broken, true), /seo/)
    assert.throws(() => readReport({ ...sample(), runtimeError: { code: 'NO_FCP' } }), /NO_FCP/)
  })

  it('the median of an even number of runs is the worse one', () => {
    assert.equal(median([97, 80, 99]), 97)
    assert.equal(median([99, 80]), 80)
    assert.equal(median([1000, 6000], 'high'), 6000)
    assert.equal(median([1, 3, 2], 'high'), 2)
  })
})

describe('pageSpeed', () => {
  const calls: Array<{ url: URL, key: string | null }> = []
  const api = (...responses: Array<() => Response>) => (async (url: string, init: RequestInit) => {
    calls.push({ url: new URL(url), key: new Headers(init.headers).get('x-goog-api-key') })
    return responses[Math.min(calls.length, responses.length) - 1]()
  }) as unknown as typeof fetch
  beforeEach(() => { calls.length = 0 })

  it('asks for mobile, keeps the key out of the URL and never asks twice for the same one', async () => {
    const fetch = api(() => json({ lighthouseResult: sample() }))
    await pageSpeed('https://a.es/x?y=1', { key: 'secreta', fetch })
    await pageSpeed('https://a.es/x?y=1', { key: 'secreta', fetch, desktop: true })
    const [first, second] = calls.map(({ url }) => new URL(url.searchParams.get('url')!))
    assert.deepEqual(calls.map(({ url }) => url.searchParams.get('strategy')), ['mobile', 'desktop'])
    assert.deepEqual(calls[0].url.searchParams.getAll('category'), ['PERFORMANCE', 'ACCESSIBILITY', 'BEST_PRACTICES', 'SEO'])
    assert.equal(calls[0].key, 'secreta')
    assert.ok(!calls[0].url.href.includes('secreta'))
    assert.notEqual(first.hash, second.hash)
    assert.equal(first.href.replace(first.hash, ''), 'https://a.es/x?y=1')
  })

  it('retries what may pass, gives up with null if Google cannot open the page', async () => {
    assert.ok(await pageSpeed('https://a.es/', { key: 'k', delay: 1, fetch: api(() => failure(500, 'Something went wrong'), unreachable, () => json({ lighthouseResult: sample() })) }))
    assert.equal(calls.length, 3)
    calls.length = 0
    assert.equal(await pageSpeed('https://a.es/', { key: 'k', delay: 1, fetch: api(unreachable) }), null)
    assert.equal(calls.length, 3)
  })

  it('a wrong key or an exhausted quota is an error, not a local measure', async () => {
    await assert.rejects(pageSpeed('https://a.es/', { key: 'k', delay: 1, fetch: api(() => failure(400, 'API key not valid.')) }), /HTTP 400.*API key not valid/)
    assert.equal(calls.length, 1)
    await assert.rejects(pageSpeed('https://a.es/', { key: 'k', delay: 1, fetch: api(() => failure(429, 'Quota exceeded')) }), /HTTP 429.*Quota/)
    calls.length = 0
    await assert.rejects(pageSpeed('https://a.es/', { key: 'sec\nreta', delay: 1, fetch: api(unreachable) }), (error: Error) => /formato/.test(error.message) && !/reta/.test(error.message))
    assert.equal(calls.length, 0)
  })
})

describe('solea lighthouse', () => {
  const root = mkdtempSync(join(tmpdir(), 'solea-lh-'))
  const project = { root, site: 'https://a.es/' } as Project
  let output = ''
  let google: () => Response
  const localRuns = (): string[] => readFileSync(join(root, 'runs'), 'utf8').split('\n').filter(Boolean)

  beforeEach(() => {
    output = ''
    for (const method of ['log', 'warn', 'error'] as const) mock.method(console, method, (line: string) => { output += line + '\n' })
    mock.method(globalThis, 'fetch', async (url: string | URL) => String(url).startsWith('https://www.googleapis.com/') ? google() : new Response('<head></head>'))
    const bin = join(root, 'node_modules', '.bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(root, 'report.json'), JSON.stringify(sample(0.97)))
    writeFileSync(join(root, 'runs'), '')
    writeFileSync(join(bin, 'lighthouse'), '#!/bin/sh\necho "$@" >> runs\ncat report.json\n')
    chmodSync(join(bin, 'lighthouse'), 0o755)
  })
  afterEach(() => { mock.restoreAll() })
  it('gives the median of three runs in Google, with its metrics', async () => {
    const scores = [0.99, 0.6, 0.96]
    google = () => json({ lighthouseResult: sample(scores.shift(), { lcp: 1000 + scores.length * 500 }) })
    assert.equal(await lighthouse(project, { urls: ['/'], key: 'k' }), true)
    assert.match(output, /PageSpeed móvil · performance 96 \(60-99\) · .*seo 100 · LCP 1\.5 s · TBT 12 ms · CLS 0\.012/)
    assert.doesNotMatch(output, /Aviso/)
    assert.equal(localRuns().length, 0)
  })

  it('fails below the minimum and refuses copies of the same run', async () => {
    google = () => json({ lighthouseResult: sample(0.94) })
    assert.equal(await lighthouse(project, { urls: ['/'], key: 'k' }), false)
    const copy = sample()
    google = () => json({ lighthouseResult: copy })
    await assert.rejects(lighthouse(project, { urls: ['/'], key: 'k' }), /repetido/)
  })

  it('a public page that Google cannot open does not pass with a local score', async () => {
    mock.method(globalThis, 'setTimeout', (retry: () => void) => setImmediate(retry))
    const responses = [unreachable, unreachable, unreachable]
    google = () => (responses.shift() ?? unreachable)()
    assert.equal(await lighthouse(project, { urls: ['/'], key: 'k' }), false)
    assert.match(output, /Google no puede abrir/)
    assert.match(output, /local móvil · performance 97/)
    // Nor are bad runs already given by Google thrown away.
    responses.push(() => json({ lighthouseResult: sample(0.6) }))
    await assert.rejects(lighthouse(project, { urls: ['/'], key: 'k' }), /a mitad/)
  })

  it('without a key, or on localhost, measures here with the defaults and says so', async () => {
    google = () => { throw new Error('no debe llamar a Google') }
    assert.equal(await lighthouse(project, { urls: ['/'], key: '' }), true)
    assert.match(output, /local móvil · performance 97/)
    assert.match(output, /no son las de Google.*PAGESPEED_API_KEY/)
    assert.ok(output.includes('https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fa.es%2F&form_factor=mobile'))
    output = ''
    assert.equal(localRuns().length, 3)
    assert.doesNotMatch(localRuns().join(), /throttl|preset|config/)
    assert.equal(await lighthouse(project, { urls: ['http://localhost:4321/'], key: 'k', runs: 1 }), true)
    assert.equal(localRuns().length, 4)
    assert.equal(await lighthouse(project, { urls: ['http://localhost:4321/'], key: '', runs: 1 }), true)
    assert.doesNotMatch(output, /pagespeed\.web\.dev/)
  })

  it('rejects counts and minimums that would let anything pass', async () => {
    await assert.rejects(lighthouse(project, { urls: ['/'], runs: 0 }), /--runs/)
    await assert.rejects(lighthouse(project, { urls: ['/'], minimum: Number('x') }), /--min/)
    rmSync(root, { recursive: true, force: true })
  })
})

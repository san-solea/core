import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { matchesCondition } from '../client/conditions.ts'
import { decodeEmail, encodeEmail, mailtoHref } from '../client/email.ts'
import { messagesFor } from '../client/messages.ts'
import { isDefinitive, isExpired } from '../client/pending.ts'

describe('client helpers', () => {
  test('protected email: round trip, international addresses, never in clear', () => {
    for (const address of ['hola@ejemplo.com', 'juan.pérez@ñandú.es']) {
      const encoded = encodeEmail(address)
      assert.equal(decodeEmail(encoded), address)
      assert.ok(!encoded.includes('@') && !encoded.includes(address.split('@')[1]))
    }
    assert.equal(mailtoHref('hola@ejemplo.com'), 'mailto:hola@ejemplo.com')
    assert.equal(mailtoHref('a?b#c%d@x.es'), 'mailto:a%3Fb%23c%25d@x.es')
  })

  test('conditions: OR of AND groups, braces optional, empty never matches', () => {
    const has = (...names: string[]) => (name: string) => names.includes(name)
    assert.equal(matchesCondition('{a} && {b}', has('a', 'b')), true)
    assert.equal(matchesCondition('{a} && {b}', has('a')), false)
    assert.equal(matchesCondition('a && b || c', has('c')), true)
    assert.equal(matchesCondition('', has('a')), false)
    assert.equal(matchesCondition(undefined, has('a')), false)
  })

  test('conditions: a value of its own', () => {
    const fields: Record<string, string> = { tipo: 'Encargo', dia: '2027-01-04' }
    const has = (name: string, value?: string) => value === undefined ? Boolean(fields[name]) : fields[name] === value
    assert.equal(matchesCondition('{tipo} = Encargo', has), true)
    assert.equal(matchesCondition("{tipo} == 'Encargo' && {dia}", has), true)
    assert.equal(matchesCondition('{tipo}=Duda', has), false)
    assert.equal(matchesCondition('{tipo} = Duda || {dia}', has), true)
  })

  test('messages follow the form language with overrides and an English fallback', () => {
    assert.equal(messagesFor('es-ES').send, 'Enviar')
    assert.equal(messagesFor('fr-CA').send, 'Envoyer')
    assert.equal(messagesFor('pt').send, 'Send')
    assert.equal(messagesFor('es', { send: 'Mandar' }).send, 'Mandar')
  })

  test('pending copies: definitive rejections and old copies are dropped', () => {
    assert.deepEqual([400, 403, 404, 409, 413, 422].map(status => isDefinitive(status, 'application/json; charset=utf-8')), [true, true, true, true, true, true])
    assert.deepEqual([200, 408, 429, 500, 503].map(status => isDefinitive(status, 'application/json')), [false, false, false, false, false])
    // A 404 from a mirror without the /api/* proxy keeps the copy.
    assert.deepEqual([isDefinitive(404, 'text/html; charset=UTF-8'), isDefinitive(404, null), isDefinitive(404, 'application/problem+json')], [false, false, false])
    const now = Date.UTC(2026, 11, 16)
    const item = (createdAt: unknown) => ({ submissionId: 'a', action: '/api/forms/submit', body: 'x=1', createdAt }) as never
    assert.equal(isExpired(item(now - 60000), now), false)
    assert.equal(isExpired(item(now - 8 * 24 * 3600000), now), true)
    assert.equal(isExpired(item(undefined), now), true)
  })
})

describe('tracking', () => {
  test('contact links and their labels', async () => {
    const { contactLink } = await import('../client/contact.ts')
    assert.deepEqual(contactLink('tel:+34600540974'), { type: 'phone', label: '34600540974' })
    assert.deepEqual(contactLink('https://wa.me/34600540974?text=hola'), { type: 'whatsapp', label: '34600540974' })
    assert.deepEqual(contactLink('mailto:a@b.es?subject=x'), { type: 'email_send', label: 'a@b.es' })
    assert.equal(contactLink('https://www.google.com/maps/search/?api=1&query=x')?.type, 'address')
    assert.equal(contactLink('https://maps.app.goo.gl/abc')?.type, 'address')
    assert.equal(contactLink('/contacto/'), null)
  })

  test('event names follow Google rules; none silences', async () => {
    const { eventName } = await import('../client/contact.ts')
    assert.equal(eventName(undefined), 'contact')
    assert.equal(eventName(''), 'contact')
    assert.equal(eventName('cita'), 'cita')
    assert.equal(eventName('none'), '')
    assert.equal(eventName('ga_x'), '')
    assert.equal(eventName('1bad'), '')
  })
})

describe('tracking in the page', () => {
  // The few DOM methods `track.ts` uses: the tests run in workerd, without a document.
  class Node {
    dataset: Record<string, string>
    attrs: Record<string, string>
    parentElement: Node | null
    textContent = ''
    constructor (attrs: Record<string, string>, parentElement: Node | null = null) {
      this.attrs = attrs
      this.parentElement = parentElement
      this.dataset = 'data-track' in attrs ? { track: attrs['data-track']! } : {}
    }
    getAttribute (name: string) { return this.attrs[name] ?? null }
    closest (selector: string): Node | null {
      const names = selector.split(',').map(item => /\[([\w-]+)\]/.exec(item)![1]!)
      return names.some(name => name in this.attrs) ? this : this.parentElement?.closest(selector) ?? null
    }
  }

  test('`none` silences a container, unless something inside has its own name', async () => {
    const page = new EventTarget()
    const sent: string[] = []
    Object.assign(globalThis, { document: page, window: {} })
    try {
      page.addEventListener('sansolea:track', event => { const { name, type } = (event as CustomEvent).detail; sent.push(`${name}/${type}`) })
      // By name: this project of TypeScript has no DOM types.
      const file = '../client/track.ts'
      const { initTracking } = await import(file) as { initTracking: () => void }
      initTracking()
      const click = (target: Node) => { const event = new Event('click'); Object.defineProperty(event, 'target', { value: target }); page.dispatchEvent(event) }
      const share = new Node({ 'data-track': 'none' })
      click(new Node({ href: 'https://wa.me/34600000000' }, share))
      click(new Node({}, new Node({ href: 'mailto:a@b.es' }, share)))
      assert.deepEqual(sent, [])
      click(new Node({ href: 'https://wa.me/34600000000' }))
      click(new Node({ href: 'tel:+34600000000', 'data-track': 'cita' }, share))
      click(new Node({ href: '/contacto/' }))
      assert.deepEqual(sent, ['contact/whatsapp', 'cita/phone'])
      // A form put aside as possible spam is not a contact.
      sent.length = 0
      const answer = (status: string) => { const event = new CustomEvent('sansolea:form-sent', { detail: { id: 'f', receipt: { status } } }); Object.defineProperty(event, 'target', { value: new Node({}) }); page.dispatchEvent(event) }
      answer('review')
      answer('accepted')
      assert.deepEqual(sent, ['contact/form'])
    } finally {
      Reflect.deleteProperty(globalThis, 'document')
      Reflect.deleteProperty(globalThis, 'window')
    }
  })
})

describe('phone numbers', () => {
  test('digits count, not characters; usual separators are fine', async () => {
    const { isPhone } = await import('../client/phone.ts')
    for (const ok of ['600 540 974', '+34 600-54-09-74', '(868) 12.34.56', '0034600540974']) assert.ok(isPhone(ok), ok)
    for (const bad of ['12', '1 2 3 4 5', '+34 12', 'seis cero cero', '600540974600540974', '600540974 ext 3']) assert.ok(!isPhone(bad), bad)
  })

  test('the country code goes only with a national number', async () => {
    const { withPrefix } = await import('../client/phone.ts')
    assert.equal(withPrefix(' 600 540 974', '+34'), '+34 600 540 974')
    assert.equal(withPrefix('+49 30 123456', '+34'), '+49 30 123456')
    assert.equal(withPrefix('0049 30 123456', '34'), '0049 30 123456')
    assert.equal(withPrefix('600540974', undefined), '600540974')
    assert.equal(withPrefix('', '+34'), '')
  })
})

test('every language has every text', async () => {
  const { messages } = await import('../client/messages.ts')
  const keys = Object.keys(messages.es!).sort()
  for (const [lang, labels] of Object.entries(messages)) {
    assert.deepEqual(Object.keys(labels).sort(), keys, lang)
    assert.ok(['fileSize', 'filesSize', 'fileCount'].every(key => labels[key as 'fileSize'].includes('{s}')), lang)
  }
})

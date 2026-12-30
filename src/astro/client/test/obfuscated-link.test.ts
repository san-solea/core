import { describe, expect, it, vi } from 'vitest'
import { encodeLink } from '../../link-target.ts'
import { initObfuscatedLinks } from '../obfuscated-link.ts'
import { contactLink } from '../contact.ts'
import { initTracking } from '../track.ts'

const baseURI = 'https://example.com/blog/'

function linkOnPage (href = '../política/?a=1&b=2#datos', blank = false) {
  const open = vi.fn()
  const assign = vi.fn()
  class TestClick extends Event {
    button = 0
    ctrlKey: boolean
    metaKey: boolean
    constructor (type: string, init: MouseEventInit) {
      super(type, init)
      this.ctrlKey = init.ctrlKey ?? false
      this.metaKey = init.metaKey ?? false
    }
  }
  const document = Object.assign(new EventTarget(), {
    baseURI, defaultView: { open, location: { assign }, MouseEvent: TestClick, CustomEvent }
  })
  initObfuscatedLinks(document as unknown as Document)
  const link = {
    dataset: { soleaLink: encodeLink(href), soleaTarget: blank ? '_blank' : undefined },
    closest: () => link,
    getAttribute: () => null,
    dispatchEvent (event: Event) {
      Object.defineProperty(event, 'target', { value: link })
      return document.dispatchEvent(event)
    }
  }
  const child = { closest: () => link }
  const dispatch = (type: string, init: object, target = type === 'keydown' ? link : child) => {
    const event = new Event(type, { cancelable: true })
    Object.defineProperty(event, 'target', { value: target })
    Object.assign(event, init)
    document.dispatchEvent(event)
    return event
  }
  return { document, open, assign, dispatch, child }
}

describe('obfuscated link activation', () => {
  const url = 'https://example.com/pol%C3%ADtica/?a=1&b=2#datos'

  it.each([['click', { button: 0 }], ['keydown', { key: 'Enter' }]] as const)('navigates in place on %s', (type, options) => {
    const { assign, open, dispatch } = linkOnPage()
    expect(dispatch(type, options).defaultPrevented).toBe(true)
    expect(assign).toHaveBeenCalledWith(url)
    expect(open).not.toHaveBeenCalled()
  })

  it.each([
    ['click', { button: 0, ctrlKey: true }], ['click', { button: 0, metaKey: true }],
    ['auxclick', { button: 1 }], ['keydown', { key: 'Enter', ctrlKey: true }]
  ] as const)('opens a new tab without an opener on %s with modifiers %j', (type, options) => {
    const { assign, open, dispatch } = linkOnPage()
    expect(dispatch(type, options).defaultPrevented).toBe(true)
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener')
    expect(assign).not.toHaveBeenCalled()
  })

  it('can open privacy in a new tab with an ordinary click', () => {
    const { assign, open, dispatch } = linkOnPage('/privacidad/', true)
    dispatch('click', { button: 0 })
    expect(open).toHaveBeenCalledWith('https://example.com/privacidad/', '_blank', 'noopener')
    expect(assign).not.toHaveBeenCalled()
  })

  it('ignores context clicks, Space and Enter from a nested element', () => {
    const { assign, open, dispatch, child } = linkOnPage()
    expect(dispatch('auxclick', { button: 2 }).defaultPrevented).toBe(false)
    expect(dispatch('keydown', { key: 'Enter', repeat: true }).defaultPrevented).toBe(true)
    expect(dispatch('keydown', { key: ' ' }).defaultPrevented).toBe(false)
    expect(dispatch('keydown', { key: 'Enter' }, child).defaultPrevented).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })

  it('rejects javascript and other non-web protocols after decoding', () => {
    for (const href of [' java\nsCript:alert(1)', 'data:text/html,test', 'mailto:a@example.com', '']) {
      const { assign, open, dispatch } = linkOnPage(href)
      expect(dispatch('click', { button: 0, ctrlKey: true }).defaultPrevented).toBe(true)
      expect(open).not.toHaveBeenCalled()
      expect(assign).not.toHaveBeenCalled()
    }
  })
})

it('measures left click, middle click and Enter on an obfuscated Maps link as contact events', () => {
  const url = 'https://maps.app.goo.gl/solea-ci'
  const { document, dispatch } = linkOnPage(url, true)
  const detail = vi.fn()
  document.addEventListener('sansolea:track', event => detail((event as CustomEvent).detail))
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', {})
  try {
    const gtag = vi.fn()
    vi.stubGlobal('window', { gtag })
    initTracking(true)
    dispatch('click', { button: 0 })
    dispatch('keydown', { key: 'Enter' })
    dispatch('auxclick', { button: 1 })
    dispatch('auxclick', { button: 2 })
    expect(detail.mock.calls).toEqual([
      [{ name: 'contact', type: 'address', label: url, id: '' }],
      [{ name: 'contact', type: 'address', label: url, id: '' }],
      [{ name: 'contact', type: 'address', label: url, id: '' }]
    ])
    expect(gtag.mock.calls.map(([, name]) => name)).toEqual(['contact', 'contact', 'contact'])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('does not count the WhatsApp and Telegram share URLs as contact events', () => {
  expect(contactLink('https://wa.me/?text=share')).toBeNull()
  expect(contactLink('https://t.me/share/url?url=https://example.com')).toBeNull()
  expect(contactLink('https://t.me/solea_ci?text=Hola')).toEqual({ type: 'telegram', label: 'solea_ci' })
})

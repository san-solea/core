import { decodeLink, resolveLink } from '../link-target.ts'

export const OBFUSCATED_LINK = 'button[role="link"][data-solea-link],span[role="link"][data-solea-link]'

export function initObfuscatedLinks (document: Document): void {
  const linkFrom = (event: Event): HTMLElement | null | undefined =>
    (event.target as Element | null)?.closest?.<HTMLElement>(OBFUSCATED_LINK)

  const activate = (link: HTMLElement, event: MouseEvent, middle = false): void => {
    const view = document.defaultView
    if (!view) return
    const href = decodeLink(link.dataset.soleaLink ?? '')
    const url = href === undefined ? undefined : resolveLink(href, document.baseURI)
    event.preventDefault()
    if (!url) return
    if (middle) link.dispatchEvent(new view.CustomEvent('sansolea:link-auxclick', { bubbles: true }))
    if (middle || event.ctrlKey || event.metaKey || link.dataset.soleaTarget === '_blank') {
      view.open(url.href, '_blank', 'noopener')
    } else {
      view.location.assign(url.href)
    }
  }

  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0) return
    const link = linkFrom(event)
    if (link) activate(link, event)
  })
  document.addEventListener('auxclick', event => {
    if (event.defaultPrevented || event.button !== 1) return
    const link = linkFrom(event)
    if (link) activate(link, event, true)
  })
  document.addEventListener('mousedown', event => {
    // Suppress the browser's middle-button autoscroll over a span.
    if (event.button === 1 && linkFrom(event)) event.preventDefault()
  })
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Enter') return
    const link = linkFrom(event)
    const view = document.defaultView
    if (!link || event.target !== link || !view) return
    event.preventDefault()
    if (event.repeat) return
    link.dispatchEvent(new view.MouseEvent('click', {
      bubbles: true, cancelable: true, ctrlKey: event.ctrlKey, metaKey: event.metaKey
    }))
  })
}

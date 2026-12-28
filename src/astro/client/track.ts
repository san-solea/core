import { decodeLink, resolveLink } from '../link-target.ts'
import { OBFUSCATED_LINK } from './obfuscated-link.ts'
import { contactLink, eventName } from './contact.ts'

// Contact events for analytics: call, WhatsApp, email and map links, elements
// with `data-track`, and sent forms. Each one is dispatched as `sansolea:track`
// on document (any analytics system can listen) and, when GA4 is on the page,
// sent with gtag. `data-track="name"` sets the event name (default `contact`);
// `data-track="none"` silences an element and everything inside it that has no `data-track` of its own.
// Anything else (a button that copies the address, for example) can call `track()`.
export interface TrackDetail {
  name: string
  // Closest ancestor with an id (the page section).
  id: string
  type: string
  label: string
}

export function track (detail: TrackDetail) {
  document.dispatchEvent(new CustomEvent<TrackDetail>('sansolea:track', { detail }))
  const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag
  if (typeof gtag === 'function') gtag('event', detail.name, { id: detail.id, type: detail.type, label: detail.label })
}

const sectionId = (element: Element | null) => element?.closest('[id]')?.id ?? ''
const silenced = (element: Element) => element.closest<HTMLElement>('[data-track]')?.dataset.track === 'none'
let initialized = false

export function initTracking () {
  if (initialized) return
  initialized = true
  document.addEventListener('click', event => {
    const target = (event.target as Element | null)?.closest?.<HTMLElement>(`a[href],[data-track],${OBFUSCATED_LINK}`)
    if (!target || silenced(target)) return
    const custom = target.dataset.track
    const encoded = target.dataset.soleaLink
    const decoded = encoded === undefined ? undefined : decodeLink(encoded)
    const hidden = decoded === undefined ? undefined : resolveLink(decoded, document.baseURI)
    const link = contactLink(target.getAttribute('href') ?? hidden?.href ?? '')
    if (!link && custom === undefined) return
    const name = eventName(custom)
    if (!name) return
    track({ name, id: sectionId(target.parentElement), type: link?.type ?? 'custom', label: link?.label ?? (target.textContent ?? '').trim().slice(0, 100) })
  })
  document.addEventListener('sansolea:form-sent', event => {
    const form = event.target as HTMLFormElement
    // Put aside as possible spam: not a contact until a person says so.
    const detail = (event as CustomEvent<{ id?: string, receipt?: { status?: string } }>).detail
    if (silenced(form) || detail?.receipt?.status === 'review') return
    const name = eventName(form.dataset.track)
    if (name) track({ name, id: sectionId(form.parentElement), type: 'form', label: detail?.id ?? '' })
  })
}

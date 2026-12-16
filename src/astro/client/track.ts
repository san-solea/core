import { contactLink, eventName } from './contact.ts'

// Contact events for analytics: call, WhatsApp, email and map links, elements
// with `data-track`, and sent forms. Each one is dispatched as `sansolea:track`
// on document (any analytics system can listen) and, when GA4 is on the page,
// sent with gtag. `data-track="name"` sets the event name (default `contact`);
// `data-track="none"` silences an element.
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
let initialized = false

export function initTracking () {
  if (initialized) return
  initialized = true
  document.addEventListener('click', event => {
    const target = (event.target as Element | null)?.closest?.<HTMLElement>('a[href],[data-track]')
    if (!target) return
    const custom = target.dataset.track
    const link = contactLink(target.getAttribute('href') ?? '')
    if (!link && custom === undefined) return
    const name = eventName(custom)
    if (!name) return
    track({ name, id: sectionId(target.parentElement), type: link?.type ?? 'custom', label: link?.label ?? (target.textContent ?? '').trim().slice(0, 100) })
  })
  document.addEventListener('sansolea:form-sent', event => {
    const form = event.target as HTMLFormElement
    const name = eventName(form.dataset.track)
    if (name) track({ name, id: sectionId(form.parentElement), type: 'form', label: (event as CustomEvent<{ id?: string }>).detail?.id ?? '' })
  })
}

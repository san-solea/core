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

function sendToGoogle ({ name, id, type, label }: TrackDetail) {
  const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag
  if (typeof gtag === 'function') gtag('event', name, { id, type, label })
}

export function track (detail: TrackDetail) {
  document.dispatchEvent(new CustomEvent<TrackDetail>('sansolea:track', { detail }))
  sendToGoogle(detail)
}

const direct = new Set(['phone', 'whatsapp', 'telegram', 'email_send'])
const sectionId = (element: Element | null) => element?.closest('[id]')?.id ?? ''
const silenced = (element: Element) => element.closest<HTMLElement>('[data-track]')?.dataset.track === 'none'
let initialized = false

export function initTracking (leadContact = false) {
  if (initialized) return
  initialized = true
  const linkActivated = (event: Event) => {
    const target = (event.target as Element | null)?.closest?.<HTMLElement>(`a[href],[data-track],${OBFUSCATED_LINK}`)
    if (!target || silenced(target)) return
    const custom = target.dataset.track
    const encoded = target.dataset.soleaLink
    const decoded = encoded === undefined ? undefined : decodeLink(encoded)
    const hidden = decoded === undefined ? undefined : resolveLink(decoded, document.baseURI)
    const href = target.getAttribute('href') ?? hidden?.href ?? ''
    const link = contactLink(href)
    if (!link && custom === undefined) return
    const name = eventName(custom)
    if (!name) return
    const id = sectionId(target.parentElement)
    const type = link?.type ?? 'custom'
    track({ name, id, type, label: link?.label ?? (target.textContent ?? '').trim().slice(0, 100) })
    const choice = target.dataset.leadContact
    const booking = type === 'custom' && choice === 'true' && !/^https:\/\/goo\.gl\/maps(?:[/?#]|$)/i.test(href)
    const directLink = direct.has(type) && (type !== 'telegram' || /^https:\/\/t\.me\/[a-z0-9_]+\/?(?:[?#]|$)/i.test(href))
    if (leadContact && name === 'contact' && choice !== 'false' && (booking || directLink)) {
      const alias = target.dataset.leadLabel
      // Avoid copying phone numbers, addresses or the text of WhatsApp messages into a new event.
      const label = alias && /^[a-z][a-z0-9_-]{0,59}$/i.test(alias) ? alias : booking ? 'booking' : type
      sendToGoogle({ name: 'lead_contact', id, type, label })
    }
  }
  document.addEventListener('click', linkActivated)
  if (leadContact) document.addEventListener('sansolea:link-auxclick', linkActivated)
  document.addEventListener('sansolea:form-sent', event => {
    const form = event.target as HTMLFormElement
    // Put aside as possible spam: not a contact until a person says so.
    const detail = (event as CustomEvent<{ id?: string, receipt?: { status?: string } }>).detail
    if (silenced(form) || detail?.receipt?.status === 'review') return
    const name = eventName(form.dataset.track)
    if (!name) return
    const id = sectionId(form.parentElement)
    const label = detail?.id ?? ''
    track({ name, id, type: 'form', label })
    if (leadContact && name === 'contact' && label && form.dataset.leadContact === 'true' && detail?.receipt?.status === 'accepted') {
      sendToGoogle({ name: 'lead_contact', id, type: 'form', label })
    }
  })
}

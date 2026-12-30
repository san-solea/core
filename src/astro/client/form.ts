import { matchesCondition, saysSomething } from './conditions.ts'
import { compressImage } from './images.ts'
import type { Messages } from './messages.ts'
import { isPhone, withPrefix } from './phone.ts'
import { isDefinitive, isPersisted, removePending, retryPending, savePending } from './pending.ts'
import type { Receipt } from './pending.ts'

const SUBMISSION_FIELD = '_submission_id'
const initialized = new WeakSet<HTMLFormElement>()
let listening = false
const filesOf = new WeakMap<HTMLInputElement, File[]>()

const randomId = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`
const megabytes = (bytes: number) => String(Math.round(bytes / 1024 / 1024))
const text = (template: string, value: string | number) => template.replace('{s}', String(value))

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

function textOf (value: string) {
  const element = document.createElement('span')
  element.textContent = value
  return element.innerHTML
}

// Items hidden by `data-show-if` neither count for validation nor travel.
const active = (control: Control) => !control.disabled && !control.closest('[hidden]')

// With `value`, that one and no other.
function hasValue (form: HTMLFormElement, name: string, value?: string): boolean {
  return [...form.elements].some(element => {
    const control = element as Control
    if (control.name !== name || !active(control)) return false
    if (value !== undefined && control instanceof HTMLSelectElement) return [...control.selectedOptions].some(option => option.value === value)
    if (value !== undefined && control.value !== value) return false
    if (control instanceof HTMLInputElement) {
      if (control.type === 'radio' || control.type === 'checkbox') return control.checked
      if (control.type === 'file') return Boolean(filesOf.get(control)?.length)
    }
    return Boolean(control.value)
  })
}

function refresh (form: HTMLFormElement) {
  form.querySelectorAll<HTMLElement>('[data-show-if]').forEach(item => {
    item.hidden = !matchesCondition(item.dataset.showIf, (name, value) => hasValue(form, name, value))
  })
  form.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(input => {
    const output = input.parentElement?.querySelector('output')
    if (output) output.value = input.value
  })
}

function renderFiles (input: HTMLInputElement, labels: Messages) {
  const list = input.closest('[data-field]')?.querySelector<HTMLElement>('[data-files]')
  if (!list) return
  list.replaceChildren(...(filesOf.get(input) || []).map((file, index) => {
    const item = document.createElement('li')
    const name = document.createElement('span')
    name.textContent = `${file.name} (${(file.size / 1000000).toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: 2 })} MB)`
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = labels.remove
    remove.addEventListener('click', () => {
      filesOf.get(input)?.splice(index, 1)
      renderFiles(input, labels)
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    item.append(name, ' ', remove)
    return item
  }))
}

interface Check { valid: boolean, errors: string[] }

function validate (form: HTMLFormElement, labels: Messages): Check {
  const errors: string[] = []
  const fail = (message: string, control?: Element | null, name?: string) => {
    errors.push(name ? `${message}: <strong>${textOf(name)}</strong>` : message)
    control?.closest('[data-field]')?.setAttribute('data-invalid', '')
  }
  form.querySelectorAll('[data-invalid]').forEach(item => item.removeAttribute('data-invalid'))
  // A group of options is called by its question, not by its first option.
  const nameOf = (control: Element) => control.closest('[data-field]')?.querySelector('legend, label')?.textContent?.replace(/\s*\*$/, '').trim() || (control as Control).name

  const reported = new Set<string>()
  form.querySelectorAll<Control>('[data-required], [data-req-if]').forEach(control => {
    if (!active(control) || reported.has(control.name)) return
    const required = control.hasAttribute('data-required') || matchesCondition(control.dataset.reqIf, (name, value) => hasValue(form, name, value))
    if (required && !hasValue(form, control.name)) {
      reported.add(control.name)
      fail(labels.required, control, nameOf(control))
    }
  })
  const oneOf = JSON.parse(form.dataset.oneOf || 'null') as { fields: string[], text: string } | null
  if (oneOf) {
    const group = ([...form.elements] as Control[]).filter(control => oneOf.fields.includes(control.name))
    const filled = (control: Control) => {
      if (!active(control)) return false
      if (control instanceof HTMLInputElement) {
        if (control.type === 'checkbox') return control.checked
        if (control.type === 'file') return Boolean(filesOf.get(control)?.length)
        if (control.type === 'radio' && !control.checked) return false
      }
      return saysSomething(control.type, control.value)
    }
    if (!group.some(filled)) {
      errors.push(textOf(oneOf.text))
      group.forEach(control => control.closest('[data-field]')?.setAttribute('data-invalid', ''))
    }
  }
  form.querySelectorAll<HTMLInputElement>('input[type="email"]').forEach(input => {
    if (active(input) && input.value && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/.test(input.value)) fail(labels.email, input, nameOf(input))
  })
  form.querySelectorAll<HTMLInputElement>('input[type="tel"]').forEach(input => {
    if (active(input) && input.value && !isPhone(input.value)) fail(labels.phone, input, nameOf(input))
  })

  const fileMax = Number(form.dataset.fileMax)
  const filesMax = Number(form.dataset.filesMax)
  let total = 0
  form.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach(input => {
    if (!active(input)) return
    const files = filesOf.get(input) || []
    total += files.reduce((sum, file) => sum + file.size, 0)
    if (files.some(file => file.size > fileMax)) fail(text(labels.fileSize, megabytes(fileMax)), input, nameOf(input))
    const max = Number(input.dataset.max) || 1
    if (files.length > max) fail(text(labels.fileCount, max), input, nameOf(input))
  })
  if (total > filesMax) fail(text(labels.filesSize, megabytes(filesMax)))

  const consent = form.querySelector<HTMLInputElement>('input[data-consent]')
  if (consent && !consent.checked) fail(labels.consentRequired, consent)
  return { valid: !errors.length, errors }
}

// Entries in document order; checkboxes always travel (✅ / ❌) like in SanSoul,
// files travel as raw uploads and are referenced by index (see `upload`).
function collect (form: HTMLFormElement): Array<[string, string | File]> {
  const entries: Array<[string, string | File]> = []
  for (const element of form.elements) {
    const control = element as Control
    if (!control.name || !active(control) || control.hasAttribute('data-consent')) continue
    if (control instanceof HTMLInputElement) {
      if (control.type === 'checkbox') entries.push([control.name, control.checked ? '✅' : '❌'])
      else if (control.type === 'radio') { if (control.checked) entries.push([control.name, control.value]) }
      else if (control.type === 'file') {
        const files = filesOf.get(control) || []
        if (files.length) files.forEach(file => entries.push([control.name, file]))
        else entries.push([control.name, ''])
      } else if (control.type === 'tel') entries.push([control.name, withPrefix(control.value, control.dataset.prefix)])
      else if (control.type !== 'submit' && control.type !== 'button') entries.push([control.name, control.value])
    } else if (control instanceof HTMLSelectElement && control.multiple) {
      [...control.selectedOptions].forEach(option => entries.push([control.name, option.value]))
    } else entries.push([control.name, control.value])
  }
  return entries
}

// The server answered, but not with a receipt.
class HttpError extends Error {
  status: number
  constructor (status: number, code?: string) {
    super(code || `HTTP status ${status}`)
    this.status = status
  }
}

// What the visitor can do about it; codes and browser texts stay in the event.
function advice (error: unknown, labels: Messages, saved: boolean): string {
  if (!(error instanceof HttpError)) return saved ? labels.offline : labels.network
  if (error.status === 429) return labels.busy
  return error.status === 413 || error.status === 415 ? labels.fileRejected : labels.retry
}

async function upload (entries: Array<[string, string | File]>, action: string, signal: AbortSignal): Promise<FormData> {
  const body = new FormData()
  const lookup = (name: string) => entries.find(([key]) => key === name)?.[1] as string
  const query = { submission: lookup(SUBMISSION_FIELD), page: lookup('_page'), form: lookup('_form') }
  let index = 0
  for (const [name, value] of entries) {
    if (!(value instanceof File)) { body.append(name, value); continue }
    const digest = await crypto.subtle.digest('SHA-256', await value.arrayBuffer())
    const sha256 = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    const response = await fetch(`${action.replace(/submit$/, 'upload')}?${new URLSearchParams({ ...query, field: name, index: String(index) })}`, {
      method: 'POST',
      body: value,
      signal,
      headers: { 'Content-Type': value.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(value.name), 'X-File-Sha256': sha256 }
    })
    // 409: an earlier attempt already committed; the submit returns its receipt.
    if (!response.ok && response.status !== 409) throw new HttpError(response.status, (await response.json().catch(() => ({})) as Receipt).error)
    body.append(name, String(index++))
  }
  return body
}

function setState (form: HTMLFormElement, state: 'idle' | 'sending' | 'ok' | 'error', html = '') {
  form.dataset.state = state
  const status = form.querySelector<HTMLElement>('[data-status]')
  if (!status) return
  status.hidden = !html
  status.innerHTML = html
}

function announce (form: HTMLFormElement, type: 'form-sent' | 'form-error', detail: object) {
  form.dispatchEvent(new CustomEvent(`sansolea:${type}`, { bubbles: true, detail: { id: form.dataset.form, ...detail } }))
}

async function submit (form: HTMLFormElement, labels: Messages) {
  if (form.dataset.state === 'sending') return
  const check = validate(form, labels)
  if (!check.valid) {
    setState(form, 'error', `<ul>${check.errors.map(error => `<li>${error}</li>`).join('')}</ul>`)
    announce(form, 'form-error', { errors: check.errors })
    return
  }
  const action = form.getAttribute('action') || '/api/forms/submit'
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (button) button.disabled = true
  setState(form, 'sending', `${labels.sending}…`)

  let id = form.querySelector<HTMLInputElement>(`[name="${SUBMISSION_FIELD}"]`)
  if (!id) {
    id = Object.assign(document.createElement('input'), { type: 'hidden', name: SUBMISSION_FIELD, value: randomId() })
    form.append(id)
  }
  let submissionId = id.value
  const entries = collect(form)
  const fileBytes = entries.reduce((sum, [, value]) => sum + (value instanceof File ? value.size : 0), 0)
  const save = (): boolean => !fileBytes && savePending({ submissionId, action, createdAt: Date.now(), body: new URLSearchParams(entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string')).toString() })
  let saved = save()

  const controller = new AbortController()
  // Uploads get extra time: ~100 KB/s on a slow connection.
  const timeout = setTimeout(() => controller.abort(), 60000 + Math.round(fileBytes / 100))
  try {
    const post = async (retried: boolean): Promise<Response> => {
      const response = await fetch(action, { method: 'POST', body: await upload(entries, action, controller.signal), signal: controller.signal })
      // The same id with different content: send the current content once as new.
      if (response.status === 409 && !retried) {
        removePending(submissionId)
        submissionId = randomId()
        id.value = submissionId
        entries.forEach(entry => { if (entry[0] === SUBMISSION_FIELD) entry[1] = submissionId })
        saved = save()
        return post(true)
      }
      return response
    }
    const response = await post(false)
    const data: Receipt = await response.json().catch(() => ({}))
    // A rejection that will not change (invalid field, unknown form) is not retried later.
    if (!response.ok && isDefinitive(response.status, response.headers.get('content-type'))) removePending(submissionId)
    if (!response.ok || !isPersisted(data, submissionId)) throw new HttpError(response.status, data.error || data.message)
    removePending(submissionId)
    id.remove()
    form.reset()
    form.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach(input => { filesOf.delete(input); renderFiles(input, labels) })
    refresh(form)
    setState(form, 'ok', labels.ok)
    announce(form, 'form-sent', { receipt: data })
  } catch (error) {
    setState(form, 'error', `${labels.wrong}<br>${textOf(advice(error, labels, saved))}`)
    announce(form, 'form-error', { errors: [(error as Error).message] })
  } finally {
    clearTimeout(timeout)
    if (button) button.disabled = false
  }
}

export function initForms (root: ParentNode = document) {
  void retryPending()
  if (!listening) addEventListener('online', () => void retryPending())
  listening = true
  root.querySelectorAll<HTMLFormElement>('form[data-sansolea-form]').forEach(form => {
    if (initialized.has(form)) return
    initialized.add(form)
    // The browser's own validation is only for when this script does not run.
    form.noValidate = true
    const labels = JSON.parse(form.dataset.messages || '{}') as Messages
    form.addEventListener('submit', event => {
      event.preventDefault()
      void submit(form, labels)
    })
    form.addEventListener('change', () => refresh(form))
    form.addEventListener('input', () => refresh(form))
    form.addEventListener('reset', () => queueMicrotask(() => refresh(form)))
    form.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach(input => {
      input.addEventListener('change', async () => {
        const added = await Promise.all([...(input.files || [])].map(compressImage))
        input.value = ''
        if (!added.length) return
        filesOf.set(input, [...(filesOf.get(input) || []), ...added])
        renderFiles(input, labels)
        refresh(form)
      })
    })
    refresh(form)
  })
}

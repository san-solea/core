// Text-only submissions keep a local copy until the Worker confirms a durable
// receipt; the next page load retries the ones that never did.
const PREFIX = 'sansolea.form.pending'

export interface Pending {
  submissionId: string
  action: string
  body: string
}

export interface Receipt {
  result?: string
  persisted?: boolean
  submissionId?: string
  status?: string
  message?: string
  error?: string
}

export const isPersisted = (data: Receipt | null | undefined, submissionId: string) =>
  data?.result === 'success' && data.persisted === true && Boolean(data.submissionId) &&
  (data.submissionId === submissionId || data.status === 'review')

export function savePending (item: Pending): boolean {
  try {
    localStorage.setItem(`${PREFIX}.${item.submissionId}`, JSON.stringify(item))
    return true
  } catch {
    return false
  }
}

export function removePending (submissionId: string) {
  try { localStorage.removeItem(`${PREFIX}.${submissionId}`) } catch {}
}

function listPending (): Pending[] {
  const items: Pending[] = []
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(`${PREFIX}.`)) continue
      try {
        const item = JSON.parse(localStorage.getItem(key) || 'null')
        if (item?.submissionId && item.action && item.body) items.push(item)
      } catch {}
    }
  } catch {}
  return items
}

let retrying = false
export async function retryPending () {
  if (retrying) return
  retrying = true
  try {
    for (const item of listPending()) {
      try {
        const response = await fetch(item.action, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: item.body,
          signal: AbortSignal.timeout(30000)
        })
        if (response.ok && isPersisted(await response.json(), item.submissionId)) removePending(item.submissionId)
      } catch {}
    }
  } finally {
    retrying = false
  }
}

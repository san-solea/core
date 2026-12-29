// Text-only submissions keep a local copy until the Worker confirms a durable
// receipt; the next page load retries the ones that never did, for a week at most.
const PREFIX = 'sansolea.form.pending'
const MAX_AGE = 7 * 24 * 60 * 60 * 1000

export interface Pending {
  submissionId: string
  action: string
  body: string
  createdAt: number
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

// 4xx other than timeout / rate limit: the same request will be rejected again.
// The Worker always answers JSON: any other 4xx comes from something in front of
// it (a mirror published without the /api/* proxy) and the copy is kept, so the
// submission is recovered once that is fixed.
export const isDefinitive = (status: number, type: string | null) =>
  status >= 400 && status < 500 && status !== 408 && status !== 429 && /^application\/json\b/i.test(type || '')

// Copies without a valid date (older format) count as expired.
export const isExpired = (item: Pending, now: number) => !(item.createdAt > now - MAX_AGE)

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
      if (isExpired(item, Date.now())) { removePending(item.submissionId); continue }
      try {
        const response = await fetch(item.action, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: item.body,
          signal: AbortSignal.timeout(30000)
        })
        if (response.ok ? isPersisted(await response.json(), item.submissionId) : isDefinitive(response.status, response.headers.get('content-type'))) removePending(item.submissionId)
      } catch {}
    }
  } finally {
    retrying = false
  }
}

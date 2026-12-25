import { messagesOf } from './rules.ts'
import type { CmsRule, Lang } from './rules.ts'

// Registers in Sveltia the rules that stop saving. In Sveltia a validator that throws blocks the
// entry, so nothing gets out of `messagesOf`; and without `registerValidator` the CMS is the same
// as before, with the notices after publishing.

interface Validation { data?: Record<string, any>, locale?: string, collection?: string, file?: string }
interface SveltiaCms { registerValidator?: (options: { collection?: string, file?: string, validate: (entry: Validation) => Record<string, string> | undefined }) => void }

export function registerValidators (CMS: SveltiaCms | undefined, rules: CmsRule[], lang: Lang): number {
  if (typeof CMS?.registerValidator !== 'function' || !Array.isArray(rules)) return 0
  let count = 0
  for (const rule of rules) {
    if (typeof rule?.check !== 'function' || rule.warn || (rule.file && !rule.collection)) continue
    try {
      CMS.registerValidator({
        ...(rule.collection ? { collection: rule.collection } : {}),
        ...(rule.file ? { file: rule.file } : {}),
        validate (entry) {
          if (!entry?.data) return undefined
          const errors = messagesOf(rule, { data: entry.data, collection: entry.collection ?? rule.collection ?? '', file: entry.file, locale: entry.locale ?? '_default', lang })
          return Object.keys(errors).length ? errors : undefined
        }
      })
      count++
    } catch (error) {
      console.error('sansolea: a rule is left out of the CMS', error)
    }
  }
  return count
}

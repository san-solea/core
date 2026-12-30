// The manifest is generated from the rendered Hugo forms (scripts/build-manifest.js)
// and bundled with the project Worker. It is the only source of delivery policy:
// visitor input selects a form, never its recipients, texts or account.
import type { FieldSpec, FieldType, FormSpec, Manifest } from '../types.ts'

export const MANIFEST_VERSION = 1
export const FIELD_TYPES: readonly FieldType[] = Object.freeze(['text', 'email', 'tel', 'number', 'date', 'time', 'range', 'area', 'select', 'radio', 'checkbox', 'file', 'geo', 'hidden'])
const EMAIL = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}\.[^\s@<>,;"]{2,63}$/

// `*` as the page: the form id alone selects the spec, wherever it is rendered
// (Astro projects: ids are unique across the site; the page is still stored).
export const ANY_PAGE = '*'

export function formKey (page: string, id: string): string {
  return `${page}#${id}`
}

// `hidden` and `range` always travel with a value: the rule would never apply. Without the script
// nobody sees a field with `showIf`, so they could not fill it in either.
export const canBeOneOf = ({ type, showIf }: Pick<FieldSpec, 'type' | 'showIf'>): boolean => type !== 'hidden' && type !== 'range' && !showIf

// Checks untrusted JSON: every property is read as `any` on purpose.
function validSpec (spec: any): spec is FormSpec {
  if (!spec || typeof spec !== 'object') return false
  if (typeof spec.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(spec.id)) return false
  if (typeof spec.lang !== 'string' || typeof spec.subject !== 'string' || /[\r\n]/.test(spec.subject)) return false
  if (!Array.isArray(spec.to) || !spec.to.length || !spec.to.every((address: unknown) => typeof address === 'string' && EMAIL.test(address))) return false
  if (typeof spec.account !== 'string') return false
  if (spec.title !== undefined && (typeof spec.title !== 'string' || /[\r\n]/.test(spec.title))) return false
  if (spec.confirm !== null && (typeof spec.confirm !== 'object' || typeof spec.confirm.subject !== 'string' || /[\r\n]/.test(spec.confirm.subject))) return false
  if (!Array.isArray(spec.fields)) return false
  // Optional server-side enrichment (createFormsWorker `enrichers`): the hidden
  // field it reads must be one of the form's own fields.
  if (spec.enrich !== undefined && (typeof spec.enrich !== 'object' || spec.enrich === null || typeof spec.enrich.type !== 'string' ||
    !/^[a-z_]{1,40}$/.test(spec.enrich.type) || !spec.fields.some((field: any) => field?.name === spec.enrich.cart && field.type === 'hidden'))) return false
  if (spec.requireOneOf !== undefined) {
    const { fields, text } = spec.requireOneOf ?? {}
    if (!Array.isArray(fields) || new Set(fields).size < 2 || !fields.every((name: unknown) => spec.fields.some((field: any) => field?.name === name && canBeOneOf(field))) || typeof text !== 'string' || !text.trim() || text.length > 500) return false
  }
  const condition = (value: unknown) => value === undefined || (typeof value === 'string' && value.length <= 500)
  return spec.fields.every((field: any) => field && typeof field.name === 'string' && field.name && FIELD_TYPES.includes(field.type) &&
    (field.required === undefined || typeof field.required === 'boolean') && condition(field.showIf) && condition(field.reqIf))
}

export function validateManifest (manifest: any): Manifest {
  if (!manifest || manifest.version !== MANIFEST_VERSION || typeof manifest.forms !== 'object' || typeof manifest.specs !== 'object') {
    throw new Error('forms_manifest_invalid')
  }
  // Drive folder name (Forms/<project>/<form>): plain label, never a path.
  if (manifest.project !== undefined && (typeof manifest.project !== 'string' || /[/\\\r\n]/.test(manifest.project) || manifest.project.length > 120)) {
    throw new Error('forms_manifest_invalid_project')
  }
  // GitHub repository of the CMS: the panel admits people with push access.
  if (manifest.repo !== undefined && manifest.repo !== '' && (typeof manifest.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(manifest.repo))) {
    throw new Error('forms_manifest_invalid_repo')
  }
  // Public site origins (baseURL) accepted besides the Worker's own origin.
  if (manifest.origins !== undefined && (!Array.isArray(manifest.origins) || !manifest.origins.every((origin: unknown) => typeof origin === 'string' && /^https?:\/\/[^/\s]+$/.test(origin)))) {
    throw new Error('forms_manifest_invalid_origins')
  }
  if (manifest.publish !== undefined) {
    const { notify, maintenance, branch } = manifest.publish ?? {}
    const addresses = (list: unknown) => list === undefined || (Array.isArray(list) && list.every((address: unknown) => typeof address === 'string' && EMAIL.test(address)))
    if (!manifest.publish || !addresses(notify) || !addresses(maintenance) || (branch !== undefined && (typeof branch !== 'string' || !/^[\w./-]{1,200}$/.test(branch)))) {
      throw new Error('forms_manifest_invalid_publish')
    }
  }
  if (manifest.access !== undefined) {
    const { branch, paths, extensions } = manifest.access ?? {}
    const texts = (list: unknown): list is string[] => Array.isArray(list) && list.every(item => typeof item === 'string' && item && !item.startsWith('/'))
    if (typeof branch !== 'string' || !/^[\w./-]{1,200}$/.test(branch) || !texts(paths) || !texts(extensions)) throw new Error('forms_manifest_invalid_access')
    if (!manifest.repo) throw new Error('forms_manifest_access_without_repo')
  }
  if (manifest.links !== undefined && (!Array.isArray(manifest.links) || !manifest.links.every((link: any) => typeof link?.label === 'string' && link.label.trim() && typeof link.url === 'string' && /^https:\/\/[^\s]+$/.test(link.url)))) {
    throw new Error('forms_manifest_invalid_links')
  }
  for (const [key, ref] of Object.entries<string>(manifest.forms)) {
    if (!validSpec(manifest.specs[ref])) throw new Error(`forms_manifest_invalid_spec:${key}`)
  }
  return manifest
}

export function findSpec (manifest: Manifest, page: unknown, id: unknown): FormSpec | null {
  if (typeof page !== 'string' || typeof id !== 'string') return null
  const key = [formKey(page, id), formKey(ANY_PAGE, id)].find(candidate => Object.hasOwn(manifest.forms, candidate))
  const ref = key ? manifest.forms[key] : null
  return ref && Object.hasOwn(manifest.specs, ref) ? manifest.specs[ref] : null
}

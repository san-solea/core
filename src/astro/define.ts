import { MANIFEST_VERSION, ANY_PAGE, formKey, validateManifest } from '../server/forms/manifest.ts'
import type { AccessSpec, ConfirmSpec, FieldSpec, FieldType, FormSpec, Manifest, PublishSpec } from '../server/types.ts'

// A field as the project declares it: the first part is what the server
// validates; the rest only feeds the `<Form>` component and never reaches the Worker.
// `geo` (SanSoul's map picker) has no `<Form>` control yet.
export interface FormField extends Omit<FieldSpec, 'type'> {
  type: Exclude<FieldType, 'geo'>
  label?: string
  // In a select, the text of its first option, the empty one.
  placeholder?: string
  // select / radio choices; a text is both value and label.
  options?: Array<string | { value: string, label: string }>
  // hidden fields: fixed value; checkbox: label of the single box is `label`.
  value?: string
  // tel: country code added to a national number when it is sent (`+34`). A project with a
  // country selector writes the chosen code in the control's `data-prefix`.
  prefix?: string
  // Extra HTML attributes of the control (`min`, `step`, `autocomplete`, ...).
  attrs?: Record<string, string>
}

export interface FormDefinition extends Omit<FormSpec, 'account' | 'confirm' | 'fields'> {
  account?: string
  confirm?: ConfirmSpec | null
  fields: FormField[]
}

export interface SiteDefinition {
  // Public host without protocol (`example.com`); used in mail links.
  site: string
  project?: string
  repo?: string
  origins?: string[]
  // Who is told when a change saved in the CMS is not published (docs/cms.md).
  publish?: PublishSpec
  // Google or a code by mail to enter /admin/, besides GitHub (docs/cms.md, «Entrar sin GitHub»).
  access?: boolean
  forms: FormDefinition[]
}

// Identity helpers: they only type the project's `src/forms.ts`.
export function defineForm<const T extends FormDefinition> (form: T): T {
  return form
}

export function defineSite (site: SiteDefinition): SiteDefinition {
  return site
}

// Builds the manifest the Worker enforces. Recipients, account and confirmation
// live only here; `validateManifest` makes a bad definition break the build.
// `access`: what the CMS configuration lets write, worked out by the integration.
export function buildManifest (definition: SiteDefinition, access: AccessSpec | null = null): Manifest {
  const forms: Record<string, string> = {}
  const specs: Record<string, FormSpec> = {}
  for (const form of definition.forms) {
    if (Object.hasOwn(specs, form.id)) throw new Error(`forms_duplicate_id:${form.id}`)
    const { fields, account, confirm, ...rest } = form
    const geo = fields.find(field => (field.type as FieldType) === 'geo')
    if (geo) throw new Error(`forms_field_unsupported:${form.id}#${geo.name}`)
    specs[form.id] = {
      ...rest,
      account: account ?? '',
      confirm: confirm ?? null,
      // Server-side rules only; labels, options and attributes stay in the component.
      fields: fields.map(({ name, type, max, accept, required, showIf, reqIf }) =>
        Object.fromEntries(Object.entries({ name, type, max, accept, required, showIf, reqIf }).filter(([, value]) => value !== undefined)) as unknown as FieldSpec)
    }
    forms[formKey(ANY_PAGE, form.id)] = form.id
  }
  const { site, project, repo, origins, publish } = definition
  if (definition.access && !access) throw new Error('sansolea: `access` necesita public/admin/config.yml con backend de GitHub y carpetas concretas en `folder`, `file` y `media_folder`, y ninguna colección en MDX o HTML (docs/cms.md)')
  return validateManifest({
    version: MANIFEST_VERSION,
    site,
    ...(project === undefined ? {} : { project }),
    ...(repo === undefined ? {} : { repo }),
    ...(origins === undefined ? {} : { origins }),
    ...(publish === undefined ? {} : { publish }),
    ...(definition.access ? { access: access! } : {}),
    forms,
    specs
  })
}

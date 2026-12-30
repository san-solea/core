import { MANIFEST_VERSION, ANY_PAGE, canBeOneOf, formKey, validateManifest } from '../server/forms/manifest.ts'
import { conditionTerms } from './client/conditions.ts'
import { messagesFor } from './client/messages.ts'
import type { AccessSpec, ConfirmSpec, FieldSpec, FieldType, FormSpec, Manifest, PanelLink, PublishSpec } from '../server/types.ts'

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

export interface FormDefinition extends Omit<FormSpec, 'account' | 'confirm' | 'fields' | 'requireOneOf'> {
  account?: string
  confirm?: ConfirmSpec | null
  fields: FormField[]
  leadContact?: boolean
  // Names of fields of which at least one must be filled in (phone or email), and what the
  // visitor reads when none is, with and without JavaScript.
  requireOneOf?: string[]
  requireOneOfText?: string
}

// What the help of /admin/ adds to what it works out by itself (docs/cms.md, «Ayuda»).
export interface PanelSpec {
  // Name on the sign-in page. Without it, `nombre` or `name` of `site` in src/site.ts; if none, the domain.
  name?: string
  // Whom to ask: an address, or an `https:` or `tel:` link. Public: it is seen before signing in.
  contact?: string
  // Video about the panel. Public too.
  video?: string
  // Dashboards, shared sheets. Only for whoever has the whole panel, after signing in.
  links?: PanelLink[]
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
  panel?: PanelSpec
  forms: FormDefinition[]
}

// Identity helpers: they only type the project's `src/forms.ts`.
export function defineForm<const T extends FormDefinition> (form: T): T {
  return form
}

export function defineSite (site: SiteDefinition): SiteDefinition {
  return site
}

// The rule as the browser and the Worker apply it: without a text of its own, the one of the language with the labels.
export function oneOfRule ({ lang, fields, requireOneOf, requireOneOfText }: FormDefinition, template = messagesFor(lang).oneOf): FormSpec['requireOneOf'] {
  if (!requireOneOf) return undefined
  const labels = requireOneOf.map(name => fields.find(field => field.name === name)?.label ?? name)
  return { fields: requireOneOf, text: requireOneOfText ?? template.replace('{s}', () => labels.join(', ')) }
}

// Builds the manifest the Worker enforces. Recipients, account and confirmation
// live only here; `validateManifest` makes a bad definition break the build.
// `access`: what the CMS configuration lets write, worked out by the integration.
export function buildManifest (definition: SiteDefinition, access: AccessSpec | null = null): Manifest {
  const forms: Record<string, string> = {}
  const specs: Record<string, FormSpec> = {}
  for (const form of definition.forms) {
    if (Object.hasOwn(specs, form.id)) throw new Error(`forms_duplicate_id:${form.id}`)
    const { fields, account, confirm, requireOneOf, requireOneOfText, leadContact, ...rest } = form
    const geo = fields.find(field => (field.type as FieldType) === 'geo')
    if (geo) throw new Error(`forms_field_unsupported:${form.id}#${geo.name}`)
    const invalid = requireOneOf?.find(name => !fields.some(field => field.name === name && canBeOneOf(field)))
    if (invalid !== undefined) throw new Error(`forms_one_of_invalid_field:${form.id}#${invalid}`)
    for (const field of fields) for (const rule of ['showIf', 'reqIf'] as const) for (const { name, value } of conditionTerms(field[rule]).flat()) {
      if (!field[rule]) continue
      const where = `sansolea: formulario «${form.id}», campo «${field.name}»: \`${rule}\``
      const other = fields.find(item => item.name === name)
      if (!other) throw new Error(`${where} mira el campo «${name}», que no existe. Se escribe \`{campo}\` o \`{campo} = valor\` (docs/formularios.md)`)
      const options = other.options?.map(option => typeof option === 'string' ? option : option.value)
      if (value !== undefined && options && !options.includes(value)) throw new Error(`${where} pide que «${name}» sea «${value}», y sus opciones son: ${options.join(', ')}`)
    }
    if (requireOneOfText !== undefined && !requireOneOf) throw new Error(`forms_one_of_missing_fields:${form.id}`)
    const oneOf = oneOfRule(form)
    specs[form.id] = {
      ...rest,
      account: account ?? '',
      confirm: confirm ?? null,
      ...(oneOf ? { requireOneOf: oneOf } : {}),
      // Server-side rules only; labels, options and attributes stay in the component.
      fields: fields.map(({ name, type, max, accept, required, showIf, reqIf }) =>
        Object.fromEntries(Object.entries({ name, type, max, accept, required, showIf, reqIf }).filter(([, value]) => value !== undefined)) as unknown as FieldSpec)
    }
    forms[formKey(ANY_PAGE, form.id)] = form.id
  }
  const { site, project, repo, origins, publish, panel } = definition
  if (panel?.contact !== undefined && !/^([^\s@:/]+@[^\s@]+\.[^\s@]+|https:\/\/\S+|tel:\+?[\d\s-]+)$/.test(panel.contact)) throw new Error('sansolea: `panel.contact` es un correo o un enlace `https:` o `tel:` (docs/cms.md)')
  if (panel?.video !== undefined && !/^https:\/\/\S+$/.test(panel.video)) throw new Error('sansolea: `panel.video` es un enlace `https:` (docs/cms.md)')
  if (definition.access && !access) throw new Error('sansolea: `access` necesita public/admin/config.yml con backend de GitHub y carpetas concretas en `folder`, `file` y `media_folder`, y ninguna colección en MDX o HTML (docs/cms.md). Sin nada que editar, quita `collections`')
  return validateManifest({
    version: MANIFEST_VERSION,
    site,
    ...(project === undefined ? {} : { project }),
    ...(repo === undefined ? {} : { repo }),
    ...(origins === undefined ? {} : { origins }),
    ...(publish === undefined ? {} : { publish }),
    ...(definition.access ? { access: access! } : {}),
    ...(panel?.links?.length ? { links: panel.links } : {}),
    forms,
    specs
  })
}

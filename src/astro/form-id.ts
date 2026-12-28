const mounted = new WeakMap<Request, Map<string, number>>()

// Prefix of the element ids of a form. The same form can be mounted twice in a page (hero and
// footer): without its own prefix, the labels of the second would lead to the fields of the first.
// The first keeps the plain id, which sites use in their styles and links.
export function formPrefix (request: Request, form: string): string {
  const forms = mounted.get(request) ?? new Map<string, number>()
  const count = (forms.get(form) ?? 0) + 1
  mounted.set(request, forms.set(form, count))
  return count === 1 ? form : `${form}:${count}`
}

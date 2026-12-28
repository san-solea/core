const mounted = new WeakMap<Request, number>()

// The colon keeps the id clear of the field ids (`form-field`), and the count, of the same
// form mounted twice in a page: the label of the second would tick the first.
export function consentId (request: Request, form: string): string {
  const count = (mounted.get(request) ?? 0) + 1
  mounted.set(request, count)
  return `${form}:consent-${count}`
}

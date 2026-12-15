// OR groups (`||`) contain AND terms (`&&`); braces around a name are optional.
export function matchesCondition (expression: string | undefined, hasValue: (name: string) => boolean): boolean {
  return String(expression || '').split('||').some(group => {
    const terms = group.split('&&').map(term => term.trim().replace(/^\{(.*)\}$/, '$1'))
    return terms.every(term => term !== '' && hasValue(term))
  })
}

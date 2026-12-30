// A field of `requireOneOf` counts when it says something: neither spaces nor a phone without digits do.
export function saysSomething (type: string, value: string): boolean {
  return type === 'tel' ? /\d/.test(value) : value.trim() !== ''
}

export interface Term { name: string, value?: string }

// OR groups (`||`) of AND terms (`&&`). `{field}`: it has a value; `{field} = Encargo`: that value.
// Braces around a name alone are optional.
export function conditionTerms (expression: string | undefined): Term[][] {
  return String(expression || '').split('||').map(group => group.split('&&').map(part => {
    const term = part.trim()
    const [, name, value] = /^\{([^{}]+)\}\s*==?\s*(.+)$/.exec(term) ?? []
    return name ? { name: name.trim(), value: value!.replace(/^(['"])(.*)\1$/, '$2') } : { name: term.replace(/^\{(.*)\}$/, '$1') }
  }))
}

export function matchesCondition (expression: string | undefined, hasValue: (name: string, value?: string) => boolean): boolean {
  return conditionTerms(expression).some(terms => terms.every(({ name, value }) => name !== '' && hasValue(name, value)))
}

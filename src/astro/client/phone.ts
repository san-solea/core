// Phone numbers as people type them (no DOM: tested in Node).

// Spaces, dots, hyphens, slashes and brackets are fine; what counts is the digits.
export function isPhone (value: string): boolean {
  const digits = value.replace(/\D/g, '').length
  return /^\s*\+?[\d\s().\/-]+$/.test(value) && digits >= 6 && digits <= 15
}

// The country code travels only with a national number: `+34 …` and `0034 …` stay as typed.
export function withPrefix (value: string, prefix: string | undefined): string {
  const number = value.trim()
  const code = (prefix ?? '').replace(/\D/g, '')
  return !number || !code || /^(\+|00)/.test(number) ? value : `+${code} ${number}`
}

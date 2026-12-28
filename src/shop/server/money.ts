// No `Intl` in the Worker: building its formatters costs several milliseconds of CPU on a cold start, and the
// Free plan gives 10 for the whole request.
const SYMBOLS: Record<string, string> = { eur: '€', usd: '$', gbp: '£' }

export function formatMoney (minor: number, currency: string, minorUnit: number, language: string): string {
  const digits = String(Math.abs(minor)).padStart(minorUnit + 1, '0')
  const whole = digits.slice(0, digits.length - minorUnit)
  const fraction = minorUnit ? digits.slice(-minorUnit) : ''
  const comma = language !== 'en'
  const separator = language === 'fr' ? '\u202f' : comma ? '.' : ','
  // Spanish groups from five digits: 1234,56 and 12.345,67.
  const grouped = language !== 'es' || whole.length > 4 ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator) : whole
  const number = fraction ? `${grouped}${comma ? ',' : '.'}${fraction}` : grouped
  const symbol = Object.hasOwn(SYMBOLS, currency) ? SYMBOLS[currency] : ''
  const sign = minor < 0 ? '-' : ''
  if (comma || !symbol) return `${sign}${number}\u00a0${symbol || currency.toUpperCase()}`
  return `${sign}${symbol}${number}`
}

// Plain number for a spreadsheet: 1234.50.
export function decimal (minor: number, minorUnit: number): string {
  const digits = String(Math.abs(minor)).padStart(minorUnit + 1, '0')
  return `${minor < 0 ? '-' : ''}${digits.slice(0, digits.length - minorUnit)}${minorUnit ? `.${digits.slice(-minorUnit)}` : ''}`
}

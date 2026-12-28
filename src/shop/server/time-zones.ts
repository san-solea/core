// Time zones with fixed rules, because `Intl` costs too much CPU in the Worker. Summer time in Europe: from the
// last Sunday of March to the last one of October, both at 01:00 UTC.
const EU_ZONES: Record<string, number> = {
  'Europe/Madrid': 1,
  'Europe/Paris': 1,
  'Europe/Berlin': 1,
  'Europe/Rome': 1,
  'Europe/Brussels': 1,
  'Europe/Amsterdam': 1,
  'Europe/Lisbon': 0,
  'Atlantic/Canary': 0,
  'Europe/London': 0,
  'Europe/Dublin': 0
}
const FIXED_ZONES: Record<string, number> = { UTC: 0, 'America/Argentina/Buenos_Aires': -3, 'America/Bogota': -5, 'America/Lima': -5, 'America/Mexico_City': -6, 'America/Montevideo': -3 }
export const TIME_ZONES = [...Object.keys(EU_ZONES), ...Object.keys(FIXED_ZONES)]

const lastSunday = (year: number, month: number) => Date.UTC(year, month, 31 - new Date(Date.UTC(year, month, 31)).getUTCDay(), 1)

// When a year starts in one of them, in Unix time. In January nobody has summer time.
export const yearStart = (year: number, timeZone: string): number => Date.UTC(year, 0, 1) / 1000 - (FIXED_ZONES[timeZone] ?? EU_ZONES[timeZone]) * 3600

// Calendar date (YYYY-MM-DD) of a Unix time in one of them.
export function localDate (seconds: number, timeZone: string): string {
  const millis = seconds * 1000
  let offset = FIXED_ZONES[timeZone]
  if (offset === undefined) {
    if (EU_ZONES[timeZone] === undefined) throw new Error('unsupported_time_zone')
    const year = new Date(millis).getUTCFullYear()
    offset = EU_ZONES[timeZone] + (millis >= lastSunday(year, 2) && millis < lastSunday(year, 9) ? 1 : 0)
  }
  return new Date(millis + offset * 3600000).toISOString().slice(0, 10)
}

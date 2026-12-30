// When an entry comes out and when it goes. One definition for the build, which leaves out what is
// not to be seen (astro/schedule.ts), and for the CMS, which says it while editing. Runs in the
// browser: nothing of Node here.
import type { CmsRule, Lang } from './rules.ts'

export interface ScheduleRule {
  // Field with the date it is published on: the entry's own one (`fecha`) or, in pages without a
  // date, one only for this (`publish_on`). Never the date of an event: without it, only `retire` counts.
  publish?: string
  // Field with the date it is taken down on. Always optional for whoever edits.
  retire?: string
  // Optional boolean field of a project that already has drafts.
  draft?: string
  // Address of each entry, only to redirect it once retired: `/blog/{id}/`.
  page?: string
  // Where a retired entry leads: `/blog/`. Without it, its address answers 404.
  redirect?: string
  // Field where whoever edits writes that address for one entry. Empty: `redirect`.
  redirectField?: string
}

export interface Schedule {
  // Of the dates without a zone of their own.
  timeZone: string
  collections: Record<string, ScheduleRule>
}

export interface Times { publish?: number, retire?: number }

export const TIME_ZONE = 'Europe/Madrid'
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)? ?(Z|[+-]\d{2}:?\d{2})?$/
const DAY = 86_400_000

function utcWall (year: number, month: number, day: number, hour: number, minute: number, second: number): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return date.setUTCHours(hour, minute, second)
}

const formats = new Map<string, Intl.DateTimeFormat>()
// What the clocks of the zone say at an instant, as if it were UTC.
function wallOf (at: number, timeZone: string): number {
  let format = formats.get(timeZone)
  if (!format) formats.set(timeZone, format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }))
  const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]))
  return utcWall(part.year!, part.month!, part.day!, part.hour!, part.minute!, part.second!)
}

// A date of an entry → its instant. Without an hour, the day starts at midnight. Null: empty;
// NaN: it cannot be read. When the clocks change, an hour that happens twice is the first one and
// one that does not exist is moved as much as the clocks: 2:30 is 3:30.
export function instantOf (value: unknown, timeZone = TIME_ZONE): number | null {
  if (value instanceof Date) return value.getTime()
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return null
  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '', zone] = DATE.exec(String(value).trim()) ?? []
  if (!year || Number(year) === 0 || !month || Number(month) < 1 || Number(month) > 12) return NaN
  const wall = utcWall(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second))
  const ms = Number(fraction.padEnd(3, '0').slice(0, 3))
  // 31 February would be another day.
  if (new Date(wall).getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return NaN
  if (zone === 'Z') return wall + ms
  if (zone) {
    const hours = Number(zone.slice(1, 3))
    const minutes = Number(zone.slice(-2))
    if (hours > 23 || minutes > 59) return NaN
    return wall + ms - (zone[0] === '-' ? -1 : 1) * (hours * 60 + minutes) * 60_000
  }
  const before = wall - (wallOf(wall - DAY, timeZone) - (wall - DAY))
  const after = wall - (wallOf(wall + DAY, timeZone) - (wall + DAY))
  return (wallOf(before, timeZone) !== wall && wallOf(after, timeZone) === wall ? after : before) + ms
}

export function timesOf (data: Record<string, unknown>, rule: ScheduleRule, timeZone = TIME_ZONE): Times {
  if (rule.draft && data[rule.draft] === true) return {}
  const read = (field?: string) => (field ? instantOf(data[field], timeZone) : null) ?? undefined
  const [publish, retire] = [read(rule.publish), read(rule.retire)]
  return { ...(publish === undefined ? {} : { publish }), ...(retire === undefined ? {} : { retire }) }
}

export type State = 'waiting' | 'live' | 'retired'
export const stateOf = ({ publish, retire }: Times, now: number): State =>
  retire !== undefined && retire <= now ? 'retired' : publish !== undefined && publish > now ? 'waiting' : 'live'

const TEXTS = {
  es: { unreadable: 'No se entiende esta fecha. Elígela otra vez en el calendario.', order: 'Se retiraría antes de publicarse. Cambia una de las dos fechas.', redirect: 'Escribe una dirección de esta web que empiece por «/», o una completa con https://, sin espacios.' },
  en: { unreadable: 'This date cannot be read. Pick it again in the calendar.', order: 'It would be taken down before being published. Change one of the two dates.', redirect: 'Write an address of this site starting with “/”, or a whole one with https://, without spaces.' }
}

export const validTarget = (value: string): boolean =>
  /^(\/(?!\/)|https:\/\/[^/\s])\S*$/.test(value) && !value.includes('\\') && URL.canParse(value, 'https://example.test')

// What would stop the build or do something nobody wants, told in the field before saving.
export const scheduleRules = ({ timeZone, collections }: Schedule): CmsRule[] => Object.entries(collections).map(([collection, rule]) => ({
  collection,
  check ({ data, lang }: { data: Record<string, unknown>, lang: Lang }) {
    const text = TEXTS[lang]
    const { publish, retire } = timesOf(data, rule, timeZone)
    const target = rule.redirectField ? data[rule.redirectField] : undefined
    return {
      ...(Number.isNaN(publish) ? { [rule.publish!]: text.unreadable } : {}),
      ...(Number.isNaN(retire) ? { [rule.retire!]: text.unreadable } : publish !== undefined && retire !== undefined && retire <= publish ? { [rule.retire!]: text.order } : {}),
      ...(typeof target === 'string' && target.trim() && !validTarget(target.trim()) ? { [rule.redirectField!]: text.redirect } : {})
    }
  }
}))

import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-11-24` as `Nov 24`. */
export function shortDay(date: string): string {
  const [, month, day] = date.split('-').map(Number)
  return `${MONTHS[month - 1]} ${day}`
}

/** `2026-11-24` as `Tue`, from the calendar alone, with no clock involved. */
export function weekdayOf(date: string): string {
  return new PlainDate(date).dayShort
}

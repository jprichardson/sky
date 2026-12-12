import { calendarDayStart, calendarLocal, Instant, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

/** Midnight, or the first valid minute when the timezone skips midnight. */
export function startOfCalendarDay(date: string, timezone: string): ZonedDateTime {
  const midnight = Instant.fromEpochMilliseconds(calendarDayStart(date, timezone))
  return new ZonedDateTime(calendarLocal(midnight.toString(), timezone), timezone)
}

/** Start only the current date after downtime. day:start checks the durable stamp under its lock. */
export class CalendarStart {
  private running = false
  startedDay?: string

  constructor(private readonly start: (when: ZonedDateTime) => Promise<void>) {}

  async sample(now: ZonedDateTime) {
    if (this.running || now.date === this.startedDay) return
    this.running = true
    try {
      await this.start(startOfCalendarDay(now.date, now.timezone))
      this.startedDay = now.date
    } finally {
      this.running = false
    }
  }
}

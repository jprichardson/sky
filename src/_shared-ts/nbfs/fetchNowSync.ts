import { DIR_TIME, HEADLESS } from '#config'
import DayDocument from '#shared/models/Day/mod.ts'
import { readDaySync } from '#shared/nbfs/mod.ts'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

// TODO: refactor shared logic between fetchNow and fetchNowSync

export interface FetchNowOptions {
  timeDir?: string
  now?: ZonedDateTime
  headless?: boolean
}

export default function fetchNowSync(options: FetchNowOptions = {}): ZonedDateTime {
  const { timeDir = DIR_TIME, now = new ZonedDateTime() } = options
  if (options.headless ?? HEADLESS) return now.normalize()
  const nowPlainDate = now.plainDateTime.plainDate

  let dayModel: DayDocument | undefined
  let hasStarted = false

  try {
    dayModel = readDaySync(nowPlainDate, timeDir)
    hasStarted = Boolean(dayModel.started)
  } catch (_e) {
    // intentionally empty
  }

  let dayCounter = 0
  const maxDaysToCheck = 365 // Safety limit to prevent infinite loop
  while (!hasStarted && dayCounter < maxDaysToCheck) {
    dayCounter += 1
    const checkDate = nowPlainDate.addDays(-dayCounter)
    try {
      dayModel = readDaySync(checkDate, timeDir)
      hasStarted = Boolean(dayModel.started)
    } catch (_e) {
      // File doesn't exist, continue to previous day
      continue
    }
  }

  // No started day within the walk is no clock at all — an empty notebook, or one with
  // day files nobody has started. Reading the oldest file as "now" would count the whole
  // walk as hours (8769:15) and put the calendar a year ahead.
  if (!dayModel || !hasStarted) throw new Error('Unable to compute the current date / time: no day has been started.')

  // Convert now to the day's timezone (handles DST correctly at the actual instant)
  const nowInDayTz = now.inTimeZone(dayModel.timezone)
  const [nowHours, nowMinutes] = nowInDayTz.time.split(':').map(Number)
  const hours = dayCounter * 24 + nowHours
  const minutes = nowMinutes

  const thisPlainDt = new PlainDateTime(`${hours}:${minutes}`, dayModel.YMD)
  return new ZonedDateTime(thisPlainDt, dayModel.timezone)
}

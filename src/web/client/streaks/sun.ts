/**
 * The sun a day's summary shows when every streak scheduled that day was kept.
 *
 * It is counted from the streaks report each time it is shown. Nothing about it is written to the
 * summary or the day file: how many days in a row depends on other days, and those can still change.
 */

import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { StreakReport } from '../../../service/handler/streaks/types.ts'
import { streaksOn } from './streaksDates.ts'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The days round the sun, the day itself last. */
export const SUN_DAYS = 30

export interface SunDay {
  ymd: string
  /** Streaks scheduled that day */
  scheduled: number
  /** How many of them were kept */
  kept: number
}

export interface StreakSunData {
  /** The last SUN_DAYS days, oldest first, ending with the day itself */
  days: SunDay[]
  /** Streaks scheduled on the day itself; every one of them was kept */
  scheduled: number
  /** Days in a row, ending with this one, that kept every scheduled streak */
  run: number
  /** The last such day before this one, when this one stands alone; null when there was none */
  since: string | null
}

/** True when the day had streaks and kept them all. */
export function sunDayFull(day: SunDay): boolean {
  return day.scheduled > 0 && day.kept === day.scheduled
}

/**
 * The sun for one day, or null when the day missed a streak or had none.
 * A day with nothing scheduled (a weekend, for weekday streaks) neither breaks a run nor adds to it.
 */
export function streakSun(report: StreakReport, ymd: string): StreakSunData | null {
  const done = new Map(report.streaks.map((streak) => [streak, new Set(streak.done)]))
  const count = (date: PlainDate): SunDay => {
    const scheduled = streaksOn(report, date)
    return {
      ymd: date.ymd,
      scheduled: scheduled.length,
      kept: scheduled.filter((streak) => done.get(streak)!.has(date.ymd)).length,
    }
  }
  const day = new PlainDate(ymd)
  const own = count(day)
  if (!sunDayFull(own)) return null

  const first = report.streaks.reduce(
    (earliest, streak) => (streak.start && streak.start < earliest ? streak.start : earliest),
    ymd,
  )
  let run = 1
  let running = true
  let since: string | null = null
  for (let date = day.addDays(-1); date.ymd >= first; date = date.addDays(-1)) {
    const at = count(date)
    if (at.scheduled === 0) continue
    if (running && sunDayFull(at)) {
      run++
    } else if (running) {
      if (run > 1) break
      running = false
    } else if (sunDayFull(at)) {
      since = at.ymd
      break
    }
  }
  return {
    days: Array.from({ length: SUN_DAYS }, (_, index) =>
      index === SUN_DAYS - 1 ? own : count(day.addDays(index - (SUN_DAYS - 1))),
    ),
    scheduled: own.scheduled,
    run,
    since,
  }
}

/** `Nov 23`, with the year only when it is not the year being read about. */
export function shortDate(ymd: string, beside: string): string {
  const date = new PlainDate(ymd)
  const label = `${MONTHS[date.month - 1]} ${date.day}`
  return ymd.slice(0, 4) === beside.slice(0, 4) ? label : `${label}, ${date.year}`
}

export function streakSunTitle(sun: StreakSunData): string {
  return sun.scheduled === 1 ? 'Streak kept' : 'Every streak kept'
}

/** The line under the title: how many streaks, and how long it has held. */
export function streakSunLine(sun: StreakSunData): string {
  const how =
    sun.run > 1
      ? `${sun.run} days in a row`
      : sun.since
        ? `for the first time since ${shortDate(sun.since, sun.days[sun.days.length - 1].ymd)}`
        : 'for the first time'
  if (sun.scheduled === 1) return `${how[0].toUpperCase()}${how.slice(1)}.`
  return `${sun.scheduled === 2 ? 'Both' : `All ${sun.scheduled}`}, ${how}.`
}

/** What one ray stands for, in the words the streak calendars use. */
export function sunDayLabel(day: SunDay): string {
  return `${day.ymd} · ${day.scheduled ? `${day.kept} of ${day.scheduled} kept` : 'Not scheduled'}`
}

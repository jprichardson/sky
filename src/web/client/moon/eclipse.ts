/** A day that kept every streak and left nobody waiting: the moon covers the sun. */

import type { StreakReport } from '../../../service/handler/streaks/types.ts'
import { shortDate, streakSun, type StreakSunData, sunDayFull } from '../streaks/sun.ts'

export interface CoronaRay {
  /** Radians, clockwise from three o'clock */
  angle: number
  /** True for a day that kept every streak */
  full: boolean
  /** How many of that day's streaks were kept, 0 to 1 */
  share: number
}

/** The sun's last thirty days, each in the place its ray has on the sun. A day that kept none casts no ray. */
export function coronaRays(sun: StreakSunData): CoronaRay[] {
  return sun.days.flatMap((day, index) =>
    day.kept
      ? [
          {
            angle: ((-90 + (index + 1) * (360 / sun.days.length)) * Math.PI) / 180,
            full: sunDayFull(day),
            share: day.kept / day.scheduled,
          },
        ]
      : [],
  )
}

/** `earlier` is the days before this one when everyone got an answer. */
export function eclipseLine(report: StreakReport, ymd: string, earlier: readonly string[]): string {
  const last = earlier.findLast((day) => streakSun(report, day) !== null)
  return `Every streak kept, everyone answered. ${last ? `The last was ${shortDate(last, ymd)}.` : 'Your first.'}`
}

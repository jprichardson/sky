import { Tooltip } from '@mantine/core'
import { useMemo, type CSSProperties } from 'react'
import { useStreaksReport } from './streaksData.ts'
import { StreakLink } from './streaksShared.tsx'
import { streakSun, streakSunLine, streakSunTitle, sunDayFull, sunDayLabel } from './sun.ts'
import './StreakSun.css'

const SIZE = 232
const CENTER = SIZE / 2
/** Rays start clear of the disc and reach this far on a day that kept every streak. */
const INNER = 33
const OUTER = 98
const DISC = 21
/** A day that kept some of its streaks stops short of a full ray, however close it came. */
const SHORT = 0.8

const wait = (ms: number) => ({ '--sky-streak-sun-wait': `${ms}ms` }) as CSSProperties

/**
 * A sun on the day's summary when every streak scheduled that day was kept, and nothing at all
 * otherwise. The last thirty days go round it and end at the top with the day itself: a day that
 * kept every streak is a full ray, a day that kept some a short grey one, a day that kept none a dot.
 */
export function StreakSun({ ymd, onNavigate }: { ymd: string; onNavigate: (path: string) => void }) {
  const { report } = useStreaksReport(ymd)
  const sun = useMemo(() => (report ? streakSun(report, ymd) : null), [report, ymd])
  if (!sun) return null

  let lowest = CENTER + DISC
  const days = sun.days.map((day, index) => {
    const angle = ((-90 + (index + 1) * (360 / sun.days.length)) * Math.PI) / 180
    const at = (radius: number) =>
      [CENTER + radius * Math.cos(angle), CENTER + radius * Math.sin(angle)].map((value) => value.toFixed(2)).join(' ')
    const full = sunDayFull(day)
    const reach = full ? OUTER : INNER + (OUTER - INNER) * SHORT * (day.scheduled ? day.kept / day.scheduled : 0)
    if (day.scheduled) lowest = Math.max(lowest, CENTER + Math.max(reach, INNER + 3) * Math.sin(angle))
    return { day, at, full, reach, delay: 120 + index * 18, last: index === sun.days.length - 1 }
  })
  const height = Math.ceil(lowest + 8)
  const fullDays = sun.days.filter(sunDayFull).length

  return (
    <StreakLink
      className="sky-streak-sun"
      href={`/streaks?tab=history&month=${ymd.slice(0, 7)}`}
      onNavigate={onNavigate}
    >
      <span className="sky-streak-sun-art">
        <svg
          viewBox={`0 0 ${SIZE} ${height}`}
          role="img"
          aria-label={`The last ${sun.days.length} days. ${fullDays} kept every streak.`}
        >
          {days.map(({ day, at, full, reach, delay, last }) =>
            !day.scheduled ? null : day.kept ? (
              <path
                key={day.ymd}
                className="sky-streak-sun-ray"
                data-full={full}
                style={wait(delay)}
                pathLength={1}
                d={`M${at(INNER)} L${at(reach)}`}
              />
            ) : (
              <circle
                key={day.ymd}
                className="sky-streak-sun-missed"
                style={wait(delay)}
                r={1.5}
                cx={at(INNER + 1.5).split(' ')[0]}
                cy={at(INNER + 1.5).split(' ')[1]}
              />
            ),
          )}
          {days
            .filter(({ last }) => last)
            .map(({ day, at, delay }) => (
              <circle
                key={day.ymd}
                className="sky-streak-sun-today"
                style={wait(delay + 260)}
                r={4.6}
                cx={at(OUTER + 10).split(' ')[0]}
                cy={at(OUTER + 10).split(' ')[1]}
              />
            ))}
          <circle className="sky-streak-sun-core" r={DISC} cx={CENTER} cy={CENTER} />
          {days.map(({ day, at }) => (
            <Tooltip key={day.ymd} label={sunDayLabel(day)} withArrow>
              <path className="sky-streak-sun-reach" d={`M${at(INNER - 4)} L${at(OUTER + 12)}`} />
            </Tooltip>
          ))}
        </svg>
      </span>
      <span className="sky-streak-sun-words">
        <strong>{streakSunTitle(sun)}</strong>
        <span>{streakSunLine(sun)}</span>
      </span>
    </StreakLink>
  )
}

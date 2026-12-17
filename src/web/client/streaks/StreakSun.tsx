import { useMemo } from 'react'
import { useStreaksReport } from './streaksData.ts'
import { StreakLink } from './streaksShared.tsx'
import { StreakSunArt } from './StreakSunArt.tsx'
import { streakSun, streakSunLine, streakSunTitle } from './sun.ts'
import './StreakSun.css'

/** A sun on the day's summary when every streak scheduled that day was kept, and nothing at all otherwise. */
export function StreakSun({ ymd, onNavigate }: { ymd: string; onNavigate: (path: string) => void }) {
  const { report } = useStreaksReport(ymd)
  const sun = useMemo(() => (report ? streakSun(report, ymd) : null), [report, ymd])
  if (!sun) return null

  return (
    <StreakLink
      className="sky-streak-sun"
      href={`/streaks?tab=history&month=${ymd.slice(0, 7)}`}
      onNavigate={onNavigate}
    >
      <span className="sky-streak-sun-art">
        <StreakSunArt sun={sun} />
      </span>
      <span className="sky-streak-sun-words">
        <strong>{streakSunTitle(sun)}</strong>
        <span>{streakSunLine(sun)}</span>
      </span>
    </StreakLink>
  )
}

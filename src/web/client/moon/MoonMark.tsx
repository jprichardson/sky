import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DayMoon } from '#lib/needsResponse/store.ts'
import { RESPONSE_SCORE_PATH } from '../responseScore/routes.ts'
import { useStreaksReport } from '../streaks/streaksData.ts'
import { StreakLink } from '../streaks/streaksShared.tsx'
import { streakSun } from '../streaks/sun.ts'
import { eclipseLine } from './eclipse.ts'
import { Eclipse, type EclipsePhase } from './Eclipse.tsx'
import { Moon } from './Moon.tsx'
import { moonLook } from './moons.ts'
import { reducedMotion } from './reducedMotion.ts'
import { StarField } from './StarField.tsx'
import { useNightStars } from './useNightStars.ts'
import { useScrolledPast } from './useScrolledPast.ts'
import { moonLine } from './words.ts'
import './MoonMark.css'

/**
 * The moon on a day's summary when everyone who wrote got an answer. The day opens under a night sky, with a star for
 * each message. On a day that also kept every streak, the moon covers the sun.
 *
 * The page stays light until the streaks are known, which is what tells a moon from an eclipse. Night then falls once.
 */
export function MoonMark({
  ymd,
  moon,
  onNavigate,
}: {
  ymd: string
  moon: DayMoon
  onNavigate: (path: string) => void
}) {
  const mark = useRef<HTMLDivElement>(null)
  const [workspace, setWorkspace] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setWorkspace(mark.current?.closest<HTMLElement>('.sky-workspace') ?? null), [])

  const { report, error } = useStreaksReport(ymd)
  const sun = useMemo(() => (report ? streakSun(report, ymd) : null), [report, ymd])
  // Without the streaks the day still has its moon.
  const kind = !report && !error ? null : sun ? 'eclipse' : 'moon'
  const [phase, setPhase] = useState<EclipsePhase>('sun')
  const [flash, setFlash] = useState(false)
  const past = useScrolledPast(mark)
  const risen = kind === 'moon' || (kind === 'eclipse' && phase === 'dark')
  const shade = past || !kind ? 'day' : risen ? 'night' : phase === 'passing' ? 'dusk' : 'day'
  const stars = useNightStars(mark, workspace, moon.answered, kind === 'eclipse' ? 0.47 : 0.64)
  const look = moonLook(ymd)
  // A busy day's stars all arrive in about a second, however many they are.
  const stagger = Math.min(40, 1200 / moon.answered)

  useLayoutEffect(() => {
    if (phase === 'dark' && !reducedMotion()) setFlash(true)
  }, [phase])
  const flashAt = () => {
    const art = mark.current?.querySelector('.sky-moon-mark-art')?.getBoundingClientRect()
    const frame = workspace?.getBoundingClientRect()
    if (!art || !frame) return {}
    // From the bead of sunlight on the rim (Totality.tsx).
    return {
      '--sky-flash-x': `${art.left - frame.left + art.width * 0.65}px`,
      '--sky-flash-y': `${art.top - frame.top + art.height * 0.36}px`,
    } as CSSProperties
  }

  return (
    <>
      {workspace &&
        kind &&
        createPortal(
          <div
            className="sky-night"
            data-sky={kind}
            data-shade={shade}
            aria-hidden="true"
            style={
              stars.moon
                ? ({
                    '--sky-night-x': `${stars.moon.x}px`,
                    '--sky-night-y': `${stars.moon.y}px`,
                    '--sky-night-size': `${stars.moon.size}px`,
                  } as CSSProperties)
                : undefined
            }
          >
            <svg>{risen && <StarField stars={stars.header} from={0} stagger={stagger} />}</svg>
          </div>,
          workspace,
        )}
      {workspace &&
        flash &&
        createPortal(
          <div
            className="sky-eclipse-flash"
            style={flashAt()}
            aria-hidden="true"
            onAnimationEnd={() => setFlash(false)}
          />,
          workspace,
        )}
      <svg className="sky-night-stars" aria-hidden="true">
        {risen && <StarField stars={stars.page} from={0} stagger={stagger} />}
      </svg>
      <div
        className="sky-moon-mark"
        ref={mark}
        data-sky={kind ?? undefined}
        data-risen={risen || undefined}
        data-night={shade === 'night' || undefined}
      >
        <StreakLink
          className="sky-moon-mark-link"
          href={kind === 'eclipse' ? `/streaks?tab=history&month=${ymd.slice(0, 7)}` : RESPONSE_SCORE_PATH}
          onNavigate={onNavigate}
        >
          <span className="sky-moon-mark-art">
            {kind === 'eclipse' && sun ? (
              <Eclipse key={ymd} sun={sun} onPhase={setPhase} />
            ) : kind === 'moon' ? (
              <>
                <span className="sky-moon-glow" />
                {look.ring && <span className="sky-moon-ring" />}
                <Moon date={ymd} />
              </>
            ) : null}
          </span>
          <span className="sky-moon-mark-words">
            <strong>{kind === 'eclipse' ? 'Total eclipse' : `${look.name} Moon`}</strong>
            <span>
              {kind === 'eclipse' && report ? eclipseLine(report, ymd, moon.earlier) : moonLine(moon.answered)}
            </span>
          </span>
        </StreakLink>
      </div>
    </>
  )
}

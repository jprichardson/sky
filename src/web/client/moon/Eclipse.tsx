import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { StreakSunArt } from '../streaks/StreakSunArt.tsx'
import type { StreakSunData } from '../streaks/sun.ts'
import { coronaRays } from './eclipse.ts'
import { reducedMotion } from './reducedMotion.ts'
import { Totality } from './Totality.tsx'
import '../streaks/StreakSun.css'
import './Eclipse.css'

export type EclipsePhase = 'sun' | 'passing' | 'dark'

/** The sun draws itself first, then the moon takes this long to cover it. Eclipse.css shares the second. */
const SUN_MS = 1250
const PASSING_MS = 1750

/**
 * First the day's sun, as any day that kept every streak has it. Then the moon comes for it, and the day goes dark.
 * Without movement it is dark from the start.
 */
export function Eclipse({ sun, onPhase }: { sun: StreakSunData; onPhase: (phase: EclipsePhase) => void }) {
  const [phase, setPhase] = useState<EclipsePhase>(() => (reducedMotion() ? 'dark' : 'sun'))
  const rays = useMemo(() => coronaRays(sun), [sun])
  useLayoutEffect(() => onPhase(phase), [phase, onPhase])
  useEffect(() => {
    if (phase === 'dark') return
    const next = phase === 'sun' ? 'passing' : 'dark'
    const timer = setTimeout(() => setPhase(next), phase === 'sun' ? SUN_MS : PASSING_MS)
    return () => clearTimeout(timer)
  }, [phase])

  if (phase === 'dark') return <Totality rays={rays} />
  return (
    <>
      <span className="sky-eclipse-sun">
        <span className="sky-streak-sun-art">
          <StreakSunArt sun={sun} tips={false} />
        </span>
      </span>
      {phase === 'passing' && <span className="sky-eclipse-moon" />}
    </>
  )
}

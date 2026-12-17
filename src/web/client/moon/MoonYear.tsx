import type { Tonight } from '#lib/needsResponse/store.ts'
import { shortDay } from '../responseScore/dayLabel.ts'
import { Moon } from './Moon.tsx'
import { moonLook, moonYear } from './moons.ts'
import './MoonYear.css'

/**
 * The year's twelve moons, the won ones lit. Tonight's lights up last when it would be the month's best so far:
 * until the owner leaves for the night it is a promise.
 */
export function MoonYear({ tonight }: { tonight: Tonight }) {
  return (
    <ol className="sky-moon-year" aria-label="This year’s moons">
      {moonYear(tonight.since, tonight.day, tonight.moons).map(({ month, moon, tonight: now }) => {
        const rising = now && tonight.answered > (moon?.answered ?? 0)
        const name = moonLook(month).name
        return (
          <li key={month} data-won={Boolean(moon) || rising || undefined} data-now={now || undefined}>
            <span className="sky-moon-year-disc" data-rising={rising || undefined}>
              {(moon || rising) && <Moon date={month} plain />}
            </span>
            <span className="sky-moon-year-words">
              {moon || rising ? `${name} Moon` : name}
              <small>
                {rising
                  ? 'Tonight'
                  : moon
                    ? `${shortDay(moon.day)}, ${moon.answered} ${moon.answered === 1 ? 'star' : 'stars'}`
                    : shortDay(`${month}-01`).slice(0, 3)}
              </small>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

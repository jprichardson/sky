import { assert, test } from '#test'
import type { StreakReport, StreakView } from '../../../service/handler/streaks/types.ts'
import { streakSun } from '../streaks/sun.ts'
import { coronaRays, eclipseLine } from './eclipse.ts'

const streak = (name: string, done: string[]) =>
  ({ name, title: name, schedule: 'daily', status: 'active', start: '2031-11-01', end: null, done }) as StreakView

const report: StreakReport = {
  today: '2031-12-22',
  streaks: [
    streak('walk', ['2031-12-03', '2031-12-17', '2031-12-18', '2031-12-19']),
    streak('read', ['2031-12-03', '2031-12-18', '2031-12-19']),
  ],
  days: [],
  warnings: [],
}

test('the corona is the sun’s own thirty days', () => {
  const rays = coronaRays(streakSun(report, '2031-12-19')!)
  assert({
    given: 'two full days, a half-kept one before them and a full one sixteen days back',
    should: 'give each kept day a ray where the sun has it, today’s at the top',
    actual: rays.map(({ angle, full, share }) => [Math.round((angle * 180) / Math.PI), full, share]),
    expected: [
      [78, true, 1],
      [246, false, 0.5],
      [258, true, 1],
      [270, true, 1],
    ],
  })
})

test('an eclipse says when the last one was', () => {
  assert({
    given: 'earlier days when everyone got an answer, some of which also kept every streak',
    should: 'name the latest that had both, or say it is the first',
    actual: [
      eclipseLine(report, '2031-12-19', ['2031-12-03', '2031-12-17']),
      eclipseLine(report, '2031-12-19', ['2031-12-17']),
    ],
    expected: [
      'Every streak kept, everyone answered. The last was Dec 3.',
      'Every streak kept, everyone answered. Your first.',
    ],
  })
})

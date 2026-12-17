import { assert, test } from '#test'
import type { StreakReport, StreakView } from '../../../service/handler/streaks/types.ts'
import { streakSun, streakSunLine, streakSunTitle, sunDayLabel, SUN_DAYS } from './sun.ts'

function habit(name: string, values: Partial<StreakView> = {}): StreakView {
  return {
    name,
    title: name,
    category: null,
    schedule: 'daily',
    start: '2028-02-01',
    end: null,
    status: 'active',
    relativePath: `streaks/active/${name}.md`,
    revision: 'fixture',
    why: '',
    rule: '',
    bodyHtml: '',
    done: [],
    current: 0,
    best: 0,
    ...values,
  }
}

function report(today: string, streaks: StreakView[]): StreakReport {
  return { today, streaks, days: [], warnings: [] }
}

// February 2028: the 1st is a Tuesday, so the 5th and 6th are a weekend.
const reading = habit('read-a-chapter', {
  done: ['2028-02-01', '2028-02-03', '2028-02-06', '2028-02-07', '2028-02-08'],
})
const walking = habit('walk-outside', { done: ['2028-02-01', '2028-02-03', '2028-02-07', '2028-02-08'] })
const two = report('2028-02-20', [reading, walking])

test('the sun shows only on a day that kept every scheduled streak', () => {
  assert({
    given: 'a day that kept one of its two streaks',
    should: 'show no sun',
    actual: streakSun(two, '2028-02-06'),
    expected: null,
  })
  assert({
    given: 'a day before any streak began',
    should: 'show no sun',
    actual: streakSun(two, '2028-01-31'),
    expected: null,
  })
  const sun = streakSun(two, '2028-02-08')
  assert({
    given: 'two full days after a day that missed one',
    should: 'count the days in a row and both streaks',
    actual: [sun?.scheduled, sun?.run, sun?.since, sun && streakSunTitle(sun), sun && streakSunLine(sun)],
    expected: [2, 2, null, 'Every streak kept', 'Both, 2 days in a row.'],
  })
})

test('a full day that stands alone names the last one before it', () => {
  const alone = streakSun(two, '2028-02-03')
  assert({
    given: 'a full day, a missed day before it, and a full day before that',
    should: 'say when every streak was last kept',
    actual: [alone?.run, alone?.since, alone && streakSunLine(alone)],
    expected: [1, '2028-02-01', 'Both, for the first time since Feb 1.'],
  })
  const first = streakSun(two, '2028-02-01')
  assert({
    given: 'the first full day there has been',
    should: 'name no earlier day',
    actual: [first?.run, first?.since, first && streakSunLine(first)],
    expected: [1, null, 'Both, for the first time.'],
  })
  const lastYear = report('2028-02-20', [habit('stretch', { start: '2027-12-01', done: ['2027-12-30', '2028-01-03'] })])
  const across = streakSun(lastYear, '2028-01-03')
  assert({
    given: 'one streak last kept in the year before',
    should: 'add that year and speak of the one streak',
    actual: [across && streakSunTitle(across), across && streakSunLine(across)],
    expected: ['Streak kept', 'For the first time since Dec 30, 2027.'],
  })
})

test('a day with nothing scheduled neither breaks a run nor adds to it', () => {
  const weekdays = report('2028-02-20', [
    habit('stretch', { schedule: 'weekdays', done: ['2028-02-03', '2028-02-04', '2028-02-07'] }),
  ])
  const monday = streakSun(weekdays, '2028-02-07')
  assert({
    given: 'a weekday streak kept on Thursday, Friday and Monday',
    should: 'count three days in a row across the weekend',
    actual: [monday?.run, monday && streakSunLine(monday)],
    expected: [3, '3 days in a row.'],
  })
  assert({
    given: 'the weekend itself',
    should: 'show no sun, and no mark for those days round the next one',
    actual: [
      streakSun(weekdays, '2028-02-05'),
      monday?.days.slice(-3).map((day) => [day.ymd, day.scheduled, day.kept]),
    ],
    expected: [
      null,
      [
        ['2028-02-05', 0, 0],
        ['2028-02-06', 0, 0],
        ['2028-02-07', 1, 1],
      ],
    ],
  })
})

test('the sun counts the same streaks the day record lists', () => {
  const ended = habit('stretch', { status: 'archived', end: '2028-02-09', done: ['2028-02-05'] })
  const kept = habit('read-a-chapter', { done: ['2028-02-05', '2028-02-09'] })
  assert({
    given: 'a past day when a since-archived streak was still scheduled and kept',
    should: 'count it',
    actual: streakSun(report('2028-02-20', [ended, kept]), '2028-02-05')?.scheduled,
    expected: 2,
  })
  // Archiving keeps the day itself only when it was done (StreakDocument.archive).
  const archivedThatDay = {
    done: habit('stretch', { status: 'archived', end: '2028-02-09', done: ['2028-02-05', '2028-02-09'] }),
    undone: habit('stretch', { status: 'archived', end: '2028-02-08', done: ['2028-02-05'] }),
  }
  const counted = (streak: StreakView) =>
    ['2028-02-09', '2028-02-10'].map(
      (today) => streakSun(report(today, [streak, kept]), '2028-02-09')?.scheduled ?? 'no sun',
    )
  assert({
    given: 'a day on which a streak was archived, done or left undone',
    should: 'count only the active streak that day, as the day record does, and still have its sun the next morning',
    actual: [counted(archivedThatDay.done), counted(archivedThatDay.undone)],
    expected: [
      [1, 2],
      [1, 1],
    ],
  })
  assert({
    given: 'a past day that was a streak’s planned last day, left undone',
    should: 'count that streak as missed, so the day is not full',
    actual: streakSun(report('2028-02-10', [ended, kept]), '2028-02-09'),
    expected: null,
  })
})

test('the sun carries the last thirty days, oldest first', () => {
  const sun = streakSun(two, '2028-02-08')
  assert({
    given: 'a full day eight days after the streaks began',
    should: 'end with that day and reach back before the first streak',
    actual: [sun?.days.length, sun?.days[0], sun?.days[SUN_DAYS - 3], sun?.days[SUN_DAYS - 1]],
    expected: [
      SUN_DAYS,
      { ymd: '2028-01-10', scheduled: 0, kept: 0 },
      { ymd: '2028-02-06', scheduled: 2, kept: 1 },
      { ymd: '2028-02-08', scheduled: 2, kept: 2 },
    ],
  })
  assert({
    given: 'a day that kept one of two, and a day with nothing scheduled',
    should: 'label them the way the streak calendars label a day',
    actual: [sun && sunDayLabel(sun.days[SUN_DAYS - 3]), sun && sunDayLabel(sun.days[0])],
    expected: ['2028-02-06 · 1 of 2 kept', '2028-01-10 · Not scheduled'],
  })
})

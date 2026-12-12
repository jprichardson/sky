import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { CalendarStart, startOfCalendarDay } from './calendarStart.ts'

test('a calendar day can skip midnight', () => {
  assert({
    given: 'a time zone that advanced its clocks directly from 23:59 to 01:00',
    should: 'start the notebook at the first valid local minute',
    actual: startOfCalendarDay('2018-11-04', 'America/Sao_Paulo').time,
    expected: '01:00',
  })
})

test('an unattended notebook starts the current local day once, including after a gap', async () => {
  const seen: string[] = []
  const start = new CalendarStart(async (when) => {
    seen.push(`${when.date} ${when.time} ${when.timezone}`)
  })
  const local = (value: string) => new ZonedDateTime(value, 'America/New_York')
  await Promise.all([start.sample(local('2031-03-08T23:59')), start.sample(local('2031-03-08T23:59'))])
  await start.sample(local('2031-03-09T00:00'))
  await start.sample(local('2031-03-09T17:00'))
  await start.sample(local('2031-03-13T09:30'))
  assert({
    given: 'concurrent checks, midnight, a spring clock change, and a suspended VM',
    should: 'use local calendar boundaries and avoid manufacturing days during downtime',
    actual: seen,
    expected: [
      '2031-03-08 00:00 America/New_York',
      '2031-03-09 00:00 America/New_York',
      '2031-03-13 00:00 America/New_York',
    ],
  })
})

test('a failed automatic start is retried', async () => {
  const now = new ZonedDateTime('2031-01-02T02:00', 'UTC')
  let attempts = 0
  const start = new CalendarStart(async () => {
    if (++attempts === 1) throw new Error('Busy')
  })
  const failed = await start.sample(now).catch((error) => error.message)
  const first = start.startedDay
  await start.sample(now)
  await start.sample(now)
  assert({
    given: 'day:start fails once',
    should: 'record success only after the retry',
    actual: [failed, first, start.startedDay, attempts],
    expected: ['Busy', undefined, now.date, 2],
  })
})

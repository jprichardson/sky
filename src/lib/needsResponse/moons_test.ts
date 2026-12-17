import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { EarnedEntry } from './earned.ts'
import {
  answeredSince,
  countDays,
  countsFrom,
  emptyMoons,
  firstMonth,
  fullDays,
  isFull,
  monthlyMoons,
  type MoonsFile,
  type NotebookDays,
} from './moons.ts'
import type { DismissedEntry, StoredNeedsResponseEntry } from './types.ts'

const TZ = 'UTC'
const MONDAY = '2031-03-17'
const TUESDAY = '2031-03-18'
const ms = (iso: string) => Instant.from(iso).epochMilliseconds

// Monday ran from 08:00. Its owner left at 22:40, so Tuesday began on its own at 03:40.
const STARTS: Record<string, string> = {
  [MONDAY]: '2031-03-17T08:00:00Z',
  [TUESDAY]: '2031-03-18T03:40:00Z',
}
const notebook = (left: Record<string, string> = { [MONDAY]: '2031-03-17T22:40:00Z' }, starts = STARTS) =>
  ({
    startOf: (date) => (starts[date] ? ms(starts[date]) : null),
    leftAt: (date) => (left[date] ? ms(left[date]) : null),
  }) satisfies NotebookDays

const waited = (id: string, waitingSince: string, more: Partial<StoredNeedsResponseEntry> = {}) =>
  ({ id, version: 'v1', waitingSince, receivedAt: waitingSince, ...more }) as StoredNeedsResponseEntry

const answered = (id: string, waitingSince: string, closedAt: string, listed = true): EarnedEntry => ({
  id,
  waitingSince,
  closedAt,
  day: closedAt.slice(0, 10),
  how: 'replied',
  marks: 0,
  points: 100,
  listed,
})

const scan = (
  file: MoonsFile,
  today: string,
  now: string,
  found: {
    listed?: StoredNeedsResponseEntry[]
    dismissed?: Record<string, DismissedEntry>
    earned?: EarnedEntry[]
    days?: NotebookDays
  } = {},
) =>
  countDays(file, {
    today,
    days: found.days ?? notebook(),
    timezone: TZ,
    nowMs: ms(now),
    listed: found.listed ?? [],
    dismissed: found.dismissed ?? {},
    earned: found.earned ?? [],
  })

/** Sky was running on Monday. */
const watchedMonday = scan(emptyMoons(), MONDAY, '2031-03-17T12:00:00Z')

test('a day is full when everyone who wrote before its owner left had an answer before the next day began', () => {
  const earned = [
    answered('jane', '2031-03-17T09:00:00Z', '2031-03-17T10:00:00Z'),
    answered('alex', '2031-03-17T14:00:00Z', '2031-03-17T14:05:00Z', false),
    // Answered from a phone after the Mac went quiet, and before Tuesday began.
    answered('sam', '2031-03-17T22:00:00Z', '2031-03-17T23:30:00Z'),
  ]
  const listed = [
    waited('news', '2031-03-17T12:00:00Z'),
    // Came in overnight.
    waited('late', '2031-03-17T23:10:00Z'),
  ]
  const dismissed = { news: { version: 'v1', how: 'dismissed' as const, dismissedAt: '2031-03-17T13:00:00Z' } }
  const file = scan(watchedMonday, TUESDAY, '2031-03-18T03:45:00Z', { listed, dismissed, earned })
  const from = countsFrom(file, notebook(), TUESDAY, TZ)!

  assert({
    given: 'two replies, one sent from a phone at night, a message cleared with the X, and one that came in overnight',
    should: 'count three answers and nobody left, and give the overnight message to the next day',
    actual: {
      day: [file.days[MONDAY].answered, file.days[MONDAY].left, isFull(file.days[MONDAY])],
      overnight: ms('2031-03-17T23:10:00Z') > from,
      answeredOnTuesday: answeredSince(earned, from),
    },
    expected: { day: [3, 0, true], overnight: true, answeredOnTuesday: 0 },
  })
})

test('an answer, a tick or an X after the next day began is too late for the day', () => {
  const file = scan(watchedMonday, TUESDAY, '2031-03-18T07:30:00Z', {
    listed: [
      waited('still-waiting', '2031-03-17T09:00:00Z'),
      waited('cleared-late', '2031-03-17T10:00:00Z'),
      // Both of these are answered by now; the first has left the list already.
      waited('answered-late', '2031-03-17T11:00:00Z'),
    ],
    dismissed: { 'cleared-late': { version: 'v1', how: 'dismissed', dismissedAt: '2031-03-18T07:00:00Z' } },
    earned: [
      answered('answered-late', '2031-03-17T11:00:00Z', '2031-03-18T07:10:00Z'),
      answered('gone-from-the-list', '2031-03-17T12:00:00Z', '2031-03-18T07:20:00Z'),
      answered('in-time', '2031-03-17T13:00:00Z', '2031-03-17T13:30:00Z'),
    ],
  })
  assert({
    given: 'one message answered in time and four that were not',
    should: 'leave all four on the day',
    actual: [file.days[MONDAY].answered, file.days[MONDAY].left, fullDays(file).length],
    expected: [1, 4, 0],
  })
})

test('a reply found after the day ended still counts when it went out in time, and a won day stays won', () => {
  const sent = answered('sam', '2031-03-17T22:00:00Z', '2031-03-17T23:30:00Z')
  const jane = answered('jane', '2031-03-17T09:00:00Z', '2031-03-17T10:00:00Z')
  const atClose = scan(watchedMonday, TUESDAY, '2031-03-18T03:45:00Z', {
    listed: [waited('sam', '2031-03-17T22:00:00Z')],
    earned: [jane],
  })
  // The Mac wakes in the morning, and the scan finds the reply sent from the phone.
  const morning = scan(atClose, TUESDAY, '2031-03-18T07:00:00Z', { earned: [jane, sent] })
  // Then a Monday message turns up that nobody had seen.
  const later = scan(morning, TUESDAY, '2031-03-18T08:00:00Z', {
    listed: [waited('found-late', '2031-03-17T15:00:00Z')],
    earned: [jane, sent],
  })
  const nextWeek = scan(later, TUESDAY, '2031-03-27T08:00:00Z')
  assert({
    given: 'a night reply the first scan missed, a message discovered after the day was counted, then nine days',
    should: 'turn the day full, keep it full, and stop keeping which messages were left',
    actual: {
      atClose: [atClose.days[MONDAY].answered, atClose.days[MONDAY].left],
      morning: [morning.days[MONDAY].answered, morning.days[MONDAY].left],
      later: [later.days[MONDAY].answered, later.days[MONDAY].left],
      nextWeek: nextWeek.days[MONDAY],
    },
    expected: {
      atClose: [1, 1],
      morning: [2, 0],
      later: [2, 0],
      nextWeek: {
        day: MONDAY,
        from: '2031-03-17T07:59:59.999Z',
        until: '2031-03-17T22:40:00Z',
        closedAt: '2031-03-18T03:40:00Z',
        answered: 2,
        left: 0,
      },
    },
  })
})

test('a message Sky listed only after the owner left is not held against the evening', () => {
  const jane = answered('jane', '2031-03-17T09:00:00Z', '2031-03-17T10:00:00Z')
  const came = '2031-03-17T22:38:00Z'
  const result = (listedAt: string) =>
    isFull(
      scan(watchedMonday, TUESDAY, '2031-03-18T03:45:00Z', {
        listed: [waited('alex', came, { listedAt })],
        earned: [jane],
      }).days[MONDAY],
    )
  assert({
    given: 'a message from two minutes before the owner left, listed before they left or after',
    should: 'count it only when it was on the list they left',
    actual: [result('2031-03-17T22:39:00Z'), result('2031-03-17T22:45:00Z')],
    expected: [false, true],
  })
})

test('a day Sky did not watch is never judged, and a day nobody wrote is not a full one', () => {
  const quick = [answered('jane', '2031-03-17T09:00:00Z', '2031-03-17T10:00:00Z', false)]
  assert({
    given: 'a first scan the day after some quick replies, then a watched day with no messages',
    should: 'record nothing for the first and no moon for the second',
    actual: [
      scan(emptyMoons(), TUESDAY, '2031-03-18T08:00:00Z', { earned: quick }),
      fullDays(scan(watchedMonday, TUESDAY, '2031-03-18T08:00:00Z')).length,
    ],
    expected: [{ version: 1, watching: TUESDAY, days: {} }, 0],
  })
})

test('a day started by hand gives the night before to the new day', () => {
  // Nobody saw when the owner left. Tuesday was started at 07:15, or at midnight by a Mac that follows the calendar.
  const until = (start: string) => {
    const days = notebook({}, { ...STARTS, [TUESDAY]: start })
    return scan(watchedMonday, TUESDAY, '2031-03-18T08:00:00Z', { days }).days[MONDAY].until
  }
  assert({
    given: 'no word on when the owner left',
    should: 'end the evening at 22:00, where the score’s clock stops',
    actual: [until('2031-03-18T07:15:00Z'), until('2031-03-18T00:00:00Z'), until('2031-03-17T23:30:00Z')],
    expected: ['2031-03-17T22:00:00Z', '2031-03-17T22:00:00Z', '2031-03-17T22:00:00Z'],
  })
  assert({
    given: 'a notebook whose first day is today, and one where nothing was ever started',
    should: 'count from the start of the first, and not at all in the second',
    actual: [countsFrom(emptyMoons(), notebook(), MONDAY, TZ), countsFrom(emptyMoons(), notebook({}, {}), MONDAY, TZ)],
    expected: [ms(STARTS[MONDAY]) - 1, null],
  })
})

test('a month keeps the full day with the most answers', () => {
  const day = (date: string, count: number, left = 0) => ({
    day: date,
    from: `${date}T00:00:00Z`,
    until: `${date}T22:00:00Z`,
    closedAt: `${date}T23:00:00Z`,
    answered: count,
    left,
  })
  const file: MoonsFile = {
    version: 1,
    days: Object.fromEntries(
      [
        day('2031-04-02', 12),
        day('2031-03-30', 3),
        day('2031-03-09', 8),
        day('2031-03-23', 8),
        day('2031-04-11', 40, 1),
        day('2031-02-27', 5, 2),
      ].map((record) => [record.day, record]),
    ),
  }
  assert({
    given: 'three full days in March, one in April, and two days that left someone waiting',
    should: 'give each month one moon, the earlier day of a tie, and begin the row at the first month counted',
    actual: [monthlyMoons(file), firstMonth(file, '2031-04-12'), firstMonth(emptyMoons(), '2031-04-12')],
    expected: [
      [
        { month: '2031-03', day: '2031-03-09', answered: 8 },
        { month: '2031-04', day: '2031-04-02', answered: 12 },
      ],
      '2031-02',
      '2031-04',
    ],
  })
})

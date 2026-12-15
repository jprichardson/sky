import { assert, test } from '#test'
import addDays from './addDays.ts'
import addHours from './addHours.ts'
import getTimezoneOffsetInMilliseconds from './getTimezoneOffsetInMilliseconds.ts'
import isMonday from './isMonday.ts'
import isSameDay from './isSameDay.ts'
import isSunday from './isSunday.ts'
import isValid from './isValid.ts'
import nextDay from './nextDay.ts'
import nextMonday from './nextMonday.ts'
import nextSunday from './nextSunday.ts'
import previousDay from './previousDay.ts'
import previousMonday from './previousMonday.ts'
import startOfDay from './startOfDay.ts'
import subDays from './subDays.ts'

test('dateFns addDays, subDays, and startOfDay', () => {
  assert({
    given: 'Sep 1, 2014 + 10 days',
    should: 'return Sep 11, 2014',
    actual: addDays(new Date(2014, 8, 1), 10),
    expected: new Date(2014, 8, 11),
  })

  const subOrig = new Date(2014, 8, 1)
  const subbed = subDays(subOrig, 10)
  assert({
    given: 'Sep 1, 2014 - 10 days',
    should: 'return Aug 22, 2014 without mutating input',
    actual: [subbed, subOrig],
    expected: [new Date(2014, 7, 22), new Date(2014, 8, 1)],
  })
  assert({
    given: 'subDays with Invalid Date or NaN amount',
    should: 'return Invalid Date',
    actual: [isNaN(subDays(new Date(NaN), 10).getTime()), isNaN(subDays(new Date(2014, 8, 1), NaN).getTime())],
    expected: [true, true],
  })

  const startOrig = new Date(2014, 8, 2, 11, 55, 0)
  const started = startOfDay(startOrig)
  assert({
    given: 'Sep 2, 2014 at 11:55',
    should: 'zero time without mutating input and return Invalid Date for NaN',
    actual: [started, startOrig, isNaN(startOfDay(new Date(NaN)).getTime())],
    expected: [new Date(2014, 8, 2, 0, 0, 0, 0), new Date(2014, 8, 2, 11, 55, 0), true],
  })
})

test('dateFns addHours - integers, fractions, boundaries, DST, and float precision', () => {
  const fixtures = [
    { given: 'add 1 hour', date: new Date(2020, 0, 1, 0, 0, 0), hours: 1, expected: new Date(2020, 0, 1, 1, 0, 0) },
    {
      given: 'add 1.5 hours',
      date: new Date(2020, 0, 1, 0, 0, 0),
      hours: 1.5,
      expected: new Date(2020, 0, 1, 1, 30, 0),
    },
    {
      given: 'add 2.25 hours across midnight',
      date: new Date(2020, 0, 1, 22, 30, 0),
      hours: 2.25,
      expected: new Date(2020, 0, 2, 0, 45, 0),
    },
    {
      given: 'add -3 hours',
      date: new Date(2020, 0, 2, 12, 15, 0),
      hours: -3,
      expected: new Date(2020, 0, 2, 9, 15, 0),
    },
    {
      given: 'quarter hour UTC',
      date: new Date('2020-01-01T00:00:00Z'),
      hours: 0.25,
      expected: new Date('2020-01-01T00:15:00Z'),
    },
    {
      given: 'ISO +02:00 + 5h',
      date: new Date('2020-01-01T10:00:00+02:00'),
      hours: 5,
      expected: new Date('2020-01-01T15:00:00+02:00'),
    },
    {
      given: 'ISO -07:00 + 3.5h',
      date: new Date('2020-01-01T23:00:00-07:00'),
      hours: 3.5,
      expected: new Date('2020-01-02T02:30:00-07:00'),
    },
    {
      given: 'DST spring forward',
      date: new Date('2020-03-08T01:00:00-06:00'),
      hours: 2,
      expected: new Date('2020-03-08T04:00:00-05:00'),
    },
    {
      given: 'DST fall back',
      date: new Date('2020-11-01T01:00:00-04:00'),
      hours: 2,
      expected: new Date('2020-11-01T02:00:00-05:00'),
    },
    { given: 'zero hours', date: new Date(2020, 0, 1, 12, 0, 0), hours: 0, expected: new Date(2020, 0, 1, 12, 0, 0) },
    {
      given: 'preserves ms',
      date: new Date(2020, 0, 1, 12, 0, 0, 500),
      hours: 1,
      expected: new Date(2020, 0, 1, 13, 0, 0, 500),
    },
    {
      given: 'Jan 31 -> Feb 1',
      date: new Date(2020, 0, 31, 23, 0, 0),
      hours: 1,
      expected: new Date(2020, 1, 1, 0, 0, 0),
    },
    {
      given: 'leap Feb 28 -> Feb 29',
      date: new Date(2020, 1, 28, 23, 0, 0),
      hours: 1,
      expected: new Date(2020, 1, 29, 0, 0, 0),
    },
    {
      given: 'year boundary',
      date: new Date(2020, 11, 31, 23, 0, 0),
      hours: 1,
      expected: new Date(2021, 0, 1, 0, 0, 0),
    },
    { given: 'large 25h', date: new Date(2020, 0, 1, 0, 0, 0), hours: 25, expected: new Date(2020, 0, 2, 1, 0, 0) },
    { given: '0.1h float', date: new Date(2020, 0, 1, 0, 0, 0), hours: 0.1, expected: new Date(2020, 0, 1, 0, 6, 0) },
    {
      given: '1/3h local',
      date: new Date(2020, 0, 1, 0, 0, 0),
      hours: 1 / 3,
      expected: new Date(2020, 0, 1, 0, 20, 0),
    },
    {
      given: '1/3h UTC',
      date: new Date('2020-01-01T00:00:00Z'),
      hours: 1 / 3,
      expected: new Date('2020-01-01T00:20:00.000Z'),
    },
    { given: '1/6h', date: new Date(2020, 0, 1, 0, 0, 0), hours: 1 / 6, expected: new Date(2020, 0, 1, 0, 10, 0) },
    { given: '0.3h', date: new Date(2020, 0, 1, 0, 0, 0), hours: 0.3, expected: new Date(2020, 0, 1, 0, 18, 0) },
    {
      given: '1/3600h (1s)',
      date: new Date(2020, 0, 1, 0, 0, 0),
      hours: 1 / 3600,
      expected: new Date(2020, 0, 1, 0, 0, 1),
    },
    {
      given: '0.1 + 0.2h',
      date: new Date(2020, 0, 1, 0, 0, 0),
      hours: 0.1 + 0.2,
      expected: new Date(2020, 0, 1, 0, 18, 0),
    },
    {
      given: 'fractional 1m across midnight',
      date: new Date('2020-01-01T23:59:00Z'),
      hours: 0.016666666667,
      expected: new Date('2020-01-02T00:00:00Z'),
    },
    {
      given: 'sub-ms rounding',
      date: new Date('2020-01-01T00:00:00.000Z'),
      hours: 0.000001,
      expected: new Date('2020-01-01T00:00:00.003Z'),
    },
  ]
  for (const { given, date, hours, expected } of fixtures) {
    assert({ given, should: `return date + ${hours}h`, actual: addHours(date, hours), expected })
  }
})

test('dateFns getTimezoneOffsetInMilliseconds - modern, pre-standard, and BC dates', () => {
  for (const year of [2018, 1800, -500]) {
    const date = new Date(year, 0, 1, 12, 34, 56, 789)
    assert({
      given: `Jan 1, ${year}`,
      should: 'return exact UTC offset',
      actual: date.getTime() - getTimezoneOffsetInMilliseconds(date),
      expected: Date.UTC(year, 0, 1, 12, 34, 56, 789),
    })
  }
})

test('dateFns predicates - isValid, isSameDay, isMonday, isSunday', () => {
  assert({
    given: 'valid Date, invalid Date, and null',
    should: 'classify validity',
    actual: [isValid(new Date()), isValid(new Date('')), isValid(null)],
    expected: [true, false, false],
  })
  assert({
    given: 'same day, different day, and Invalid Date combinations',
    should: 'evaluate isSameDay',
    actual: [
      isSameDay(new Date(2014, 8, 4, 6, 0), new Date(2014, 8, 4, 18, 0)),
      isSameDay(new Date(2014, 8, 4, 23, 59), new Date(2014, 8, 5, 0, 0)),
      isSameDay(new Date(NaN), new Date(1989, 6, 10)),
      isSameDay(new Date(1987, 1, 11), new Date(NaN)),
      isSameDay(new Date(NaN), new Date(NaN)),
    ],
    expected: [true, false, false, false, false],
  })
  assert({
    given: 'Monday, Sunday, Thursday, and Invalid Date',
    should: 'evaluate isMonday and isSunday',
    actual: [
      isMonday(new Date(2014, 8, 22)),
      isMonday(new Date(2014, 8, 25)),
      isMonday(new Date(NaN)),
      isSunday(new Date(2014, 8, 21)),
      isSunday(new Date(2014, 8, 25)),
      isSunday(new Date(NaN)),
    ],
    expected: [true, false, false, true, false, false],
  })
})

test('dateFns weekday navigation - nextDay, nextMonday, nextSunday, previousDay, previousMonday', () => {
  for (const day of [16, 17, 18, 19, 20, 22]) {
    assert({ actual: nextDay(new Date(2020, 2, day), 1), expected: new Date(2020, 2, 23) })
  }
  assert({
    given: 'Saturday May 2, 2020 -> next Mon..Sat and Sunday Mar 22 -> next Sun',
    should: 'find each following weekday',
    actual: [
      nextDay(new Date(2020, 4, 2), 1),
      nextDay(new Date(2020, 4, 2), 2),
      nextDay(new Date(2020, 4, 2), 3),
      nextDay(new Date(2020, 4, 2), 4),
      nextDay(new Date(2020, 4, 2), 5),
      nextDay(new Date(2020, 4, 2), 6),
      nextDay(new Date(2020, 2, 22), 0),
    ],
    expected: [
      new Date(2020, 4, 4),
      new Date(2020, 4, 5),
      new Date(2020, 4, 6),
      new Date(2020, 4, 7),
      new Date(2020, 4, 8),
      new Date(2020, 4, 9),
      new Date(2020, 2, 29),
    ],
  })

  for (const [d, exp] of [
    [new Date(2020, 2, 23), new Date(2020, 2, 30)],
    [new Date(2020, 2, 22), new Date(2020, 2, 23)],
    [new Date(2020, 3, 11), new Date(2020, 3, 13)],
    [new Date(2020, 2, 17), new Date(2020, 2, 23)],
  ] as const) {
    assert({ actual: nextMonday(d), expected: exp })
  }
  for (const day of [17, 18, 19, 20, 21, 22, 23]) {
    assert({ actual: nextSunday(new Date(2020, 4, day)), expected: new Date(2020, 4, 24) })
  }

  for (const [d, exp] of [
    [new Date(2021, 5, 18), new Date(2021, 5, 14)],
    [new Date(2021, 5, 17), new Date(2021, 5, 14)],
    [new Date(2021, 5, 14), new Date(2021, 5, 7)],
    [new Date(2021, 5, 8), new Date(2021, 5, 7)],
    [new Date(2021, 5, 7), new Date(2021, 4, 31)],
  ] as const) {
    assert({ actual: previousDay(d, 1), expected: exp })
  }
  assert({
    given: 'Saturday Jun 26, 2021 -> prev Tue..Sat and Sunday Jun 27 -> prev Sun',
    should: 'find each previous weekday',
    actual: [
      previousDay(new Date(2021, 5, 26), 2),
      previousDay(new Date(2021, 5, 26), 3),
      previousDay(new Date(2021, 5, 26), 4),
      previousDay(new Date(2021, 5, 26), 5),
      previousDay(new Date(2021, 5, 26), 6),
      previousDay(new Date(2021, 5, 27), 0),
    ],
    expected: [
      new Date(2021, 5, 22),
      new Date(2021, 5, 23),
      new Date(2021, 5, 24),
      new Date(2021, 5, 25),
      new Date(2021, 5, 19),
      new Date(2021, 5, 20),
    ],
  })

  for (const [d, exp] of [
    [new Date(2021, 5, 5), new Date(2021, 4, 31)],
    [new Date(2021, 5, 7), new Date(2021, 4, 31)],
    [new Date(2021, 5, 14), new Date(2021, 5, 7)],
    [new Date(2021, 5, 16), new Date(2021, 5, 14)],
  ] as const) {
    assert({ actual: previousMonday(d), expected: exp })
  }

  assert({
    given: 'Invalid Date passed to nextMonday, nextSunday, previousMonday',
    should: 'return Date instances',
    actual: [
      nextMonday(new Date(NaN)) instanceof Date,
      nextSunday(new Date(NaN)) instanceof Date,
      previousMonday(new Date(NaN)) instanceof Date,
    ],
    expected: [true, true, true],
  })
})

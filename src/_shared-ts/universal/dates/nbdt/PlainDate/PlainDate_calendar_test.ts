import { assert, test } from '#test'
import PlainDate from './mod.ts'

test('PlainDate.dayOfWeek - ISO convention (1=Mon .. 7=Sun) and boundaries', () => {
  const fixtures: Array<[PlainDate, number]> = [
    [new PlainDate(2025, 1, 26), 7],
    [new PlainDate(2025, 1, 27), 1],
    [new PlainDate(2025, 1, 28), 2],
    [new PlainDate(2025, 1, 29), 3],
    [new PlainDate(2025, 1, 30), 4],
    [new PlainDate(2025, 1, 31), 5],
    [new PlainDate(2025, 2, 1), 6],
    [new PlainDate(2024, 2, 29), 4],
    [new PlainDate(2024, 12, 31), 2],
    [new PlainDate(2025, 1, 1), 3],
  ]
  for (const [date, expected] of fixtures) {
    assert({ given: date.ymd, should: `have dayOfWeek ${expected}`, actual: date.dayOfWeek, expected })
  }
})

test('PlainDate dayShort and dayLong names', () => {
  const fixtures = [
    ['2025-09-01', 'Mon', 'Monday'],
    ['2025-09-02', 'Tue', 'Tuesday'],
    ['2025-09-03', 'Wed', 'Wednesday'],
    ['2025-09-04', 'Thu', 'Thursday'],
    ['2025-09-05', 'Fri', 'Friday'],
    ['2025-09-06', 'Sat', 'Saturday'],
    ['2025-09-07', 'Sun', 'Sunday'],
    ['2020-02-29', 'Sat', 'Saturday'],
    ['2025-01-01', 'Wed', 'Wednesday'],
    ['2025-12-31', 'Wed', 'Wednesday'],
  ] as const
  for (const [ymd, short, long] of fixtures) {
    const pd = new PlainDate(ymd)
    assert({
      given: ymd,
      should: `return ${short}/${long}`,
      actual: [pd.dayShort, pd.dayLong],
      expected: [short, long],
    })
  }

  const d1 = new PlainDate('2025-09-01')
  const d2 = new PlainDate(2025, 9, 1)
  const d3 = new PlainDate(new Date(2025, 8, 1))
  assert({
    given: 'same date from different constructors',
    should: 'have identical dayShort and dayLong',
    actual: [
      d1.dayShort === d2.dayShort && d2.dayShort === d3.dayShort,
      d1.dayLong === d2.dayLong && d2.dayLong === d3.dayLong,
    ],
    expected: [true, true],
  })

  const today = new Date()
  const refDate = new Date(today.getFullYear(), today.getMonth(), 27)
  const partial = new PlainDate('27')
  assert({
    given: 'partial date "27"',
    should: 'compute weekday names for day 27 of current month',
    actual: [partial.dayShort, partial.dayLong],
    expected: [
      refDate.toLocaleDateString('en-us', { weekday: 'short' }),
      refDate.toLocaleDateString('en-us', { weekday: 'long' }),
    ],
  })
})

test('PlainDate padded accessors and ymdParts', () => {
  const aug27 = new PlainDate('2025-08-27')
  const nov27 = new PlainDate('2025-11-27')
  const aug07 = new PlainDate('2025-08-07')
  const mar05 = new PlainDate('2025-03-05')
  const jan01 = new PlainDate('2025-01-01')
  const dec31 = new PlainDate('2025-12-31')

  assert({
    given: 'dates with single- and double-digit months and days',
    should: 'pad parts and agree with ymd',
    actual: [
      aug27.yearPadded,
      aug27.monthPadded,
      nov27.monthPadded,
      aug07.dayPadded,
      aug27.dayPadded,
      jan01.monthPadded,
      jan01.dayPadded,
      mar05.ymd,
      mar05.ymdParts,
      dec31.ymdParts.join('-'),
    ],
    expected: ['2025', '08', '11', '07', '27', '01', '01', '2025-03-05', ['2025', '03', '05'], dec31.ymd],
  })
})

test('PlainDate daysInMonth, daysInYear, and inLeapYear', () => {
  const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  monthLengths.forEach((expected, idx) => {
    const pd = new PlainDate(2025, idx + 1, 1)
    assert({ given: `2025 month ${idx + 1}`, should: `have ${expected} days`, actual: pd.daysInMonth, expected })
  })

  const febLeap: Array<[number, number, boolean, number]> = [
    [2024, 29, true, 366],
    [2025, 28, false, 365],
    [2000, 29, true, 366],
    [1900, 28, false, 365],
    [2028, 29, true, 366],
    [2100, 28, false, 365],
    [2400, 29, true, 366],
    [1800, 28, false, 365],
    [1600, 29, true, 366],
  ]
  for (const [year, febDays, leap, yearDays] of febLeap) {
    const pd = new PlainDate(year, 2, 1)
    assert({
      given: `year ${year}`,
      should: 'match daysInMonth(Feb), inLeapYear, and daysInYear',
      actual: [pd.daysInMonth, pd.inLeapYear, pd.daysInYear],
      expected: [febDays, leap, yearDays],
    })
  }

  assert({
    given: 'dates across a leap year and a common year',
    should: 'report consistent inLeapYear and daysInYear throughout the year',
    actual: [
      [new PlainDate(2024, 1, 1), new PlainDate(2024, 2, 29), new PlainDate(2024, 12, 31)].every(
        (d) => d.inLeapYear && d.daysInYear === 366,
      ),
      [new PlainDate(2025, 1, 1), new PlainDate(2025, 6, 15), new PlainDate(2025, 12, 31)].every(
        (d) => !d.inLeapYear && d.daysInYear === 365,
      ),
    ],
    expected: [true, true],
  })

  assert({
    given: 'last-day-of-month checks',
    should: 'match day === daysInMonth',
    actual: [
      new PlainDate(2025, 1, 31).day === new PlainDate(2025, 1, 31).daysInMonth,
      new PlainDate(2025, 1, 30).day === new PlainDate(2025, 1, 30).daysInMonth,
      new PlainDate(2025, 2, 28).day === new PlainDate(2025, 2, 28).daysInMonth,
      new PlainDate(2024, 2, 29).day === new PlainDate(2024, 2, 29).daysInMonth,
      new PlainDate(2024, 2, 28).day === new PlainDate(2024, 2, 28).daysInMonth,
      new PlainDate(2025, 4, 30).day === new PlainDate(2025, 4, 30).daysInMonth,
    ],
    expected: [true, false, true, true, false, true],
  })
})

test('PlainDate.weekOfYear - basic, ISO rules, year boundaries, and mid-year', () => {
  const fixtures: Array<[PlainDate, number]> = [
    [new PlainDate(2025, 1, 1), 1],
    [new PlainDate(2025, 1, 6), 2],
    [new PlainDate(2025, 1, 13), 3],
    [new PlainDate(2025, 1, 20), 4],
    [new PlainDate(2025, 1, 27), 5],
    [new PlainDate(2024, 12, 30), 1],
    [new PlainDate(2024, 12, 31), 1],
    [new PlainDate(2025, 12, 29), 1],
    [new PlainDate(2025, 12, 31), 1],
    [new PlainDate(2015, 1, 1), 1],
    [new PlainDate(2015, 1, 4), 1],
    [new PlainDate(2015, 1, 5), 2],
    [new PlainDate(2018, 1, 1), 1],
    [new PlainDate(2018, 1, 7), 1],
    [new PlainDate(2018, 1, 8), 2],
    [new PlainDate(2016, 1, 1), 53],
    [new PlainDate(2016, 1, 4), 1],
    [new PlainDate(2025, 7, 1), 27],
    [new PlainDate(2025, 7, 7), 28],
    [new PlainDate(2025, 10, 1), 40],
    [new PlainDate(2025, 12, 25), 52],
  ]
  for (const [date, expected] of fixtures) {
    assert({ given: date.ymd, should: `be ISO week ${expected}`, actual: date.weekOfYear, expected })
  }
})

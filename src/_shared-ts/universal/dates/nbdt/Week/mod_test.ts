import { assert, test } from '#test'
import { instantNow, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import Week from './mod.ts'

test('Week.of - all input types, extended hours, year boundaries, and rejection', () => {
  const fixtures = [
    { value: new PlainDate(2026, 2, 15), expected: '2026-W07', description: 'PlainDate mid-year' },
    { value: '2026-08-11', expected: '2026-W33', description: 'YMD string' },
    { value: new PlainDateTime('2026-02-15 09:00'), expected: '2026-W07', description: 'PlainDateTime' },
    {
      value: new ZonedDateTime(new PlainDateTime('2026-08-11 10:00'), 'America/New_York'),
      expected: '2026-W33',
      description: 'ZonedDateTime',
    },
    // Extended hours: Sunday 2026-08-16 25:30 stays in W33 (started day), not wall-clock Monday W34
    { value: new PlainDateTime('2026-08-16 25:30'), expected: '2026-W33', description: 'extended hours' },
    // Year-boundary buckets
    { value: '2027-01-01', expected: '2027-W00', description: 'Jan 1 = Friday, ISO W53 of 2026' },
    { value: '2025-12-29', expected: '2025-W53', description: 'Mon Dec 29, overflow: ISO W1 of 2026' },
    { value: '2026-12-28', expected: '2026-W53', description: 'genuine ISO W53 (long year)' },
    { value: '2026-01-01', expected: '2026-W01', description: 'Jan 1 = Thursday, clipped W01' },
    { value: '2024-01-01', expected: '2024-W01', description: 'Jan 1 = Monday, clean start' },
  ]
  for (const { value, expected, description } of fixtures) {
    assert({
      given: `${value.toString()} (${description})`,
      should: `resolve to ${expected}`,
      actual: Week.of(value).toString(),
      expected,
    })
  }

  let threw = false
  try {
    Week.of('08-11')
  } catch {
    threw = true
  }
  assert({ given: 'a partial date string "08-11"', should: 'throw', actual: threw, expected: true })
})

test('Week.from, Week.parse, Week.lastOfYear, and equality', () => {
  const invalid = [
    { year: 2024, number: 0, description: '2024 starts Monday, no W00' },
    { year: 2013, number: 0, description: '2013 starts Tuesday, no W00' },
    { year: 2023, number: 53, description: '2023 ends Sunday, no W53' },
    { year: 2026, number: 54, description: 'beyond any year' },
    { year: 2026, number: 1.5, description: 'non-integer' },
  ]
  for (const { year, number, description } of invalid) {
    let threw = false
    try {
      Week.from(year, number)
    } catch {
      threw = true
    }
    assert({ given: `Week.from(${year}, ${number}) (${description})`, should: 'throw', actual: threw, expected: true })
  }

  // 2012 is the maximal year: leap year starting Sunday → both W00 and W53 exist
  assert({
    given: '2012 W00 and W53',
    should: 'both be valid',
    actual: [Week.from(2012, 0).toString(), Week.from(2012, 53).toString()],
    expected: ['2012-W00', '2012-W53'],
  })

  const parseFixtures = [
    { input: '34', contextYear: 2026, expected: '2026-W34' },
    { input: 'W07', contextYear: 2026, expected: '2026-W07' },
    { input: 'w7', contextYear: 2026, expected: '2026-W07' },
    { input: '2027-W02', contextYear: undefined, expected: '2027-W02' },
    { input: '2027-W00', contextYear: undefined, expected: '2027-W00' },
  ]
  for (const { input, contextYear, expected } of parseFixtures) {
    assert({
      given: `"${input}"`,
      should: `parse to ${expected}`,
      actual: Week.parse(input, contextYear).toString(),
      expected,
    })
  }

  for (const { input, contextYear } of [
    { input: '34', contextYear: undefined },
    { input: '0', contextYear: 2024 },
    { input: '134', contextYear: 2026 },
    { input: 'garbage', contextYear: 2026 },
  ]) {
    let threw = false
    try {
      Week.parse(input, contextYear)
    } catch {
      threw = true
    }
    assert({ given: `invalid "${input}"`, should: 'throw', actual: threw, expected: true })
  }

  assert({
    given: 'years 2026, 2025, 2023, 2021',
    should: 'return lastOfYear 53, 53, 52, 52',
    actual: [Week.lastOfYear(2026), Week.lastOfYear(2025), Week.lastOfYear(2023), Week.lastOfYear(2021)],
    expected: [53, 53, 52, 52],
  })

  assert({
    given: 'same-week dates, boundary pair W53/W00, and single-digit padding',
    should: 'distinguish buckets and zero-pad toString',
    actual: [
      Week.of('2026-08-10').equals(Week.of('2026-08-16')),
      Week.of('2026-12-28').equals(Week.of('2027-01-01')),
      Week.of('2026-02-15').toString(),
    ],
    expected: [true, false, '2026-W07'],
  })
})

test('Week extents and contains across mid-year and year boundaries', () => {
  const mid = Week.of('2026-08-11')
  assert({
    given: '2026-W33 (mid-year)',
    should: 'span Mon 2026-08-10 to Sun 2026-08-16 with identical in-year extents',
    actual: [
      mid.start.ymd,
      mid.end.ymd,
      mid.days.map((d) => d.ymd).join(','),
      `${mid.startInYear.ymd} ${mid.endInYear.ymd}`,
    ],
    expected: [
      '2026-08-10',
      '2026-08-16',
      '2026-08-10,2026-08-11,2026-08-12,2026-08-13,2026-08-14,2026-08-15,2026-08-16',
      '2026-08-10 2026-08-16',
    ],
  })

  const w00 = Week.of('2027-01-01')
  assert({
    given: '2027-W00',
    should: 'cross year line backward and clip in-year to Jan 1 - Jan 3',
    actual: [w00.start.ymd, `${w00.year} ${w00.start.year}`, `${w00.startInYear.ymd} ${w00.endInYear.ymd}`],
    expected: ['2026-12-28', '2027 2026', '2027-01-01 2027-01-03'],
  })

  const w53 = Week.of('2025-12-29')
  assert({
    given: '2025-W53',
    should: 'cross year line forward and clip in-year to Dec 29 - Dec 31',
    actual: [w53.end.ymd, `${w53.startInYear.ymd} ${w53.endInYear.ymd}`],
    expected: ['2026-01-04', '2025-12-29 2025-12-31'],
  })

  const clippedW01 = Week.of('2026-01-01')
  assert({
    given: '2026-W01 (Jan 1 Thursday)',
    should: 'start on Mon 2025-12-29 and clip startInYear to Jan 1',
    actual: [clippedW01.start.ymd, clippedW01.startInYear.ymd],
    expected: ['2025-12-29', '2026-01-01'],
  })

  assert({
    given: 'W53-2026 and W00-2027',
    should: 'share the same true Monday',
    actual: Week.of('2026-12-28').start.equals(Week.of('2027-01-01').start),
    expected: true,
  })

  const containsFixtures = [
    { week: '2026-08-11', date: '2026-08-16', expected: true },
    { week: '2026-08-11', date: '2026-08-17', expected: false },
    { week: '2026-12-28', date: '2026-12-31', expected: true },
    { week: '2026-12-28', date: '2027-01-02', expected: false },
    { week: '2027-01-01', date: '2027-01-02', expected: true },
  ]
  for (const { week, date, expected } of containsFixtures) {
    assert({
      given: `Week.of(${week}).contains(${date})`,
      should: `be ${expected}`,
      actual: Week.of(week).contains(date),
      expected,
    })
  }
})

test('Week navigation - mid-year and year-boundary chains', () => {
  const week = Week.of('2026-08-11')
  assert({
    given: '2026-W33 next() and round-trip previous()',
    should: 'step to 2026-W34 and return',
    actual: [week.next().toString(), week.next().previous().equals(week)],
    expected: ['2026-W34', true],
  })

  const chains = [
    { from: '2026-W52', via: ['2026-W53', '2027-W00', '2027-W01'] },
    { from: '2023-W52', via: ['2024-W01'] },
    { from: '2025-W52', via: ['2025-W53', '2026-W01'] },
    { from: '2021-W52', via: ['2022-W00', '2022-W01'] },
    { from: '2012-W52', via: ['2012-W53', '2013-W01'] },
  ]
  for (const { from, via } of chains) {
    let cur = Week.parse(from)
    const walked: string[] = []
    for (let i = 0; i < via.length; i++) {
      cur = cur.next()
      walked.push(cur.toString())
    }
    for (let i = 0; i < via.length; i++) cur = cur.previous()
    assert({
      given: `${from} stepped forward and back ${via.length}x`,
      should: `walk ${via.join(' -> ')} and return to ${from}`,
      actual: [walked, cur.toString()],
      expected: [via, from],
    })
  }
})

test('instantNow retains UTC seconds and milliseconds', () => {
  assert({
    given: 'a real wall-clock observation',
    should: 'include an explicit UTC zone and three fractional second digits',
    actual: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(instantNow()),
    expected: true,
  })
})

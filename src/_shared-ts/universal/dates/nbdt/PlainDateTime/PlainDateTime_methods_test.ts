import { assert, test } from '#test'
import { YMD } from '#universal/dates/mod.ts'
import formatTime from './_formatTime.ts'
import _parseDateTimeString from './_parseDateTimeString.ts'
import PlainDateTime from './mod.ts'

test('PlainDateTime._formatTime()', () => {
  const fixtures = [
    { input: '13:45', expected: '13:45' },
    { input: 'does not have :', expected: '00:00' },
    { input: '27:3', expected: '27:03' },
    { input: '8:45', expected: '08:45' },
    { input: '8:5', expected: '08:05' },
  ]
  for (const { input, expected } of fixtures) {
    assert({
      given: `an input string: ${input}`,
      should: `return a formatted time: ${expected}`,
      actual: formatTime(input),
      expected,
    })
  }
})

test('PlainDateTime._parseDateTimeString()', () => {
  const [nowYear, nowMonth, nowDay] = YMD(new Date())
  const fixtures = [
    { input: '13:45', expected: [`${nowYear}-${nowMonth}-${nowDay}`, '13:45'] },
    { input: '8:45', expected: [`${nowYear}-${nowMonth}-${nowDay}`, '08:45'] },
    { input: '25:45', expected: [`${nowYear}-${nowMonth}-${nowDay}`, '25:45'] },
    { input: '27:3', expected: [`${nowYear}-${nowMonth}-${nowDay}`, '27:03'] },
    { input: '10 8:45', expected: [`${nowYear}-${nowMonth}-10`, '08:45'] },
    { input: '10 13:45', expected: [`${nowYear}-${nowMonth}-10`, '13:45'] },
    { input: '10 25:45', expected: [`${nowYear}-${nowMonth}-10`, '25:45'] },
    { input: '10 20', expected: [`${nowYear}-${nowMonth}-10`, '20:00'] },
    { input: '2-10 13:45', expected: [`${nowYear}-02-10`, '13:45'] },
    { input: '02-10 13:45', expected: [`${nowYear}-02-10`, '13:45'] },
    { input: '02-10', expected: [`${nowYear}-02-10`, '00:00'] },
    { input: '2023-10-09', expected: ['2023-10-09', '00:00'] },
    { input: '2023-02-10 13:45', expected: ['2023-02-10', '13:45'] },
    { input: '2023-05-01 12:00', expected: ['2023-05-01', '12:00'] },
    // T separator (ISO 8601)
    { input: '2023-02-10T13:45', expected: ['2023-02-10', '13:45'] },
    { input: '2026-02-15T16:39', expected: ['2026-02-15', '16:39'] },
    { input: '2023-10-09T00:00', expected: ['2023-10-09', '00:00'] },
  ]
  for (const { input, expected } of fixtures) {
    assert({
      given: `a valid input string: ${input}`,
      should: `parse to ${expected}`,
      actual: _parseDateTimeString(input),
      expected,
    })
  }
})

test('PlainDateTime.addHours()', () => {
  const fixtures: Array<[string, number, string]> = [
    ['2024-09-16 13:45', 2, '2024-09-16 15:45'],
    ['2024-09-16 13:45', 2.5, '2024-09-16 16:15'],
    ['2024-09-16 23:45', 4, '2024-09-16 27:45'],
  ]
  for (const [dtString, offsetHours, expected] of fixtures) {
    assert({
      given: `${dtString} + ${offsetHours}h`,
      should: `return ${expected}`,
      actual: PlainDateTime.fromString(dtString).addHours(offsetHours).toString(),
      expected,
    })
  }
})

test('PlainDateTime.clone()', () => {
  const fixture = '2025-07-23 09:42'
  const dt = PlainDateTime.fromString(fixture)
  const dtClone = dt.clone()
  assert({
    given: 'a PlainDateTime',
    should: 'return an exact clone that is a different instance',
    actual: [dtClone.toString(), dt !== dtClone],
    expected: [fixture, true],
  })
})

test('PlainDateTime.normalize()', () => {
  const fixtures = [
    {
      name: 'already normalized',
      inputTime: '08:30',
      inputDate: '2025-02-05',
      expected: '2025-02-05 08:30',
      sameInstance: true,
    },
    {
      name: 'extended hours next day (31:11 = 1 day + 7:11)',
      inputTime: '31:11',
      inputDate: '2025-02-05',
      expected: '2025-02-06 07:11',
      sameInstance: false,
    },
    {
      name: 'extended hours multiple days (56:45 = 2 days + 8:45)',
      inputTime: '56:45',
      inputDate: '2025-02-05',
      expected: '2025-02-07 08:45',
      sameInstance: false,
    },
    {
      name: 'exactly 24 hours',
      inputTime: '24:00',
      inputDate: '2025-02-05',
      expected: '2025-02-06 00:00',
      sameInstance: false,
    },
    {
      name: 'negative hours (-1:30)',
      inputTime: '-1:30',
      inputDate: '2025-02-05',
      expected: '2025-02-04 23:30',
      sameInstance: false,
    },
    {
      name: 'large negative hours (-25:15)',
      inputTime: '-25:15',
      inputDate: '2025-02-05',
      expected: '2025-02-03 23:15',
      sameInstance: false,
    },
    {
      name: 'month boundary',
      inputTime: '30:00',
      inputDate: '2025-01-31',
      expected: '2025-02-01 06:00',
      sameInstance: false,
    },
    {
      name: 'year boundary',
      inputTime: '26:30',
      inputDate: '2024-12-31',
      expected: '2025-01-01 02:30',
      sameInstance: false,
    },
  ]

  for (const fixture of fixtures) {
    const dt = new PlainDateTime(fixture.inputTime, fixture.inputDate)
    const normalized = dt.normalize()
    assert({
      given: fixture.name,
      should: `normalize to ${fixture.expected} (sameInstance=${fixture.sameInstance})`,
      actual: [normalized.toString(), normalized === dt],
      expected: [fixture.expected, fixture.sameInstance],
    })
  }
})

test('PlainDateTime.until() and since()', () => {
  assert({
    given: 'two times the same day',
    should: 'measure the minutes between',
    actual: PlainDateTime.fromString('2026-03-15 09:00')
      .until(PlainDateTime.fromString('2026-03-15 09:45'))
      .total('milliseconds'),
    expected: 45 * 60_000,
  })
  assert({
    given: 'times across a day boundary',
    should: 'cross it',
    actual: PlainDateTime.fromString('2026-03-15 23:30')
      .until(PlainDateTime.fromString('2026-03-16 00:30'))
      .total('milliseconds'),
    expected: 60 * 60_000,
  })
  assert({
    given: 'an other earlier than this',
    should: 'be negative',
    actual: PlainDateTime.fromString('2026-03-16 10:00')
      .until(PlainDateTime.fromString('2026-03-15 10:00'))
      .total('hours'),
    expected: -24,
  })
  assert({
    given: 'an extended-hour time and its normalized twin',
    should: 'be the same moment',
    actual: PlainDateTime.fromString('2026-03-15 25:30')
      .until(PlainDateTime.fromString('2026-03-16 01:30'))
      .total('milliseconds'),
    expected: 0,
  })
  assert({
    given: 'a multi-day span',
    should: 'balance to hours (nbdt Duration has no days)',
    actual: PlainDateTime.fromString('2026-03-15 10:00').until(PlainDateTime.fromString('2026-03-17 11:30')).toString(),
    expected: 'PT49H30M',
  })
  assert({
    given: 'a time and one 90 minutes earlier via since()',
    should: 'read positively since it',
    actual: PlainDateTime.fromString('2026-03-15 10:30')
      .since(PlainDateTime.fromString('2026-03-15 09:00'))
      .total('minutes'),
    expected: 90,
  })
})

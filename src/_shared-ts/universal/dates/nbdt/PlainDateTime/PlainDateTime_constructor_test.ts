import { assert, test } from '#test'
import { YMD } from '#universal/dates/mod.ts'
import PlainDate from '../PlainDate/mod.ts'
import PlainDateTime from './mod.ts'

test('PlainDateTime constructor - empty defaults to current local date and time', () => {
  const now = new Date()
  const [nowYear, nowMonth, nowDay] = YMD(now)
  const nowHour = ('0' + now.getHours()).slice(-2)
  const nowMin = ('0' + now.getMinutes()).slice(-2)
  const dt = new PlainDateTime()
  const expected = `${nowYear}-${nowMonth}-${nowDay} ${nowHour}:${nowMin}`

  assert({
    given: 'no input',
    should: `return a valid string representing a PlainDateTime: ${expected}`,
    actual: dt.toString(),
    expected,
  })
})

test('PlainDateTime constructor - single string', () => {
  const [nowYear, nowMonth, nowDay] = YMD(new Date())
  const fixtures = [
    { input: '13:45', expected: `${nowYear}-${nowMonth}-${nowDay} 13:45` },
    { input: '31:45', expected: `${nowYear}-${nowMonth}-${nowDay} 31:45` },
    { input: '10 13:45', expected: `${nowYear}-${nowMonth}-10 13:45` },
    { input: '02-10 13:45', expected: `${nowYear}-02-10 13:45` },
    { input: '2024-02-10 13:45', expected: '2024-02-10 13:45' },
    { input: '2024-02-10', expected: '2024-02-10 00:00' },
  ]

  for (const { input, expected } of fixtures) {
    assert({
      given: `a valid input: ${input}`,
      should: `return a valid string representing a PlainDateTime: ${expected}`,
      actual: new PlainDateTime(input).toString(),
      expected,
    })
  }
})

test('PlainDateTime constructor - two strings', () => {
  const fixtures: Array<[[string, string], string]> = [
    [['12:00', '2024-02-10'], '2024-02-10 12:00'],
    [['9:00', '2024-02-10'], '2024-02-10 09:00'],
  ]

  for (const [[time, date], expected] of fixtures) {
    assert({
      given: `time ${time} and date ${date}`,
      should: `return ${expected}`,
      actual: new PlainDateTime(time, date).toString(),
      expected,
    })
  }
})

test('PlainDateTime constructor - single object', () => {
  const fixtures = [
    { input: { date: '2024-02-10', time: '12:00' }, expected: '2024-02-10 12:00' },
    { input: { date: '2024-02-10' }, expected: '2024-02-10 00:00' },
    { input: { date: '2024-02-10', time: '8:00' }, expected: '2024-02-10 08:00' },
  ]

  for (const { input, expected } of fixtures) {
    assert({
      given: `object input ${JSON.stringify(input)}`,
      should: `return ${expected}`,
      actual: new PlainDateTime(input).toString(),
      expected,
    })
  }
})

test('PlainDateTime constructor - single Date and two Dates', () => {
  const singleFixtures = [
    { input: new Date(2024, 1, 10), expected: '2024-02-10 00:00' },
    { input: new Date(2024, 1, 10, 13, 45), expected: '2024-02-10 13:45' },
  ]
  for (const { input, expected } of singleFixtures) {
    assert({
      given: `a single Date: ${input}`,
      should: `return ${expected}`,
      actual: new PlainDateTime(input).toString(),
      expected,
    })
  }

  const twoDateFixtures: Array<[[Date, Date], string]> = [
    [[new Date(2024, 1, 10, 13, 45), new Date(2024, 1, 10, 13, 45)], '2024-02-10 13:45'],
    [[new Date(2024, 1, 10, 1, 45), new Date(2024, 1, 9, 1, 45)], '2024-02-09 25:45'],
    [[new Date(2024, 1, 10, 7, 45), new Date(2024, 1, 9, 1, 45)], '2024-02-09 31:45'],
  ]
  for (const [[d1, d2], expected] of twoDateFixtures) {
    assert({
      given: `two Dates (${d1}, ${d2})`,
      should: `return ${expected}`,
      actual: new PlainDateTime(d1, d2).toString(),
      expected,
    })
  }
})

test('PlainDateTime constructor - with PlainDate', () => {
  const plainDate = new PlainDate('2025-08-27')
  const dtOnly = new PlainDateTime(plainDate)
  assert({
    given: 'PlainDate only',
    should: 'use midnight, keep the provided date, and expose plainDate',
    actual: [dtOnly.time, dtOnly.date, dtOnly.plainDate === plainDate],
    expected: ['00:00', '2025-08-27', true],
  })

  const dtWithTime = new PlainDateTime('14:30', plainDate)
  assert({
    given: 'time string and PlainDate',
    should: 'use provided time, keep the provided date, and expose plainDate',
    actual: [dtWithTime.time, dtWithTime.date, dtWithTime.plainDate === plainDate],
    expected: ['14:30', '2025-08-27', true],
  })

  const dt = new PlainDateTime('2025-09-01 14:30')
  assert({
    given: 'PlainDateTime with date',
    should: 'provide access to PlainDate fields',
    actual: [dt.plainDate.dayShort, dt.plainDate.dayLong, dt.plainDate.year, dt.plainDate.month, dt.plainDate.day],
    expected: ['Mon', 'Monday', 2025, 9, 1],
  })
})

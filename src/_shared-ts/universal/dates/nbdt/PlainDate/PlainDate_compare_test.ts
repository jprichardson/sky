import { assert, test } from '#test'
import PlainDate from './mod.ts'

test('PlainDate.addDays() - positive, negative, boundaries, immutability, and chaining', () => {
  const fixtures: Array<[string, number, string]> = [
    ['2025-08-27', 5, '2025-09-01'],
    ['2025-08-30', 3, '2025-09-02'],
    ['2025-12-30', 3, '2026-01-02'],
    ['2025-08-27', -5, '2025-08-22'],
    ['2025-09-02', -3, '2025-08-30'],
    ['2026-01-02', -3, '2025-12-30'],
    ['2025-08-27', 0, '2025-08-27'],
    ['2020-02-28', 1, '2020-02-29'],
    ['2020-02-28', 2, '2020-03-01'],
    ['2021-02-28', 1, '2021-03-01'],
    ['2025-01-01', 365, '2026-01-01'],
    ['2025-12-31', -365, '2024-12-31'],
    ['2025-01-31', 31, '2025-03-03'],
    ['2025-02-01', 28, '2025-03-01'],
  ]
  for (const [date, daysToAdd, expected] of fixtures) {
    assert({
      given: `${date} + ${daysToAdd}d`,
      should: `return ${expected}`,
      actual: new PlainDate(date).addDays(daysToAdd).ymd,
      expected,
    })
  }

  const orig = new PlainDate('2025-08-27')
  const added = orig.addDays(5)
  assert({
    given: 'addDays() immutability and chaining',
    should: 'return new instance without mutating original and support chaining',
    actual: [orig !== added, orig.ymd, orig.addDays(5).addDays(3).addDays(-2).ymd],
    expected: [true, '2025-08-27', '2025-09-02'],
  })
})

test('PlainDate.compare() - ordering and Array.sort', () => {
  const fixtures: Array<[string, string, -1 | 0 | 1]> = [
    ['2024-01-15', '2024-01-15', 0],
    ['2024-01-15', '2024-01-16', -1],
    ['2024-01-16', '2024-01-15', 1],
    ['2024-01-15', '2024-02-15', -1],
    ['2024-02-15', '2024-01-15', 1],
    ['2023-12-31', '2024-01-01', -1],
    ['2024-01-01', '2023-12-31', 1],
    ['2020-02-29', '2020-03-01', -1],
  ]
  for (const [a, b, expected] of fixtures) {
    assert({
      given: `${a} vs ${b}`,
      should: `return ${expected}`,
      actual: PlainDate.compare(new PlainDate(a), new PlainDate(b)),
      expected,
    })
  }

  const dates = [
    new PlainDate('2024-03-15'),
    new PlainDate('2024-01-01'),
    new PlainDate('2023-12-31'),
    new PlainDate('2024-03-15'),
    new PlainDate('2024-02-28'),
  ]
  assert({
    given: 'unsorted PlainDates',
    should: 'sort ascending and descending',
    actual: [
      [...dates].sort(PlainDate.compare).map((d) => d.toString()),
      [...dates].sort((a, b) => PlainDate.compare(b, a)).map((d) => d.toString()),
    ],
    expected: [
      ['2023-12-31', '2024-01-01', '2024-02-28', '2024-03-15', '2024-03-15'],
      ['2024-03-15', '2024-03-15', '2024-02-28', '2024-01-01', '2023-12-31'],
    ],
  })
})

test('PlainDate.equals() - value equality, reflexivity, and symmetry', () => {
  const fixtures: Array<[PlainDate, PlainDate, boolean]> = [
    [new PlainDate('2025-08-27'), new PlainDate('2025-08-27'), true],
    [new PlainDate('2025-08-27'), new PlainDate('2025-08-28'), false],
    [new PlainDate('2025-08-27'), new PlainDate(2025, 8, 27), true],
    [new PlainDate('2025-08-27'), new PlainDate(new Date(2025, 7, 27)), true],
    [new PlainDate('2025-08-27'), new PlainDate('2024-08-27'), false],
    [new PlainDate('2025-08-27'), new PlainDate('2025-09-27'), false],
    [new PlainDate('2025-08-27'), new PlainDate('2025-08-26'), false],
    [new PlainDate('2020-02-29'), new PlainDate('2020-02-29'), true],
  ]
  for (const [d1, d2, expected] of fixtures) {
    assert({ given: `${d1.ymd} vs ${d2.ymd}`, should: `return ${expected}`, actual: d1.equals(d2), expected })
  }

  const a = new PlainDate('2025-08-27')
  const b = new PlainDate('2025-08-27')
  assert({
    given: 'reflexivity and symmetry',
    should: 'hold',
    actual: [a.equals(a), a.equals(b) === b.equals(a)],
    expected: [true, true],
  })
})

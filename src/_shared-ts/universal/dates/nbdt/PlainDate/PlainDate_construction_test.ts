import { assert, test } from '#test'
import PlainDate from './mod.ts'

test('PlainDate constructor - valid inputs and factory methods', () => {
  const today = new Date()
  const todayExpected = { year: today.getFullYear(), month: today.getMonth() + 1, day: today.getDate() }

  const fixtures: Array<{
    description: string
    input: any[]
    expected: { year: number; month: number; day: number; ymd?: string }
  }> = [
    { description: 'no arguments returns today', input: [], expected: todayExpected },
    {
      description: 'full YMD string',
      input: ['2025-08-27'],
      expected: { year: 2025, month: 8, day: 27, ymd: '2025-08-27' },
    },
    {
      description: 'partial date - day only (27)',
      input: ['27'],
      expected: { year: todayExpected.year, month: todayExpected.month, day: 27 },
    },
    {
      description: 'partial date - month and day (8-27)',
      input: ['8-27'],
      expected: { year: todayExpected.year, month: 8, day: 27 },
    },
    {
      description: 'from Date object',
      input: [new Date(2025, 7, 27)],
      expected: { year: 2025, month: 8, day: 27, ymd: '2025-08-27' },
    },
    {
      description: 'from components',
      input: [2025, 8, 27],
      expected: { year: 2025, month: 8, day: 27, ymd: '2025-08-27' },
    },
    {
      description: 'leap year date',
      input: ['2020-02-29'],
      expected: { year: 2020, month: 2, day: 29, ymd: '2020-02-29' },
    },
    {
      description: 'end of year',
      input: ['2025-12-31'],
      expected: { year: 2025, month: 12, day: 31, ymd: '2025-12-31' },
    },
    {
      description: 'beginning of year',
      input: ['2025-01-01'],
      expected: { year: 2025, month: 1, day: 1, ymd: '2025-01-01' },
    },
  ]

  for (const { description, input, expected } of fixtures) {
    // @ts-ignore - intentionally testing various input combinations
    const d = new PlainDate(...input)
    assert({
      given: description,
      should: 'populate year, month, day (and ymd when fixed)',
      actual: expected.ymd ? [d.year, d.month, d.day, d.ymd] : [d.year, d.month, d.day],
      expected: expected.ymd
        ? [expected.year, expected.month, expected.day, expected.ymd]
        : [expected.year, expected.month, expected.day],
    })
  }

  assert({
    given: 'PlainDate.fromString and PlainDate.today',
    should: 'create expected PlainDates',
    actual: [PlainDate.fromString('2025-08-27').ymd, PlainDate.today().ymd],
    expected: [
      '2025-08-27',
      `${todayExpected.year}-${String(todayExpected.month).padStart(2, '0')}-${String(todayExpected.day).padStart(2, '0')}`,
    ],
  })
})

test('PlainDate constructor - invalid inputs throw', () => {
  const invalid: Array<[string, any[]]> = [
    ['Feb 30 string', ['2025-02-30']],
    ['Feb 30 components', [2025, 2, 30]],
    ['month 13', [2025, 13, 1]],
    ['day 32', [2025, 1, 32]],
    ['non-leap Feb 29', ['2021-02-29']],
  ]
  for (const [desc, input] of invalid) {
    let matched = false
    try {
      // @ts-ignore - intentionally testing invalid inputs
      new PlainDate(...input)
    } catch (error) {
      matched = /Invalid date/.test((error as Error).message)
    }
    assert({ given: desc, should: 'throw Invalid date error', actual: matched, expected: true })
  }
})

test('PlainDate.from() - valid inputs, copy identity, and error cases', () => {
  const valid = [
    { desc: 'object', input: { year: 2025, month: 10, day: 1 }, expected: '2025-10-01' },
    { desc: 'YMD string', input: '2025-10-01', expected: '2025-10-01' },
    { desc: 'MM-DD string', input: '10-01', expected: `${new Date().getFullYear()}-10-01` },
    { desc: 'Date object', input: new Date(2025, 9, 1), expected: '2025-10-01' },
    { desc: 'PlainDate copy', input: new PlainDate(2025, 10, 1), expected: '2025-10-01' },
    { desc: 'object leading zeros', input: { year: 2025, month: 1, day: 5 }, expected: '2025-01-05' },
    { desc: 'object Dec 31', input: { year: 2025, month: 12, day: 31 }, expected: '2025-12-31' },
    { desc: 'object leap day', input: { year: 2024, month: 2, day: 29 }, expected: '2024-02-29' },
    { desc: 'object string values', input: { year: '2025', month: '10', day: '15' }, expected: '2025-10-15' },
    { desc: 'object padded strings', input: { year: '2025', month: '01', day: '05' }, expected: '2025-01-05' },
    { desc: 'object mixed values', input: { year: 2025, month: '03', day: 21 }, expected: '2025-03-21' },
  ]
  for (const { desc, input, expected } of valid) {
    assert({ given: desc, should: `return ${expected}`, actual: PlainDate.from(input as any).ymd, expected })
  }

  const original = new PlainDate(2025, 10, 1)
  const copy = PlainDate.from(original)
  assert({
    given: 'PlainDate.from(existing)',
    should: 'return a distinct equal instance',
    actual: [copy !== original, copy.equals(original)],
    expected: [true, true],
  })

  const badInputs: any[] = [
    123,
    { year: 2025, month: 2, day: 30 },
    { year: 2025, month: 0, day: 15 },
    { year: 2025, month: 13, day: 15 },
    { year: 2025, month: 10, day: 0 },
    { year: 2025, month: 10, day: 32 },
    { year: 2025, month: 2, day: 29 },
  ]
  for (const input of badInputs) {
    let threw = false
    try {
      PlainDate.from(input)
    } catch {
      threw = true
    }
    assert({ given: `invalid ${JSON.stringify(input)}`, should: 'throw', actual: threw, expected: true })
  }
})

test('PlainDate.toDate() and toString()', () => {
  const dateFixtures = [
    { plainDate: new PlainDate('2025-08-27'), expected: [2025, 7, 27, 0, 0, 0, 0] },
    { plainDate: new PlainDate('2020-02-29'), expected: [2020, 1, 29, 0, 0, 0, 0] },
    { plainDate: new PlainDate('2025-12-31'), expected: [2025, 11, 31, 0, 0, 0, 0] },
    { plainDate: new PlainDate('2025-01-01'), expected: [2025, 0, 1, 0, 0, 0, 0] },
  ]
  for (const { plainDate, expected } of dateFixtures) {
    const d = plainDate.toDate()
    assert({
      given: plainDate.ymd,
      should: 'convert to midnight local Date',
      actual: [
        d.getFullYear(),
        d.getMonth(),
        d.getDate(),
        d.getHours(),
        d.getMinutes(),
        d.getSeconds(),
        d.getMilliseconds(),
      ],
      expected,
    })
  }

  const p = new PlainDate('2025-08-27')
  const d1 = p.toDate()
  const d2 = p.toDate()
  assert({
    given: 'calling toDate() twice',
    should: 'return distinct equal Date instances',
    actual: [d1 !== d2, d1.getTime() === d2.getTime()],
    expected: [true, true],
  })

  const strFixtures = [
    [new PlainDate('2025-08-27'), '2025-08-27'],
    [new PlainDate('2025-01-05'), '2025-01-05'],
    [new PlainDate('2020-02-29'), '2020-02-29'],
    [new PlainDate('2025-12-31'), '2025-12-31'],
    [new PlainDate('2025-01-01'), '2025-01-01'],
    [new PlainDate(new Date(2025, 0, 5)), '2025-01-05'],
    [new PlainDate(2025, 3, 9), '2025-03-09'],
  ] as const
  for (const [pd, expected] of strFixtures) {
    assert({
      given: expected,
      should: 'match toString() and ymd',
      actual: [pd.toString(), pd.ymd],
      expected: [expected, expected],
    })
  }
})

import { assert, test } from '#test'
import Duration from './mod.ts'

test('Duration constructor - defaults, values, and validation', () => {
  const zero = new Duration()
  assert({
    given: 'no args',
    should: 'default to zero',
    actual: [zero.hours, zero.minutes, zero.seconds],
    expected: [0, 0, 0],
  })

  const d = new Duration(1, 30, 15)
  assert({
    given: '1, 30, 15',
    should: 'store values',
    actual: [d.hours, d.minutes, d.seconds],
    expected: [1, 30, 15],
  })

  for (const bad of [1.5, NaN]) {
    let threw = false
    try {
      new Duration(bad)
    } catch {
      threw = true
    }
    assert({ given: `invalid hours ${bad}`, should: 'throw', actual: threw, expected: true })
  }
})

test('Duration.from - objects, instances, ISO strings, and rejection', () => {
  assert({
    given: '{ hours: 2, minutes: 15 }',
    should: 'create Duration',
    actual: Duration.from({ hours: 2, minutes: 15 }).total('minutes'),
    expected: 135,
  })
  assert({
    given: 'Duration instance',
    should: 'copy',
    actual: Duration.from(new Duration(1, 30, 0)).total('minutes'),
    expected: 90,
  })

  const parseFixtures = [
    { input: 'PT1H', expected: [1, 0, 0] },
    { input: 'PT30M', expected: [0, 30, 0] },
    { input: 'PT1H30M', expected: [1, 30, 0] },
    { input: 'PT90S', expected: [0, 0, 90] },
    { input: 'PT1H30M15S', expected: [1, 30, 15] },
    { input: '-PT1H', expected: [-1, 0, 0] },
    { input: 'pt2h', expected: [2, 0, 0] },
  ]
  for (const { input, expected } of parseFixtures) {
    const d = Duration.from(input)
    assert({ given: input, should: 'parse hours/minutes/seconds', actual: [d.hours, d.minutes, d.seconds], expected })
  }

  for (const bad of ['PT', 'nope']) {
    let threw = false
    try {
      Duration.from(bad)
    } catch {
      threw = true
    }
    assert({ given: `"${bad}"`, should: 'throw', actual: threw, expected: true })
  }
})

test('Duration arithmetic - add, subtract, negated, abs, balanced', () => {
  assert({
    given: '1h + 30m',
    should: 'total 90m',
    actual: new Duration(1, 0, 0).add(new Duration(0, 30, 0)).total('minutes'),
    expected: 90,
  })
  assert({
    given: '2h - 30m',
    should: 'total 90m',
    actual: new Duration(2, 0, 0).subtract(new Duration(0, 30, 0)).total('minutes'),
    expected: 90,
  })
  const neg = new Duration(1, 30, 0).negated()
  assert({ given: '1h30m negated', should: 'be -1h -30m', actual: [neg.hours, neg.minutes], expected: [-1, -30] })

  const abs = new Duration(-1, -30, 0).abs()
  assert({ given: '-1h -30m abs', should: 'be 1h 30m', actual: [abs.hours, abs.minutes], expected: [1, 30] })

  const b1 = new Duration(0, 90, 0).balanced()
  assert({
    given: '90m balanced',
    should: 'be 1h 30m 0s',
    actual: [b1.hours, b1.minutes, b1.seconds],
    expected: [1, 30, 0],
  })

  const b2 = new Duration(0, 0, 3661).balanced()
  assert({
    given: '3661s balanced',
    should: 'be 1h 1m 1s',
    actual: [b2.hours, b2.minutes, b2.seconds],
    expected: [1, 1, 1],
  })
})

test('Duration sign, blank, total, toString, and toJSON', () => {
  assert({
    given: 'positive, zero, and negative durations',
    should: 'report signs 1, 0, -1 and blank status',
    actual: [
      new Duration(1).sign,
      new Duration().sign,
      new Duration(-1).sign,
      new Duration().blank,
      new Duration(0, 1).blank,
    ],
    expected: [1, 0, -1, true, false],
  })

  assert({
    given: 'durations converted via total()',
    should: 'return minutes, hours, and seconds',
    actual: [
      new Duration(1, 30, 0).total('minutes'),
      new Duration(0, 90, 0).total('hours'),
      new Duration(1, 0, 0).total('seconds'),
    ],
    expected: [90, 1.5, 3600],
  })

  const strFixtures = [
    { d: new Duration(1, 30, 0), expected: 'PT1H30M' },
    { d: new Duration(), expected: 'PT0S' },
    { d: new Duration(0, 90, 0), expected: 'PT1H30M' },
    { d: new Duration(1, 0, 15), expected: 'PT1H15S' },
    { d: new Duration(-1, 0, 0), expected: '-PT1H' },
    { d: new Duration(0, 0, 3661), expected: 'PT1H1M1S' },
  ]
  for (const { d, expected } of strFixtures) {
    assert({ given: expected, should: `format as "${expected}"`, actual: d.toString(), expected })
  }

  const d = new Duration(1, 30, 0)
  assert({ given: '1h 30m', should: 'match toString in toJSON', actual: d.toJSON(), expected: d.toString() })
})

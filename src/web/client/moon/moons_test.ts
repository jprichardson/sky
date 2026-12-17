import { assert, test } from '#test'
import { moonLook, moonYear } from './moons.ts'

test('the row of moons begins with the first month Sky counted and starts over each year', () => {
  const won = { month: '2031-11', day: '2031-11-12', answered: 14 }
  const first = moonYear('2031-11', '2031-12-22', [won])
  const second = moonYear('2031-11', '2033-01-02', [won])
  assert({
    given: 'a first month in November, then December of that year and January two years on',
    should: 'show November to October, with the moon won and tonight’s month marked',
    actual: {
      first: [first.length, first[0], first[1], first[11].month],
      second: [second[0].month, second[0].moon, second.findIndex((slot) => slot.tonight)],
      names: [moonLook('2031-12-22').name, moonLook('2032-06').name],
    },
    expected: {
      first: [
        12,
        { month: '2031-11', moon: won, tonight: false },
        { month: '2031-12', moon: null, tonight: true },
        '2032-10',
      ],
      second: ['2032-11', null, 2],
      names: ['Cold', 'Strawberry'],
    },
  })
})

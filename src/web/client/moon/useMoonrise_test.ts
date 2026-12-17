import { assert, test } from '#test'
import { moonRises } from './useMoonrise.ts'

test('the whole-screen moon rises again only after five more answers, and afresh each day', () => {
  const now = (answered: number) => ({ day: '2031-12-22', answered })
  assert({
    given: 'a list cleared after 4 answers, after 5, again at 9 and at 10, and the next day',
    should: 'rise at 5 and at 10, and forget the day before',
    actual: [
      moonRises(now(4), null),
      moonRises(now(5), null),
      moonRises(now(9), now(5)),
      moonRises(now(10), now(5)),
      moonRises({ day: '2031-12-23', answered: 5 }, now(30)),
    ],
    expected: [false, true, false, true, true],
  })
})

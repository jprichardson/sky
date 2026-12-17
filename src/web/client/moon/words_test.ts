import { assert, test } from '#test'
import { bannerWords, moonLine, moonriseLine } from './words.ts'

const tonight = (answered: number, best?: number) => ({
  day: '2031-12-22',
  answered,
  since: '2031-11',
  moons: [
    { month: '2031-11', day: '2031-11-12', answered: 50 },
    ...(best ? [{ month: '2031-12', day: '2031-12-20', answered: best }] : []),
  ],
})

test('the banner says what tonight is for', () => {
  assert({
    given: 'a month with no moon yet, one whose best day tonight could pass, and one it could not',
    should: 'offer the moon, a bigger one, or another',
    actual: [
      bannerWords(tonight(26), 4),
      bannerWords(tonight(26, 29), 4).line,
      bannerWords(tonight(26, 30), 4).line,
      bannerWords(tonight(30), 0),
      bannerWords(tonight(30, 8), 0).line,
      bannerWords(tonight(3, 8), 0).line,
    ],
    expected: [
      { title: 'to go', line: 'and December’s Cold Moon is yours' },
      'for your biggest Cold Moon yet',
      'for another Cold Moon',
      { title: 'All 30 answered', line: 'Stay clear until you leave and the Cold Moon is yours' },
      'Stay clear until you leave for your biggest Cold Moon yet',
      'Stay clear until you leave for another Cold Moon',
    ],
  })
})

test('small numbers read as a person would say them', () => {
  assert({
    given: 'one, two and three answered messages',
    should: 'avoid “All 1” and “All 2”',
    actual: [
      [1, 2, 3].map((count) => bannerWords(tonight(count), 0).title),
      [1, 2, 3].map(moonLine),
      moonriseLine(tonight(1)),
    ],
    expected: [
      ['Everyone answered', 'Both answered', 'All 3 answered'],
      ['The one message that came in got an answer.', 'Both messages got an answer.', 'All 3 messages got an answer.'],
      'One message needed an answer today. If nobody’s waiting when you leave tonight, the Cold Moon is yours.',
    ],
  })
})

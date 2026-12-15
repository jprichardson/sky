import { assert, test } from '#test'
import { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'
import { checkinDayRange } from './checkinContext.ts'
import { planDayRange } from './planContext.ts'
import { parseRefineQuestions } from './refineQuestions.ts'

test('planDayRange spans previous week plus completed days of target week', () => {
  const midWeek = planDayRange(Week.from(2026, 33), new PlainDate(2026, 8, 12))
  const futureWeek = planDayRange(Week.from(2026, 34), new PlainDate(2026, 8, 16))
  assert({
    given: 'mid-week W33 on Wed vs future W34 on Sun',
    should: 'include W32 + Mon–Tue for mid-week and W33 Mon–Sat for future week',
    actual: [
      `${midWeek.length}: ${midWeek[0].ymd} .. ${midWeek.at(-1)!.ymd}`,
      `${futureWeek.length}: ${futureWeek[0].ymd} .. ${futureWeek.at(-1)!.ymd}`,
    ],
    expected: ['9: 2026-08-03 .. 2026-08-11', '6: 2026-08-10 .. 2026-08-15'],
  })
})

test('checkinDayRange covers Monday through today within the week, all seven days after, and none before', () => {
  const week = Week.from(2026, 10) // Mon 2026-03-02 – Sun 2026-03-08
  const fmt = (days: PlainDate[]) => (days.length ? `${days.length}: ${days[0].ymd} .. ${days.at(-1)!.ymd}` : '0')
  assert({
    given: 'Tuesday mid-week, Monday start, Thursday after completion, and before week start',
    should: 'return exact inclusive ranges',
    actual: [
      fmt(checkinDayRange(week, new PlainDate(2026, 3, 3))),
      fmt(checkinDayRange(week, new PlainDate(2026, 3, 2))),
      fmt(checkinDayRange(week, new PlainDate(2026, 3, 12))),
      fmt(checkinDayRange(week, new PlainDate(2026, 2, 25))),
    ],
    expected: ['2: 2026-03-02 .. 2026-03-03', '1: 2026-03-02 .. 2026-03-02', '7: 2026-03-02 .. 2026-03-08', '0'],
  })
})

test('parseRefineQuestions strips markers, ignores blanks, and caps at six', () => {
  const parsed = parseRefineQuestions(
    'Is the restructure decision this week or next?\n' +
      '- Does the board update land before or after Thursday?\n' +
      '2. Keep the dashboard goal if the vendor date slips?\n',
  )
  const capped = parseRefineQuestions(['q1?', 'q2?', 'q3?', 'q4?', 'q5?', 'q6?', 'q7?', 'q8?'].join('\n'))
  assert({
    given: 'mixed plain/bulleted/numbered lines, blank text, and eight lines',
    should: 'strip list markers, return empty for blanks, and keep at most six questions',
    actual: [parsed, parseRefineQuestions('  \n \n').length, `${capped.length}: ${capped[5]}`],
    expected: [
      [
        'Is the restructure decision this week or next?',
        'Does the board update land before or after Thursday?',
        'Keep the dashboard goal if the vendor date slips?',
      ],
      0,
      '6: q6?',
    ],
  })
})

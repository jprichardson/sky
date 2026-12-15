import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import PlainDate from '#shared/universal/dates/nbdt/PlainDate/mod.ts'
import { assert, test } from '#test'
import extractDayItems from './_extractDayItems.ts'

test('extractDayItems combines matching legacy and modern recurring sections and returns empty when none match', () => {
  const doc = ListDocument.fromMarkdown(`# Recurring Tasks

## EVERY DAY
- Legacy daily task

## EVERY-DAY
- New daily task

## Monday
- Legacy Monday task

## EVERY-MON
- New Monday task

## MONTHLY-FIRST-MON
- First Monday task

## Tuesday
- Tuesday task

## MONTHLY-15
- Mid-month task
`)
  const firstMonday = new PlainDate(2025, 1, 6)
  const wednesday13 = new PlainDate(2025, 1, 13) // Monday the 13th — neither Tuesday nor MONTHLY-15

  const onlyUnmatchedDoc = ListDocument.fromMarkdown(`# Recurring Tasks

## Tuesday
- Tuesday task

## MONTHLY-15
- Mid-month task
`)

  assert({
    given: 'a ListDocument mixing legacy and modern headings on matching vs non-matching dates',
    should: 'collect every matching section across both systems and return [] when nothing matches',
    actual: [extractDayItems(doc, firstMonday).sort(), extractDayItems(onlyUnmatchedDoc, wednesday13)],
    expected: [
      ['First Monday task', 'Legacy Monday task', 'Legacy daily task', 'New Monday task', 'New daily task'].sort(),
      [],
    ],
  })
})

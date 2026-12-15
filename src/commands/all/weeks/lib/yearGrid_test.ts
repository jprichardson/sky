import picocolors from 'picocolors'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { buildYearGrid, renderYearGrid } from './yearGrid.ts'

const plain = picocolors.createColors(false)
const ansi = picocolors.createColors(true)

function monthWeekNumbers(year: number): number[][] {
  return buildYearGrid(year)
    .flatMap((q) => q.months)
    .map((m) => m.weeks.map((w) => w.number))
}

test('buildYearGrid buckets ISO W53, clips W00 to Jan 1-3, and handles 54-week leap years', () => {
  const jan2027 = buildYearGrid(2027)[0].months[0]
  const weeks2012 = buildYearGrid(2012).flatMap((q) => q.months.flatMap((m) => m.weeks))

  assert({
    given: '2026 (genuine ISO W53), 2027 (W00 = Jan 1-3), and 2012 (54-week leap year)',
    should: 'place each week under the month of its first in-year day and clip edge weeks to the year',
    actual: {
      months2026: monthWeekNumbers(2026),
      jan2027Weeks: jan2027.weeks.map((w) => w.number),
      w00Range2027: `${jan2027.weeks[0].startInYear.ymd}..${jan2027.weeks[0].endInYear.ymd}`,
      count2012: weeks2012.length,
      lastWeek2012: `${weeks2012.at(-1)!.number}:${weeks2012.at(-1)!.startInYear.ymd}..${weeks2012.at(-1)!.endInYear.ymd}`,
    },
    expected: {
      months2026: [
        [1, 2, 3, 4, 5],
        [6, 7, 8, 9],
        [10, 11, 12, 13, 14],
        [15, 16, 17, 18],
        [19, 20, 21, 22],
        [23, 24, 25, 26, 27],
        [28, 29, 30, 31],
        [32, 33, 34, 35, 36],
        [37, 38, 39, 40],
        [41, 42, 43, 44],
        [45, 46, 47, 48, 49],
        [50, 51, 52, 53],
      ],
      jan2027Weeks: [0, 1, 2, 3, 4],
      w00Range2027: '2027-01-01..2027-01-03',
      count2012: 54,
      lastWeek2012: '53:2012-12-31..2012-12-31',
    },
  })
})

test('renderYearGrid highlights today only when today falls inside the rendered year', () => {
  const today = new PlainDate(2026, 8, 15)
  const current = renderYearGrid(2026, { today, colors: ansi }).join('\n')
  const other = renderYearGrid(2025, { today, colors: ansi }).join('\n')
  const plain2012 = renderYearGrid(2012, { colors: plain })[0]

  assert({
    given: 'a date inside vs outside the rendered year and a 54-week year header',
    should: 'highlight and show now only for the matching year and report the full week count',
    actual: [
      current.includes('\x1b[42m'),
      current.includes('W33'),
      other.includes('\x1b[42m'),
      other.includes('now'),
      plain2012.includes('54 weeks'),
    ],
    expected: [true, true, false, false, true],
  })
})

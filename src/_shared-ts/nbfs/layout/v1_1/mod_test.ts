import * as path from 'node:path'
import { assert, test } from '#test'
import dayDir from './dayDir.ts'
import dayFile, { FILE_DAY } from './dayFile.ts'
import parseDateFromDayPath from './parseDateFromDayPath.ts'
import parseTimePath from './parseTimePath.ts'
import weekDir from './weekDir.ts'

const abs = (rel: string) => path.join('/some/base/path', rel)

test('v1_1 layout path builders - dayDir, weekDir, dayFile, and validation', () => {
  const fixtures: Record<string, { week: string[]; day: string[] }> = {
    '2019-04-05': { week: ['2019', '04', '01-07'], day: ['2019', '04', '01-07', '04-05'] },
    '2021-05-31': { week: ['2021', '05', '31-06'], day: ['2021', '05', '31-06', '05-31'] },
    '2021-06-06': { week: ['2021', '05', '31-06'], day: ['2021', '05', '31-06', '06-06'] },
    '2022-01-01': { week: ['2022', '01', '01-02'], day: ['2022', '01', '01-02', '01-01'] },
    '2022-01-02': { week: ['2022', '01', '01-02'], day: ['2022', '01', '01-02', '01-02'] },
    '2022-03-21': { week: ['2022', '03', '21-27'], day: ['2022', '03', '21-27', '03-21'] },
    '2022-03-27': { week: ['2022', '03', '21-27'], day: ['2022', '03', '21-27', '03-27'] },
    '2022-04-02': { week: ['2022', '03', '28-03'], day: ['2022', '03', '28-03', '04-02'] },
    '2022-09-01': { week: ['2022', '08', '29-04'], day: ['2022', '08', '29-04', '09-01'] },
    '2022-09-05': { week: ['2022', '09', '05-11'], day: ['2022', '09', '05-11', '09-05'] },
    '2022-12-31': { week: ['2022', '12', '26-31'], day: ['2022', '12', '26-31', '12-31'] },
    '2023-01-01': { week: ['2023', '01', '01-01'], day: ['2023', '01', '01-01', '01-01'] },
  }

  for (const [date, { week, day }] of Object.entries(fixtures)) {
    assert({
      given: `date ${date}`,
      should: 'build matching weekDir and dayDir',
      actual: [weekDir(date), dayDir(date)],
      expected: [path.join(...week), path.join(...day)],
    })
  }

  assert({
    given: 'dayFile for 2022-03-27',
    should: 'append day.md to dayDir',
    actual: dayFile('2022-03-27'),
    expected: path.join('2022', '03', '21-27', '03-27', FILE_DAY),
  })

  for (const input of ['2022/03/21', 'March 21 2022', '21-03-2022', '2022-3-21']) {
    let threw = false
    try {
      dayDir(input)
    } catch {
      threw = true
    }
    assert({ given: `invalid date format "${input}"`, should: 'throw', actual: threw, expected: true })
  }
})

test('parseDateFromDayPath - parses day paths, rejects invalid paths, and arbitrates year boundary', () => {
  const fixtures = [
    { path: path.join('time', '2019', '04', '01-07', '04-05', 'day.md'), expected: '2019-04-05' },
    { path: path.join('time', '2021', '05', '31-06', '05-31', 'meeting-with-bob.md'), expected: '2021-05-31' },
    { path: path.join('time', '2021', '05', '31-06', '06-06', 'standup.md'), expected: '2021-06-06' },
    { path: path.join('time', '2022', '01', '01-02', '01-01', 'day.md'), expected: '2022-01-01' },
    { path: path.join('time', '2022', '01', '01-02', '01-02', 'notes', 'project-ideas.md'), expected: '2022-01-02' },
    { path: path.join('time', '2022', '03', '21-27', '03-21', 'day.md'), expected: '2022-03-21' },
    { path: path.join('time', '2022', '03', '21-27', '03-27', 'event-conference.md'), expected: '2022-03-27' },
    { path: path.join('time', '2022', '03', '28-03', '04-02', 'day.md'), expected: '2022-04-02' },
    { path: path.join('time', '2022', '08', '29-04', '09-01', 'team-sync.md'), expected: '2022-09-01' },
    { path: path.join('time', '2022', '12', '26-31', '12-31', 'day.md'), expected: '2022-12-31' },
    { path: path.join('time', '2023', '01', '01-01', '01-01', 'subfolder', 'nested-note.md'), expected: '2023-01-01' },
  ]
  for (const f of fixtures) {
    assert({
      given: f.path,
      should: `parse to ${f.expected}`,
      actual: parseDateFromDayPath(abs(f.path)).toString(),
      expected: f.expected,
    })
  }

  const invalidPaths = [
    '/some/path/without/time/directory.md',
    '/some/path/time/2022/03/day.md',
    '/some/path/time/2022/day.md',
    '/some/path/time/2022/03/21-27/21/day.md',
    '/some/path/time/2022/03/28-03/x02/day.md',
  ]
  for (const invalidPath of invalidPaths) {
    let didThrow = false
    try {
      parseDateFromDayPath(invalidPath)
    } catch {
      didThrow = true
    }
    assert({ given: invalidPath, should: 'throw', actual: didThrow, expected: true })
  }

  assert({
    given: 'year-boundary paths under previous vs own year',
    should: 'resolve both to 2026-01-02',
    actual: [
      parseDateFromDayPath('time/2025/12/29-04/01-02/day.md').toString(),
      parseDateFromDayPath('time/2026/12/29-04/01-02/day.md').toString(),
    ],
    expected: ['2026-01-02', '2026-01-02'],
  })
})

test('parseTimePath - day, week, month, year, and malformed paths', () => {
  const dayFixtures = [
    { path: 'time/2019/04/01-07/04-05/day.md', expected: '2019-04-05' },
    { path: 'time/2021/05/31-06/05-31/meeting-with-bob.md', expected: '2021-05-31' },
    { path: 'time/2021/05/31-06/06-06/standup.md', expected: '2021-06-06' },
    { path: 'time/2022/01/01-02/01-02/notes/project-ideas.md', expected: '2022-01-02' },
    { path: 'time/2022/03/28-03/04-02/day.md', expected: '2022-04-02' },
    { path: 'time/2022/08/29-04/09-01/team-sync.md', expected: '2022-09-01' },
    { path: 'time/2022/12/26-31/12-31/day.md', expected: '2022-12-31' },
    { path: 'time/2023/01/01-01/01-01/day.md', expected: '2023-01-01' },
  ]
  for (const f of dayFixtures) {
    const full = abs(f.path)
    const result = parseTimePath(full)
    assert({
      given: `day path ${f.path}`,
      should: `classify as day ${f.expected} and agree with parseDateFromDayPath`,
      actual: result?.kind === 'day' && [
        [result.date, result.start, result.end].map(String).join(' '),
        result.date.toString() === parseDateFromDayPath(full).toString(),
      ],
      expected: [`${f.expected} ${f.expected} ${f.expected}`, true],
    })
  }

  const spanFixtures = [
    { path: 'time/2022/03/21-27/week.md', kind: 'week', start: '2022-03-21', end: '2022-03-27' },
    { path: 'time/2022/03/21-27/summary.md', kind: 'week', start: '2022-03-21', end: '2022-03-27' },
    { path: 'time/2022/03/28-03/week.md', kind: 'week', start: '2022-03-28', end: '2022-04-03' },
    { path: 'time/2022/12/26-31/week.md', kind: 'week', start: '2022-12-26', end: '2022-12-31' },
    { path: 'time/2023/01/01-01/week.md', kind: 'week', start: '2023-01-01', end: '2023-01-01' },
    { path: 'time/2022/03/notes.md', kind: 'month', start: '2022-03-01', end: '2022-03-31' },
    { path: 'time/2022/02/notes.md', kind: 'month', start: '2022-02-01', end: '2022-02-28' },
    { path: 'time/2022/12/notes.md', kind: 'month', start: '2022-12-01', end: '2022-12-31' },
    { path: 'time/2022/goals.md', kind: 'year', start: '2022-01-01', end: '2022-12-31' },
  ]
  for (const f of spanFixtures) {
    const result = parseTimePath(abs(f.path))
    assert({
      given: `${f.kind} path ${f.path}`,
      should: `classify as ${f.kind} ${f.start} - ${f.end}`,
      actual: result && `${result.kind} ${result.start} ${result.end}`,
      expected: `${f.kind} ${f.start} ${f.end}`,
    })
  }

  const nullPaths = [
    '/some/path/without/a/marker/directory.md',
    '/some/base/time',
    '/some/base/time/2022',
    '/some/base/time/2022/03',
    '/some/base/time/2022/03/21-27',
    '/some/base/time/2022/03/21-27/03-21',
    '/some/base/time/2022/03/21-27/notes/x.md',
    '/some/base/time/2022/03/21-29/week.md',
    '/some/base/time/2022/13/01-07/week.md',
    '/some/base/time/2022/03/21-27/21/day.md',
    '/some/base/time/2022/03/28-03/x02/day.md',
    '/some/base/time/twenty22/03/21-27/week.md',
  ]
  for (const p of nullPaths) {
    assert({ given: p, should: 'return null', actual: parseTimePath(p), expected: null })
  }
})

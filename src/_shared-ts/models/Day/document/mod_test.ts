import * as path from 'node:path'
import { readDir, readTextFile, readTextFileSync } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { parseMeetingEntry } from './meetings.ts'

const __dirname = new URL('.', import.meta.url).pathname
const DIR_MD_FIXTURES = path.join(__dirname, 'markdown', '_fixtures')

test('DayDocument.fromMarkdown - parses YAML with day data', () => {
  const markdown = `---
started: 09:00
ended: 5h 30m
tags: work; productive
---

# **2025-07-31 - Thu**

## Tasks Complete
- [x] Write tests
- [x] Review code`

  const day = DayDocument.fromMarkdown(markdown)

  assert({ actual: typeof day.yaml.started, expected: 'string' })
  assert({ actual: day.yaml.started, expected: '09:00' })
  assert({ actual: day.yaml.ended, expected: '5h 30m' })
  assert({ actual: day.yaml.tags, expected: 'work; productive' })
})

test('Day - extracts day from markdown title', () => {
  const markdown = `---
started: 08:30
---

# **2025-07-15 - Mon**

Daily notes here.`

  const day = DayDocument.fromMarkdown(markdown)

  assert({
    given: 'a day document',
    should: 'have a PlainDate day property',
    actual: day.day instanceof PlainDate,
    expected: true,
  })
  assert({ actual: day.YMD, expected: '2025-07-15' })
  // July 15, 2025 is actually a Tuesday
  assert({ actual: day.dayWordShort, expected: 'Tue' })
})

test('Day - started property returns DateTime', () => {
  const markdown = `---
started: 09:30
---

# **2025-07-31 - Thu**`

  const day = DayDocument.fromMarkdown(markdown)
  const started = day.started

  assert({
    given: 'a day with started time',
    should: 'return a ZonedDateTime',
    actual: started instanceof ZonedDateTime,
    expected: true,
  })
  assert({ actual: started?.time, expected: '09:30' })
})

test('Day - ended property calculates from duration', () => {
  const markdown = `---
started: 09:00
ended: 8h
---

# **2025-07-31 - Thu**`

  const day = DayDocument.fromMarkdown(markdown)
  const ended = day.ended

  assert({
    given: 'a day with ended duration',
    should: 'return a ZonedDateTime',
    actual: ended instanceof ZonedDateTime,
    expected: true,
  })
  // Started at 09:00, worked 8 hours, should end at 17:00
  assert({ actual: ended?.time, expected: '17:00' })
})

test('DayDocument.constructor - creates from PlainDate', () => {
  const day = new DayDocument({ day: PlainDate.from('2025-07-31') })

  assert({ actual: day.YMD, expected: '2025-07-31' })
  assert({ actual: day.markdown.includes('# **2025-07-31 - Thu**'), expected: true })
})

test('DayDocument.constructor - creates from YAML object', () => {
  const yamlObj = {
    started: '10:00',
    tags: 'meeting; planning',
    notes: 'Important day',
  }

  const day = new DayDocument({ yaml: yamlObj, day: PlainDate.from('2025-07-31') })

  assert({ actual: day.yaml.started, expected: '10:00' })
  assert({ actual: day.yaml.tags, expected: 'meeting; planning' })
  assert({ actual: day.yaml.notes, expected: 'Important day' })
})

test('DayDocument.setStarted - updates YAML', () => {
  const day = new DayDocument({ day: PlainDate.from('2025-07-31') })
  const when = new PlainDateTime('09:15', '2025-07-31')

  const updated = day.setStarted(when)

  assert({ actual: updated.yaml.started, expected: '09:15' })
})

test('DayDocument.setEnded - calculates duration', () => {
  const markdown = `---
started: 09:00
tz: America/Chicago
---

# **2025-07-31 - Thu**`

  const day = DayDocument.fromMarkdown(markdown)
  const endTime = new ZonedDateTime(new PlainDateTime('17:30', '2025-07-31'), 'America/Chicago')

  const updated = day.setEnded(endTime)

  // Check the actual format returned by hoursToDurationString
  assert({ actual: updated.yaml.ended, expected: '8.5h' })
})

test('Day - tags property returns TagSet', () => {
  const markdown = `---
tags: work; coding; testing
---

# **2025-07-31 - Thu**`

  const day = DayDocument.fromMarkdown(markdown)
  const tags = day.tags

  assert({
    given: 'a day with tags',
    should: 'return a TagSet instance',
    actual: tags instanceof TagSet,
    expected: true,
  })
  assert({ actual: tags.has('work'), expected: true })
  assert({ actual: tags.has('coding'), expected: true })
  assert({ actual: tags.has('testing'), expected: true })
})

test(`${DayDocument.name}.started`, () => {
  const FIXTURE1 = `
---
started: 08:11
---

# **2025-02-05 - Wed**
`

  const day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    given: 'A day fixture',
    should: 'return the started value',
    actual: day.started?.date,
    expected: '2025-02-05',
  })

  assert({
    given: 'A day fixture',
    should: 'return the started value',
    actual: day.started?.time,
    expected: '08:11',
  })
})

test(`${DayDocument.name}.started`, () => {
  const FIXTURE1 = `
---
---

# **2025-02-05 - Wed**
`

  const day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    given: 'A day fixture without started',
    should: 'return undefined',
    actual: day.started,
    expected: undefined,
  })
})

test(`${DayDocument.name}.started`, () => {
  const FIXTURE1 = `
---
started: 11:20
---

# **2025-02-05 - Wed**
`

  const day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    // yaml 1.1 would make 11:20 be the time in minutes
    given: 'A day fixture with a number old yaml parsers will fuckup to a number',
    should: 'return the started value',
    actual: day.started?.time,
    expected: '11:20',
  })
})

test(`${DayDocument.name}.setStarted()`, () => {
  const FIXTURE1 = `
---
started: 08:11
---

# **2025-02-05 - Wed**
`

  let day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    given: 'A day fixture',
    should: 'return the started value',
    actual: day.started?.time,
    expected: '08:11',
  })

  day = day.setStarted(new PlainDateTime('10:10', day.YMD))

  assert({
    given: 'A day fixture',
    should: 'return the started value',
    actual: day.started?.time,
    expected: '10:10',
  })
})

test(`${DayDocument.name}.setStarted()`, () => {
  const FIXTURE1 = `
---
---

# **2025-02-05 - Wed**
`

  let day = DayDocument.fromMarkdown(FIXTURE1)

  day = day.setStarted()

  const now = new PlainDateTime()

  assert({
    given: 'A day fixture',
    should: 'return the started value',
    actual: day.started?.time,
    expected: now.time,
  })
})

test(`${DayDocument.name}.ended`, () => {
  const FIXTURE1 = `
---
started: 08:11
ended: 23h
tz: America/Chicago
---

# **2025-02-05 - Wed**
`

  const day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    given: 'A day fixture',
    should: 'return the ended value',
    actual: day.ended?.toString(),
    expected: '2025-02-06 07:11 America/Chicago',
  })
})

test(`${DayDocument.name}.ended`, () => {
  const FIXTURE1 = `
---
started: 08:11
---

# **2025-02-05 - Wed**
`

  const day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    given: 'A day fixture without ended field',
    should: 'return undefined',
    actual: day.ended,
    expected: undefined,
  })
})

test(`${DayDocument.name}.ended`, () => {
  const FIXTURE1 = `
---
ended: 25h
---

# **2025-02-05 - Wed**
`

  const day = DayDocument.fromMarkdown(FIXTURE1)

  assert({
    given: 'A day fixture without started field',
    should: 'return undefined',
    actual: day.ended,
    expected: undefined,
  })
})

test(`${DayDocument.name}.setEnded()`, () => {
  const FIXTURE1 = `
---
started: 08:11
tz: America/Chicago
---

# **2025-02-05 - Wed**
`

  let day = DayDocument.fromMarkdown(FIXTURE1)

  let ended = new ZonedDateTime('2025-02-06 09:11', 'America/Chicago')
  day = day.setEnded(ended)

  assert({
    given: 'A day fixture and setting the end',
    should: 'return the same ended value',
    actual: day.ended?.toString(),
    expected: ended.toString(),
  })

  assert({
    given: 'A day fixture and setting the end',
    should: 'return the same ended value',
    actual: '1d 1h',
    expected: day.yaml['ended'],
  })

  ended = new ZonedDateTime('2025-02-06 10:11', 'America/New_York')
  day = day.setEnded(ended)

  assert({
    given: 'A day fixture and setting the end with a different tz',
    should: 'return the same ended value',
    actual: '1d 1h',
    expected: day.yaml['ended'],
  })
})

test('DayDocument.timezone - returns IANA timezone when set', () => {
  const fixture = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-with-timezone.md'))
  const day = DayDocument.fromMarkdown(fixture)

  assert({
    given: 'a day with tz set to Asia/Hong_Kong',
    should: 'return Asia/Hong_Kong',
    actual: day.timezone,
    expected: 'Asia/Hong_Kong',
  })
})

test('DayDocument.timezone - returns default when timezone not set', () => {
  const fixture = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-without-timezone.md'))
  const day = DayDocument.fromMarkdown(fixture)

  assert({
    given: 'a day without tz in YAML',
    should: 'return default timezone America/Chicago',
    actual: day.timezone,
    expected: 'America/Chicago',
  })
})

test('DayDocument.timezone - returns default with empty YAML', () => {
  const fixture = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-empty-yaml.md'))
  const day = DayDocument.fromMarkdown(fixture)

  assert({
    given: 'a day with empty YAML header',
    should: 'return default timezone America/Chicago',
    actual: day.timezone,
    expected: 'America/Chicago',
  })
})

test('DayDocument.timezone - handles no YAML header', () => {
  const markdown = `# **2024-03-15 - Fri**

## Personal Complete

- Did something`

  const day = DayDocument.fromMarkdown(markdown)

  assert({
    given: 'a day with no YAML header at all',
    should: 'return default timezone America/Chicago',
    actual: day.timezone,
    expected: 'America/Chicago',
  })
})

test('DayDocument.timezone - timezone persists through updates', () => {
  const fixture = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-with-timezone.md'))
  let day = DayDocument.fromMarkdown(fixture)

  // Make some other update to the day
  day = day.updateYaml({ ended: '8h 30m' })

  assert({
    given: 'a day with timezone that gets other YAML updates',
    should: 'preserve the timezone',
    actual: day.timezone,
    expected: 'Asia/Hong_Kong',
  })
})

test('DayDocument.setTimezone - updates tz field', () => {
  const day = new DayDocument({
    day: PlainDate.from('2024-03-15'),
    yaml: { tz: 'America/Chicago' },
  })

  const updatedDay = day.setTimezone('Europe/London')

  assert({
    given: 'a day with Chicago timezone',
    should: 'update to London timezone',
    actual: updatedDay.timezone,
    expected: 'Europe/London',
  })
})

test('DayDocument.setTimezone - returns new instance', () => {
  const day = new DayDocument({
    day: PlainDate.from('2024-03-15'),
    yaml: { tz: 'America/Chicago' },
  })

  const updatedDay = day.setTimezone('Europe/London')

  assert({
    given: 'setTimezone called on a day',
    should: 'return a different instance',
    actual: day !== updatedDay,
    expected: true,
  })

  assert({
    given: 'original day',
    should: 'remain unchanged',
    actual: day.timezone,
    expected: 'America/Chicago',
  })
})

test('day meetings include inline notes and linked files, excluding plans and other captures', () => {
  const day = DayDocument.fromMarkdown(`---
date: 2026-01-27
---
## Professional Complete
- 10:00 > Jane Doe Zoom -> discussed next steps
- 11:00 > Alex Chen In Person -> [Planning](actions/meetings/planning.md)
- 12:00 > Jane Doe Slack -> sent a message
- 13:00 > Notes -> wrote a note
- 25:30 > Jane Doe FT Audio -> late call
## Professional Incomplete
- 14:00 > Jane Doe Zoom -> planned call
`)
  assert({
    given: 'inline and linked meetings among other day entries',
    should: 'extract only completed meetings, retaining notes and optional links',
    actual: day.meetings,
    expected: [
      {
        time: '10:00',
        who: 'Jane Doe',
        medium: 'Zoom',
        title: 'Jane Doe Zoom',
        notes: 'discussed next steps',
        path: null,
      },
      {
        time: '11:00',
        who: 'Alex Chen',
        medium: 'In Person',
        title: 'Planning',
        notes: '[Planning](actions/meetings/planning.md)',
        path: 'actions/meetings/planning.md',
      },
      {
        time: '25:30',
        who: 'Jane Doe',
        medium: 'FT Audio',
        title: 'Jane Doe FT Audio',
        notes: 'late call',
        path: null,
      },
    ],
  })
})

test('meeting entries retain parenthesized and legacy durations, including extended hours', () => {
  const entries = [
    '10:15(45m) > Jane Doe In Person -> Reviewed the launch plan',
    '10:15 45m > Jane Doe In Person -> Reviewed the launch plan',
    '25:15 (1h 30m) > Jane Doe Phone -> Reviewed the launch plan',
  ]
  assert({
    given: 'meeting notes with minute, compound and legacy durations',
    should: 'retain the time, duration, participant, medium and notes',
    actual: entries.map(parseMeetingEntry),
    expected: entries.map((_, index) => ({
      time: index === 2 ? '25:15' : '10:15',
      minutes: index === 2 ? 90 : 45,
      who: 'Jane Doe',
      medium: index === 2 ? 'Phone' : 'In Person',
      title: index === 2 ? 'Jane Doe Phone' : 'Jane Doe In Person',
      notes: 'Reviewed the launch plan',
      path: null,
    })),
  })
  assert({
    given: 'invalid lengths and ordinary activities containing an arrow',
    should: 'not classify them as meetings',
    actual: [
      '10:15(soon) > Jane Doe In Person -> Reviewed the launch plan',
      '10:15(0m) > Jane Doe In Person -> Reviewed the launch plan',
      '10:15(45m) > Draft -> Revised the launch plan',
    ].map(parseMeetingEntry),
    expected: [null, null, null],
  })
})

for await (const dirEntry of readDir(DIR_MD_FIXTURES)) {
  if (dirEntry.isFile) {
    const file = path.join(DIR_MD_FIXTURES, dirEntry.name)
    test(`${DayDocument.name} markdown roundtrip: ${dirEntry.name}`, async () => {
      const expected = await readTextFile(file)
      const actual = DayDocument.fromMarkdown(expected).toMarkdown()
      assert({
        given: `Markdown from ${dirEntry.name}`,
        should: 'roundtrip convert into Day()',
        expected,
        actual,
      })
    })
  }
}

test(`${DayDocument.name} - integration - incomplete`, () => {
  const fixtureTodos = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-todos-with-links.md'))
  const fixtureIncomplete = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-incomplete-with-links.md'))

  const dayTodos = DayDocument.fromMarkdown(fixtureTodos)
  const dayIncomplete = DayDocument.fromMarkdown(fixtureIncomplete)

  assert({ expected: fixtureTodos, actual: dayTodos.toMarkdown() })
  assert({ expected: fixtureIncomplete, actual: dayIncomplete.toMarkdown() })

  const listDayTodos = dayTodos.lists.find((list) => list.title === 'Professional Todos')
  if (!listDayTodos) throw new Error('Expected list "Professional Todos"')

  const listDayNotDone = listDayTodos.filter(DayDocument.isItemNotDone)
  const listDayDone = listDayTodos.filter(DayDocument.isItemDone)

  const actualDayIncomplete = dayTodos
    .replaceList('Professional Todos', listDayDone)
    .addList(listDayNotDone.update({ title: 'Professional Incomplete' }))

  assert({
    given: 'A todo list of incomplete items',
    should: 'place the incomplete items in "Incomplete"',
    actual: actualDayIncomplete.toMarkdown(),
    expected: fixtureIncomplete,
  })
})

test(`${DayDocument.name}: empty collections`, async () => {
  const emptyItemsMarkdown = await readTextFile(path.join(DIR_MD_FIXTURES, 'day-standard-empty-items.md'))
  const dayEmptyItems = DayDocument.fromMarkdown(emptyItemsMarkdown)

  assert({
    given: 'has empty collections',
    should: 'should return 0 size',
    expected: 0,
    actual: dayEmptyItems.lists.reduce((sum, dic) => dic.size + sum, 0),
  })
})

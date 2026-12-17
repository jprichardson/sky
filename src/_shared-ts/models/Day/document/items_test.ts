import * as path from 'node:path'
import readTextFileSync from '#shared/fs/readTextFileSync.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const __dirname = new URL('.', import.meta.url).pathname
const DIR_FIXTURES = path.join(__dirname, 'fixtures')
const DIR_MD_FIXTURES = path.join(__dirname, 'markdown', '_fixtures')

const loadFixture = (name: string): string => readTextFileSync(path.join(DIR_FIXTURES, name))

// =============================================================================
// addCompleteItem
// =============================================================================

test('DayDocument.addCompleteItem() adds item to existing Complete list', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-full-structure.md'))
  const result = day.addCompleteItem('New complete item', { time: '10:00' })

  const completeList = result.lists.find((l) => l.title === 'Professional Complete')

  assert({
    given: 'a day with existing Professional Complete list',
    should: 'add item to existing list',
    actual: completeList?.items.includes('10:00 > New complete item'),
    expected: true,
  })
})

test('DayDocument.addCompleteItem() writes a parenthesized length attached to the time', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-full-structure.md'))
  const result = day.addCompleteItem('Planted the beds', { time: '08:30', length: '90m' })

  assert({
    given: 'an entry with a length',
    should: 'attach the parenthesized length to the time before the arrow',
    actual: result.lists
      .find((l) => l.title === 'Professional Complete')
      ?.items.includes('08:30(90m) > Planted the beds'),
    expected: true,
  })
})

test('DayDocument.addCompleteItem() creates list after Reminders when list does not exist', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-full-structure.md'))
  // Remove the Complete lists to test creation
  const dayWithoutComplete = DayDocument.fromMarkdown(
    day
      .toMarkdown()
      .replace(/## Professional Complete[\s\S]*?(?=##|$)/, '')
      .replace(/## Personal Complete[\s\S]*?(?=##|$)/, ''),
  )
  const result = dayWithoutComplete.addCompleteItem('New complete item', { time: '11:00' })

  const remindersIndex = result.lists.findIndex((l) => l.title === 'Reminders')
  const completeIndex = result.lists.findIndex((l) => l.title === 'Professional Complete')

  assert({
    given: 'a day with Reminders but no Complete list',
    should: 'create Complete list after Reminders',
    actual: completeIndex === remindersIndex + 1,
    expected: true,
  })
})

test('DayDocument.addCompleteItem() creates list at end when no Reminders exist', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-with-todos-no-reminders.md'))
  // Remove Complete lists if any
  const dayWithoutComplete = DayDocument.fromMarkdown(day.toMarkdown().replace(/## .*Complete[\s\S]*?(?=##|$)/g, ''))
  const result = dayWithoutComplete.addCompleteItem('New complete item', { time: '12:00' })

  const completeIndex = result.lists.findIndex((l) => l.title === 'Professional Complete')

  assert({
    given: 'a day without Reminders or Complete lists',
    should: 'create Complete list at the end',
    actual: completeIndex === result.lists.length - 1,
    expected: true,
  })
})

test('DayDocument.addCompleteItem() respects category parameter', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-only-complete.md'))
  const result = day.addCompleteItem('Personal complete', { time: '13:00', category: 'Personal' })

  const personalComplete = result.lists.find((l) => l.title === 'Personal Complete')

  assert({
    given: 'category "Personal"',
    should: 'add to Personal Complete list',
    actual: personalComplete?.items.includes('13:00 > Personal complete'),
    expected: true,
  })
})

test('DayDocument.addCompleteItem() prepends time to item', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-full-structure.md'))
  const result = day.addCompleteItem('Meeting with team', { time: '14:30' })

  const completeList = result.lists.find((l) => l.title === 'Professional Complete')

  assert({
    given: 'a time in options',
    should: 'prepend time to the item',
    actual: completeList?.items.includes('14:30 > Meeting with team'),
    expected: true,
  })
})

test('DayDocument.addCompleteItem() adds item with link to existing list', () => {
  const day = DayDocument.fromMarkdown(loadFixture('day-with-links.md'))
  const links = new Map([['complete-link', { href: 'https://example.com/done', label: 'complete-link' }]])
  const result = day.addCompleteItem('Finished task [complete-link][]', { time: '15:00', links })

  assert({
    given: 'an item with a reference link',
    should: 'add the link to the document',
    actual: result.links.has('complete-link'),
    expected: true,
  })
})

const ARRAY_REDUCER = (map: Record<string, string>, fileName: string): Record<string, string> => {
  return Object.assign(map, { [fileName]: readTextFileSync(path.join(DIR_MD_FIXTURES, fileName)) })
}

const ADD_DAY_FIXTURES = [
  'day-standard-empty-items.md',
  'day-standard-one-item.md',
  'day-standard-two-items.md',
  'day-standard-three-items.md',
  'day-one-collection.md',
].reduce(ARRAY_REDUCER, {})

test(`${DayDocument.name}.addDayItems()`, () => {
  const dayEmptyItems = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-standard-empty-items.md'])
  const dayOneItem = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-standard-one-item.md'])

  assert({
    given: 'has collection',
    should: 'should add',
    expected: dayOneItem.toMarkdown(),
    actual: dayEmptyItems.addItem('Professional Complete', '15:00 > Inbox zero').toMarkdown(),
  })
})

test(`${DayDocument.name}.addDayItems()`, () => {
  const given = 'has no item collections'
  const should = 'add one empty collection'

  const dayOneCollection = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-one-collection.md'])
  const day = new DayDocument({ day: PlainDate.from('2022-09-30') })

  assert({
    given,
    should,
    expected: dayOneCollection.toMarkdown(),
    actual: day.addList('Professional Complete').toMarkdown(),
  })
})

test(`${DayDocument.name}.addDayItems()`, () => {
  const given = 'day w/ collection w/ one item and one item is added'
  const should = 'should add the one item making for two items'

  const dayOneCollection = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-standard-one-item.md'])
  const dayTwoCollection = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-standard-two-items.md'])

  const dayWithNewItem = dayOneCollection.addItem('Professional Complete', '16:00 > Call w/ Bob')

  assert({
    given,
    should,
    expected: dayTwoCollection.toMarkdown(),
    actual: dayWithNewItem.toMarkdown(),
  })
})

test(`${DayDocument.name}.addDayItems() - sort`, () => {
  const given = 'day w/ collection w/ one item and two items are added'
  const should = 'should add the two items making for a total of three items'

  const dayOneCollection = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-standard-one-item.md'])
  const dayThreeCollection = DayDocument.fromMarkdown(ADD_DAY_FIXTURES['day-standard-three-items.md'])

  let dayWithNew = dayOneCollection.addItem('Professional Complete', '17:00 > Call w/ Sarah')
  dayWithNew = dayWithNew.addItem('Professional Complete', '16:00 > Call w/ Bob')

  assert({
    given,
    should,
    expected: dayThreeCollection.toMarkdown(),
    actual: dayWithNew.toMarkdown(),
  })
})

// =============================================================================
// getCompleteItem
// =============================================================================

const dayWithSlackItems = `
# **2026-01-28 - Tue**

## Professional Complete
- 09:00 > Kai to #general Slack -> [discussed roadmap](actions/messages/slack_Kevin_discussed-roadmap.md)
- 10:30 > Alice Slack -> [quick update](actions/messages/slack_Alice_quick-update.md)
- 14:00 > Meeting with team -> [standup](actions/meetings/standup.md)
`

test('DayDocument.getCompleteItem() finds item by exact key', () => {
  const day = DayDocument.fromMarkdown(dayWithSlackItems)
  const result = day.getCompleteItem('09:00 > Kai to #general Slack')

  assert({
    given: 'a day with Slack items and exact key match',
    should: 'return the matching item ref',
    actual: result?.path,
    expected: 'actions/messages/slack_Kevin_discussed-roadmap.md',
  })
})

test('DayDocument.getCompleteItem() returns full CompleteItemRef structure', () => {
  const day = DayDocument.fromMarkdown(dayWithSlackItems)
  const result = day.getCompleteItem('09:00 > Kai to #general Slack')

  assert({
    given: 'a matching item',
    should: 'return key, link, path, title, and raw',
    actual: {
      key: result?.key,
      link: result?.link,
      path: result?.path,
      title: result?.title,
      hasRaw: !!result?.raw,
    },
    expected: {
      key: '09:00 > Kai to #general Slack',
      link: '[discussed roadmap](actions/messages/slack_Kevin_discussed-roadmap.md)',
      path: 'actions/messages/slack_Kevin_discussed-roadmap.md',
      title: 'discussed roadmap',
      hasRaw: true,
    },
  })
})

test('DayDocument.getCompleteItem() returns undefined for non-matching key', () => {
  const day = DayDocument.fromMarkdown(dayWithSlackItems)
  const result = day.getCompleteItem('09:00 > Bob Slack')

  assert({
    given: 'a key that does not exist',
    should: 'return undefined',
    actual: result,
    expected: undefined,
  })
})

test('DayDocument.getCompleteItem() respects category filter', () => {
  const dayWithCategories = `
# **2026-01-28 - Tue**

## Professional Complete
- 09:00 > Kai Slack -> [work stuff](actions/messages/slack_Kevin.md)

## Personal Complete
- 09:00 > Kai Slack -> [personal stuff](actions/messages/slack_Kevin_personal.md)
`
  const day = DayDocument.fromMarkdown(dayWithCategories)

  const professionalResult = day.getCompleteItem('09:00 > Kai Slack', 'Professional')
  const personalResult = day.getCompleteItem('09:00 > Kai Slack', 'Personal')

  assert({
    given: 'same key in different categories',
    should: 'return item from specified category',
    actual: [professionalResult?.title, personalResult?.title],
    expected: ['work stuff', 'personal stuff'],
  })
})

// =============================================================================
// setCompleteItem
// =============================================================================

test('DayDocument.setCompleteItem() replaces existing item', () => {
  const day = DayDocument.fromMarkdown(dayWithSlackItems)
  const result = day.setCompleteItem(
    '09:00 > Kai to #general Slack',
    '[updated summary](actions/messages/slack_Kevin_updated.md)',
    { time: '09:00', category: 'Professional' },
  )

  const completeList = result.lists.find((l) => l.title === 'Professional Complete')
  const hasOld = completeList?.items.some((i) => i.includes('discussed roadmap'))
  const hasNew = completeList?.items.some((i) => i.includes('updated summary'))

  assert({
    given: 'an existing item key',
    should: 'replace old item with new one',
    actual: { hasOld, hasNew },
    expected: { hasOld: false, hasNew: true },
  })
})

test('DayDocument.setCompleteItem() adds new item when key not found', () => {
  const day = DayDocument.fromMarkdown(dayWithSlackItems)
  const result = day.setCompleteItem('11:00 > Bob Slack', '[new message](actions/messages/slack_Bob.md)', {
    time: '11:00',
    category: 'Professional',
  })

  const completeList = result.lists.find((l) => l.title === 'Professional Complete')
  const hasNew = completeList?.items.some((i) => i.includes('Bob Slack'))

  assert({
    given: 'a key that does not exist',
    should: 'add new item',
    actual: hasNew,
    expected: true,
  })
})

test('DayDocument.setCompleteItem() maintains item count when replacing', () => {
  const day = DayDocument.fromMarkdown(dayWithSlackItems)
  const completeListBefore = day.lists.find((l) => l.title === 'Professional Complete')
  const countBefore = completeListBefore?.items.length ?? 0

  const result = day.setCompleteItem(
    '09:00 > Kai to #general Slack',
    '[updated](actions/messages/slack_Kevin_updated.md)',
    { time: '09:00', category: 'Professional' },
  )

  const completeListAfter = result.lists.find((l) => l.title === 'Professional Complete')
  const countAfter = completeListAfter?.items.length ?? 0

  assert({
    given: 'replacing an existing item',
    should: 'keep the same item count',
    actual: countAfter,
    expected: countBefore,
  })
})

const DELETE_DAY = `---
date: 2026-03-30
---

# **2026-03-30 - Mon**

## Professional Commitments

- 11:00 > Review [the deck][deck] with Jane

## Professional Todos

- Draft the Q2 roadmap
- File the expense report
- Book the venue

## Reminders

- Water the plants

## Personal Complete
-

[deck]: https://example.com/atlas-deck
`

test({ name: 'DayDocument.deleteItem - takes one line out, every other byte untouched, and says where it was' }, () => {
  const deleted = DayDocument.deleteItem(DELETE_DAY, 'Professional Todos', 'File the expense report')

  assert({
    given: 'the middle todo deleted by its list and text',
    should: 'drop exactly that line, keep the rest of the file byte for byte, and report it was second',
    actual: deleted.kind === 'written' ? { content: deleted.content, at: deleted.at } : deleted.kind,
    expected: { content: DELETE_DAY.replace('- File the expense report\n', ''), at: 1 },
  })
})

test({ name: "DayDocument.deleteItem - a list's last item leaves a bare slot, so the list stays a list" }, () => {
  const deleted = DayDocument.deleteItem(DELETE_DAY, 'Reminders', 'Water the plants')
  const content = deleted.kind === 'written' ? deleted.content : ''

  assert({
    given: 'the only reminder deleted',
    should:
      'leave the heading with a bare `-` under it — the empty list the template writes — which still parses as a list',
    actual: {
      content,
      lists: DayDocument.fromMarkdown(content).lists.map((l) => `${l.title}(${l.size})`),
    },
    expected: {
      content: DELETE_DAY.replace('- Water the plants', '-'),
      lists: ['Professional Commitments(1)', 'Professional Todos(3)', 'Reminders(0)', 'Personal Complete(0)'],
    },
  })
})

test({ name: 'DayDocument.deleteItem - a struck item is found by its text, marks ignored' }, () => {
  const struck = DayDocument.toggleItem(
    DELETE_DAY,
    'Professional Commitments',
    '11:00 > Review [the deck][deck] with Jane',
    true,
  )
  const content = struck.kind === 'written' ? struck.content : ''
  const deleted = DayDocument.deleteItem(
    content,
    'Professional Commitments',
    '11:00 > Review [the deck][deck] with Jane',
  )

  assert({
    given: 'a commitment struck, then deleted by its plain text',
    should: 'take the struck line out and keep the link definition',
    actual: deleted.kind === 'written' ? deleted.content : deleted.kind,
    expected: DELETE_DAY.replace('- 11:00 > Review [the deck][deck] with Jane', '-'),
  })
})

test({ name: 'DayDocument.deleteItem - a miss is named, never a neighbour struck' }, () => {
  assert({
    given: 'a text that is not there, and a list that is not there',
    should: 'answer missing for both, writing nothing',
    actual: [
      DayDocument.deleteItem(DELETE_DAY, 'Professional Todos', 'A line that is not there').kind,
      DayDocument.deleteItem(DELETE_DAY, 'Personal Todos', 'Water the plants').kind,
    ],
    expected: ['missing', 'missing'],
  })
})

test({ name: 'DayDocument.restoreItem - undoes a delete byte for byte, at the place reported' }, () => {
  const deleted = DayDocument.deleteItem(DELETE_DAY, 'Professional Todos', 'File the expense report')
  const content = deleted.kind === 'written' ? deleted.content : ''
  const at = deleted.kind === 'written' ? deleted.at : -1
  const restored = DayDocument.restoreItem(content, 'Professional Todos', 'File the expense report', at)

  assert({
    given: 'the deleted todo put back where it was',
    should: 'give back the original file exactly',
    actual: restored.kind === 'written' ? restored.content : restored.kind,
    expected: DELETE_DAY,
  })
})

test({ name: 'DayDocument.restoreItem - the bare slot gives way to the item coming back' }, () => {
  const deleted = DayDocument.deleteItem(DELETE_DAY, 'Reminders', 'Water the plants')
  const content = deleted.kind === 'written' ? deleted.content : ''
  const restored = DayDocument.restoreItem(content, 'Reminders', 'Water the plants', 0)

  assert({
    given: 'the only reminder deleted and then restored',
    should: 'replace the slot with the item — the original file exactly',
    actual: restored.kind === 'written' ? restored.content : restored.kind,
    expected: DELETE_DAY,
  })
})

test(
  { name: 'DayDocument.restoreItem - past the end lands last; already there is unchanged; no list is missing' },
  () => {
    const shorter = DELETE_DAY.replace('- Book the venue\n', '')
    const pastEnd = DayDocument.restoreItem(shorter, 'Professional Todos', 'Book the venue', 7)

    assert({
      given: 'a place beyond the list, an item still in its list, and a list that is not there',
      should: 'append for the first, write nothing for the second, and name the missing list',
      actual: [
        pastEnd.kind === 'written' ? pastEnd.content : pastEnd.kind,
        DayDocument.restoreItem(DELETE_DAY, 'Professional Todos', 'Book the venue', 2).kind,
        DayDocument.restoreItem(DELETE_DAY, 'Personal Todos', 'Book the venue', 0).kind,
      ],
      expected: [DELETE_DAY, 'unchanged', 'missing'],
    })
  },
)

const IS_ITEM_DONE_FIXTURES: [string, boolean][] = [
  ['~~Ask Sam about Alice reporting to Jane~~', true],
  ['18:00 > ~~projects/Daily-Spanish -> Do lesson~~', true],
  ['09:00 > Go to the super market', false],
  ['23:00 > ~~Go to the super market~~', true],
  ['Do my laundry', false],
  ['~~Do my laundry~~', true],
  ['09:30 > ~~Review Atlas~~\n<!-- sky-item: 2031-03-16_083000_Review-Atlas -->', true],
  ['Review Atlas\n~~Earlier plan~~', false],
]

test(`${DayDocument.name}#isItemDone()`, () => {
  for (const [task, status] of IS_ITEM_DONE_FIXTURES) {
    assert({
      given: `Task: ${task}}`,
      should: `Should return ${status}`,
      expected: status,
      actual: DayDocument.isItemDone(task),
    })
  }
})

const EMPTY_ITEMS_MARKDOWN = readTextFileSync(path.join(DIR_MD_FIXTURES, 'day-standard-empty-items.md'))

test(`${DayDocument.name}.addDayItems()`, () => {
  const day = DayDocument.fromMarkdown(EMPTY_ITEMS_MARKDOWN)

  assert({
    expected: ['Personal Commitments', 'Personal Complete', 'Professional Commitments', 'Professional Complete'],
    actual: day.lists.map((dic) => dic.title),
  })
})

const TOGGLE_DAY = `---
date: 2026-03-30
---

# **2026-03-30 - Mon**

## Professional Commitments

- 11:00 > Review [the deck][deck] with Jane

## Professional Todos

- Draft the Q2 roadmap
- File the expense report

## Reminders

- Water the plants

[deck]: https://example.com/atlas-deck
`

test({ name: 'DayDocument.toggleItem - strikes one line in place, every other byte untouched' }, () => {
  const struck = DayDocument.toggleItem(TOGGLE_DAY, 'Professional Todos', 'File the expense report', true)

  assert({
    given: 'a todo checked in a blank-line-spelled day',
    should: 'strike exactly that line and keep the rest of the file byte for byte',
    actual: struck.kind === 'written' ? struck.content : struck.kind,
    expected: TOGGLE_DAY.replace('- File the expense report', '- ~~File the expense report~~'),
  })
})

test({ name: "DayDocument.toggleItem - a timed item strikes in isItemDone's own timed form" }, () => {
  const struck = DayDocument.toggleItem(
    TOGGLE_DAY,
    'Professional Commitments',
    '11:00 > Review [the deck][deck] with Jane',
    true,
  )
  const content = struck.kind === 'written' ? struck.content : ''

  assert({
    given: 'a timed commitment with a reference link, checked',
    should: 'keep the time outside the marks, satisfy isItemDone, and keep the link definition',
    actual: {
      line: content.includes('- 11:00 > ~~Review [the deck][deck] with Jane~~'),
      isDone: DayDocument.isItemDone('11:00 > ~~Review [the deck][deck] with Jane~~'),
      definition: content.includes('[deck]: https://example.com/atlas-deck'),
    },
    expected: { line: true, isDone: true, definition: true },
  })
})

test({ name: 'DayDocument.toggleItem - un-striking restores the original line, addressed by plain text' }, () => {
  const struck = DayDocument.toggleItem(TOGGLE_DAY, 'Professional Todos', 'File the expense report', true)
  const content = struck.kind === 'written' ? struck.content : ''
  // Undo addresses the line by its text alone — strike marks in the stored line are ignored.
  const restored = DayDocument.toggleItem(content, 'Professional Todos', 'File the expense report', false)

  assert({
    given: 'the struck day un-checked by the original text',
    should: 'give back the original file exactly',
    actual: restored.kind === 'written' ? restored.content : restored.kind,
    expected: TOGGLE_DAY,
  })
})

test({ name: 'DayDocument.toggleItem - unchanged and missing are named, never silent' }, () => {
  assert({
    given: 'a not-done item asked to be not done, and texts or lists that are not there',
    should: 'answer unchanged for the first and missing for the rest, writing nothing',
    actual: [
      DayDocument.toggleItem(TOGGLE_DAY, 'Reminders', 'Water the plants', false).kind,
      DayDocument.toggleItem(TOGGLE_DAY, 'Professional Todos', 'A line that is not there', true).kind,
      DayDocument.toggleItem(TOGGLE_DAY, 'Personal Todos', 'Water the plants', true).kind,
    ],
    expected: ['unchanged', 'missing', 'missing'],
  })
})

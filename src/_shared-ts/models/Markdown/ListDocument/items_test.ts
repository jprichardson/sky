import ItemList from '#shared/models/Markdown/ItemList/mod.ts'
import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import { assert, loadFixturesSync, test } from '#test'

const FIXTURES = loadFixturesSync(import.meta.url)

test('ListDocument.insertItemToList', function () {
  const given = 'A markdown file with lists'
  const should = 'Should replace the list with another using the list title'

  const md1 = FIXTURES['2022-12-30_day_with-items.md']
  const md2 = FIXTURES['2022-12-30_day_with-more-items.md']

  const doc1 = ListDocument.fromMarkdown(md1)
  const doc2 = ListDocument.fromMarkdown(md2)

  const newDoc = doc1
    .insertItem('Personal Commitments', '12:00 > Inbox zero', 0)
    .insertItem('Professional Commitments', '14:00 > Meet w/ Sally', 1)
    .insertItem('Professional Todos', 'reach out to George', 0)
    .insertItem('Professional Todos', 'reach out to Steve', -1)

  const expected = doc2.toMarkdown()
  const actual = newDoc.toMarkdown()

  assert({ given, should, expected, actual })
})

test('ListDocument.removeItem', function () {
  const given = 'A markdown file with lists'
  const should = 'Should replace the list with another using the list title'

  const md1 = FIXTURES['2022-12-30_day_with-items.md']
  const md2 = FIXTURES['2022-12-30_day_with-more-items.md']

  const doc1 = ListDocument.fromMarkdown(md1)
  const doc2 = ListDocument.fromMarkdown(md2)

  const newDoc = doc2
    .removeItem('Personal Commitments', 0)
    .removeItem('Professional Commitments', 1)
    .removeItem('Professional Todos', 0)
    .removeItem('Professional Todos', -1)

  const expected = doc1.toMarkdown()
  const actual = newDoc.toMarkdown()

  assert({ given, should, expected, actual })
})

/**
 * A file that spells its lists with a blank line after the heading —
 * ordinary hand-written markdown — used to defeat every item mutation:
 * `replaceList` swapped lists by string-matching `ItemList.toMarkdown()`
 * (which renders no blank line), found nothing, and returned the document
 * UNCHANGED with no error. Callers wrote the unchanged text back and
 * reported success — `day:items:done` answered "Done" over an unwritten
 * file. The swap now locates the list region by structure; these pin it.
 */

const BLANK_LINE_DAY = `---
date: 2026-01-27
---

# **2026-01-27 - Tue**

## Professional Todos

- Reply to the vendor shortlist
- File the expense report

## Reminders

- Water the plants
`

test({ name: 'ListDocument.replaceList - a blank line after the heading no longer hides the list' }, () => {
  const doc = ListDocument.fromMarkdown(BLANK_LINE_DAY)
  const struck = doc
    .removeItem('Professional Todos', 1)
    .insertItem('Professional Todos', '~~File the expense report~~', 1)

  assert({
    given: 'a day spelled with blank lines after its list headings, one item struck via remove + insert',
    should: "hold the struck item — and keep the file's own spelling and every other byte",
    actual: struck.toMarkdown(),
    expected: BLANK_LINE_DAY.replace('- File the expense report', '- ~~File the expense report~~'),
  })
})

test({ name: 'ListDocument.replaceList - a hand-written loose list swaps whole' }, () => {
  const loose = `# Plans

## Errands

- Post office

- Hardware store

Closing prose stays put.
`
  const doc = ListDocument.fromMarkdown(loose)
  const updated = doc.removeItem('Errands', 1)

  assert({
    given: 'a list whose items are separated by blank lines, its second item removed',
    should: 'take the whole region — the removed item must not survive as a stray bullet',
    actual: {
      items: updated.lists[0].items,
      strayBullet: updated.toMarkdown().includes('- Hardware store'),
      prose: updated.toMarkdown().includes('Closing prose stays put.'),
    },
    expected: { items: ['Post office'], strayBullet: false, prose: true },
  })
})

const TASK_WITH_NOTES = `- Review Atlas

  Read the [brief](https://example.com/brief).

  - Check the outline
    - Check the examples

  Bring questions.`

const PLAN_WITH_NOTES = `# Plans

## Tasks

${TASK_WITH_NOTES}
- Book a room

Closing prose stays put.

## Calls
- Call Jane Doe
`

test('ListDocument.addItem keeps notes and nested bullets with their parent task', () => {
  const updated = ListDocument.fromMarkdown(PLAN_WITH_NOTES).addItem('Tasks', 'Send invitations')
  assert({
    given: 'a task with paragraphs and nested bullets followed by another task and prose',
    should: 'append one top-level task and preserve the existing Markdown',
    actual: updated.toMarkdown({ yaml: false }),
    expected: PLAN_WITH_NOTES.replace('- Book a room', '- Book a room\n- Send invitations'),
  })
})

test('ListDocument.removeItem removes the full task block', () => {
  const updated = ListDocument.fromMarkdown(PLAN_WITH_NOTES).removeItem('Tasks', 0)
  assert({
    given: 'a task with notes and nested bullets',
    should: 'leave the next task and the rest of the document intact',
    actual: updated.toMarkdown({ yaml: false }),
    expected: PLAN_WITH_NOTES.replace(`${TASK_WITH_NOTES}\n`, ''),
  })
})

test('ListDocument.insertItem indents new notes and keeps the list marker', () => {
  const doc = ListDocument.fromMarkdown('## Tasks\n* Book a room\n')
  const item = 'Review Atlas\n\nRead the brief.\n\n- Check the outline\n  - Check the examples'
  const updated = doc.insertItem('Tasks', item, 0)
  assert({
    given: 'a new multiline item inserted into a list that uses asterisks',
    should: 'keep both tasks in the same list with the nested notes under the first',
    actual: updated.toMarkdown({ yaml: false }),
    expected:
      '## Tasks\n* Review Atlas\n\n  Read the brief.\n\n  - Check the outline\n    - Check the examples\n* Book a room\n',
  })
})

test({ name: 'ListDocument.replaceList - canonical spelling round-trips byte for byte' }, () => {
  const canonical = `---
date: 2026-01-27
---

# **2026-01-27 - Tue**

## Professional Todos
- Reply to the vendor shortlist
- File the expense report

## Reminders
- Water the plants
`
  const doc = ListDocument.fromMarkdown(canonical)
  const there = doc.removeItem('Professional Todos', 1).insertItem('Professional Todos', 'File the expense report', 1)

  assert({
    given: 'a machine-written day, one item removed and re-inserted verbatim',
    should: 'reproduce the original document exactly',
    actual: there.toMarkdown(),
    expected: canonical,
  })
})

test({ name: 'ListDocument.replaceList - emptying a list leaves the bare slot, not an error' }, () => {
  const doc = ListDocument.fromMarkdown(BLANK_LINE_DAY)
  const emptied = doc.removeItem('Reminders', 0)

  assert({
    given: 'the only item of a blank-line-spelled list removed',
    should: "render the model's own bare `-` slot under the heading",
    actual: emptied.toMarkdown().includes('## Reminders\n\n-'),
    expected: true,
  })
})

test({ name: 'ListDocument.removeList - a blank-line-spelled list actually leaves' }, () => {
  const doc = ListDocument.fromMarkdown(BLANK_LINE_DAY)
  const without = doc.removeList(0)

  assert({
    given: 'a blank-line day with its first list removed',
    should: 'drop the whole region, one separator collapsed, everything else untouched',
    actual: without.toMarkdown(),
    expected: BLANK_LINE_DAY.replace(
      '## Professional Todos\n\n- Reply to the vendor shortlist\n- File the expense report\n\n',
      '',
    ),
  })
})

test({ name: 'ListDocument.insertList - the document is spliced, never rebuilt' }, () => {
  const withProse = `# Plans

Opening thoughts stay put.

## Errands

- Post office

Notes between the lists stay put.

## Calls

- Dentist

Closing prose stays put.
`
  const doc = ListDocument.fromMarkdown(withProse)
  const inserted = doc.insertList(1, 'Groceries').addItem('Groceries', 'Milk')

  assert({
    given: 'a prose-carrying, blank-line-spelled document with a list inserted between two others',
    should: 'hold the new list in place and keep every line of prose — the rebuild used to drop them all',
    actual: {
      titles: inserted.lists.map((l) => l.title),
      opening: inserted.toMarkdown().includes('Opening thoughts stay put.'),
      between: inserted.toMarkdown().includes('Notes between the lists stay put.'),
      closing: inserted.toMarkdown().includes('Closing prose stays put.'),
      spelling: inserted.toMarkdown().includes('## Errands\n\n- Post office'),
    },
    expected: {
      titles: ['Errands', 'Groceries', 'Calls'],
      opening: true,
      between: true,
      closing: true,
      spelling: true,
    },
  })
})

// Reference links lose their definitions when moved between sections via
// removeItem + addItem: replaceList's link cleanup deletes the document-level
// definition once no item in the list references it, and addItem cannot
// restore an href it was never given.
//
// The contract: extract links via Document.referenceLinks() before removeItem,
// then pass them to addItem via opts.links. This holds for both forms. Full
// reference links [text][label] used to survive by accident, because the
// list-level map was keyed by the link text and the cleanup missed them; since
// 2026-08-29 both maps key by label (see ../../docs/README.md).

const markdownCollapsedRef = `---
tags: Test
---

# **2026-02-05 - Wed**

## Professional Todos
- Review [design_doc][]
- Fix auth bug

## Professional Dropped
-

## Professional Complete
-

[design_doc]: https://docs.example.com/design
`

const markdownCollapsedRefNoDropped = `---
tags: Test
---

# **2026-02-05 - Wed**

## Professional Todos
- Review [design_doc][]
- Fix auth bug

## Professional Complete
-

[design_doc]: https://docs.example.com/design
`

test('collapsed ref: removeItem + addItem WITHOUT links loses reference definition', function () {
  const doc = ListDocument.fromMarkdown(markdownCollapsedRef)

  // Bug: removeItem deletes the link from the document, addItem doesn't restore it
  const newDoc = doc.removeItem('Professional Todos', 0).addItem('Professional Dropped', 'Review [design_doc][]')

  assert({
    given: 'collapsed ref moved without preserving links (the bug)',
    should: 'lose the reference link definition',
    expected: false,
    actual: newDoc.toMarkdown().includes('[design_doc]: https://docs.example.com/design'),
  })
})

test('collapsed ref: removeItem + addItem WITH referenceLinks preserves definition', function () {
  const doc = ListDocument.fromMarkdown(markdownCollapsedRef)

  // Fix: extract links from the document before removing
  const itemLinks = doc.referenceLinks('Review [design_doc][]')

  const newDoc = doc
    .removeItem('Professional Todos', 0)
    .addItem('Professional Dropped', 'Review [design_doc][]', { links: itemLinks })

  const output = newDoc.toMarkdown()

  assert({
    given: 'collapsed ref moved with referenceLinks (the fix)',
    should: 'preserve the reference link definition',
    expected: true,
    actual: output.includes('[design_doc]: https://docs.example.com/design'),
  })

  assert({
    given: 'collapsed ref moved with referenceLinks (the fix)',
    should: 'have the item in the target list',
    expected: true,
    actual: output.includes('- Review [design_doc][]'),
  })
})

test('collapsed ref: new section via empty addList + addItem WITH links preserves definition', function () {
  const doc = ListDocument.fromMarkdown(markdownCollapsedRefNoDropped)

  const itemLinks = doc.referenceLinks('Review [design_doc][]')

  let newDoc = doc.removeItem('Professional Todos', 0)

  const emptyDroppedList = ItemList.fromArray({ title: 'Professional Dropped' }, [])
  newDoc = newDoc.addList(emptyDroppedList)
  newDoc = newDoc.addItem('Professional Dropped', 'Review [design_doc][]', { links: itemLinks })

  const output = newDoc.toMarkdown()

  assert({
    given: 'collapsed ref moved to new section with referenceLinks',
    should: 'preserve the reference link definition',
    expected: true,
    actual: output.includes('[design_doc]: https://docs.example.com/design'),
  })
})

const markdownFullRef = `---
tags: Test
---

# **2026-02-05 - Wed**

## Professional Todos
- Review [design doc][design_doc]
- Fix auth bug

## Professional Dropped
-

## Professional Complete
-

[design_doc]: https://docs.example.com/design
`

test('full ref: removeItem + addItem WITHOUT links loses reference definition, same as collapsed', function () {
  const doc = ListDocument.fromMarkdown(markdownFullRef)

  const newDoc = doc
    .removeItem('Professional Todos', 0)
    .addItem('Professional Dropped', 'Review [design doc][design_doc]')

  assert({
    given: 'full ref [text][label] moved without explicit links',
    should: 'lose the reference link definition, like a collapsed ref',
    expected: false,
    actual: newDoc.toMarkdown().includes('[design_doc]: https://docs.example.com/design'),
  })
})

test('full ref: removeItem + addItem WITH referenceLinks preserves definition', function () {
  const doc = ListDocument.fromMarkdown(markdownFullRef)

  const itemLinks = doc.referenceLinks('Review [design doc][design_doc]')

  const newDoc = doc
    .removeItem('Professional Todos', 0)
    .addItem('Professional Dropped', 'Review [design doc][design_doc]', { links: itemLinks })

  const output = newDoc.toMarkdown()

  assert({
    given: 'full ref moved with referenceLinks',
    should: 'preserve the reference link definition',
    expected: true,
    actual: output.includes('[design_doc]: https://docs.example.com/design'),
  })
  assert({
    given: 'full ref moved with referenceLinks',
    should: 'have the item in the target list',
    expected: true,
    actual: output.includes('- Review [design doc][design_doc]'),
  })
})

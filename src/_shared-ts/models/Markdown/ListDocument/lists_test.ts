import ItemList from '#shared/models/Markdown/ItemList/mod.ts'
import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import { assert, loadFixturesSync, test } from '#test'

const FIXTURES = loadFixturesSync(import.meta.url)

test(`${ListDocument.name}.addList: list title`, function () {
  const given = 'A standard day markdown file and list title'
  const should = 'Should add a list'

  const source = FIXTURES['2022-12-30_day_no-lists.md']

  const doc = ListDocument.fromMarkdown(source)

  const newDoc = doc
    .addList('Personal Commitments')
    .addList('Personal Complete')
    .addList('Professional Commitments')
    .addList('Professional Complete')

  const expected = FIXTURES['2022-12-30_day.md']
  const actual = newDoc.toMarkdown()

  assert({ given, should, expected, actual })
})

test(`${ListDocument.name}.addList: list`, function () {
  const given = 'A standard day markdown file and list'
  const should = 'Should add a list'

  const source = FIXTURES['2022-12-30_day_no-lists.md']
  const sourceWithList = FIXTURES['2022-12-30_day_with-more-items.md']
  const expected = FIXTURES['2022-12-30_day_with-one-list.md']

  const docSource = ListDocument.fromMarkdown(source)
  const docSourceWithList = ListDocument.fromMarkdown(sourceWithList)

  const list = docSourceWithList.lists.find((list) => list.title === 'Professional Commitments')
  if (!list) throw new Error(`Cannot find list "Professional Commitments"`)

  const newDoc = docSource.addList(list)

  const actual = newDoc.toMarkdown()

  assert({ given, should, expected, actual })
})

const BASE_DOC_NO_LISTS = `---
tags: Test
---

# **2022-12-30 - Fri**
`

const BASE_DOC_THREE_LISTS = `---
tags: Test
---

# **2022-12-30 - Fri**

## Alpha Todos
- alpha item

## Beta Commitments
- beta item

## Gamma Todos
- gamma item
`

const BASE_DOC_FIVE_LISTS = `---
tags: Test
---

# **2022-12-30 - Fri**

## Personal Commitments
- item 1

## Personal Todos
- item 2

## Work Commitments
- item 3

## Work Todos
- item 4

## Complete
- item 5
`

// findListIndex fixtures
const findListIndexFixtures = [
  {
    description: 'finds first list matching predicate',
    source: BASE_DOC_THREE_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Todos'),
    expected: 0,
  },
  {
    description: 'finds list by exact title',
    source: BASE_DOC_THREE_LISTS,
    predicate: (l: { title: string }) => l.title === 'Beta Commitments',
    expected: 1,
  },
  {
    description: 'returns -1 when no match found',
    source: BASE_DOC_THREE_LISTS,
    predicate: (l: { title: string }) => l.title === 'Nonexistent',
    expected: -1,
  },
  {
    description: 'returns -1 for empty document',
    source: BASE_DOC_NO_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Todos'),
    expected: -1,
  },
  {
    description: 'finds first Todos in five-list document',
    source: BASE_DOC_FIVE_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Todos'),
    expected: 1,
  },
]

findListIndexFixtures.forEach((fixture) => {
  test(`findListIndex - ${fixture.description}`, () => {
    const doc = ListDocument.fromMarkdown(fixture.source)
    const actual = doc.findListIndex(fixture.predicate)

    assert({
      given: fixture.description,
      should: `return index ${fixture.expected}`,
      actual,
      expected: fixture.expected,
    })
  })
})

// findLastListIndex fixtures
const findLastListIndexFixtures = [
  {
    description: 'finds last list matching predicate',
    source: BASE_DOC_THREE_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Todos'),
    expected: 2,
  },
  {
    description: 'finds list by exact title (same as findListIndex for unique)',
    source: BASE_DOC_THREE_LISTS,
    predicate: (l: { title: string }) => l.title === 'Beta Commitments',
    expected: 1,
  },
  {
    description: 'returns -1 when no match found',
    source: BASE_DOC_THREE_LISTS,
    predicate: (l: { title: string }) => l.title === 'Nonexistent',
    expected: -1,
  },
  {
    description: 'returns -1 for empty document',
    source: BASE_DOC_NO_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Todos'),
    expected: -1,
  },
  {
    description: 'finds last Todos in five-list document',
    source: BASE_DOC_FIVE_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Todos'),
    expected: 3,
  },
  {
    description: 'finds last Commitments in five-list document',
    source: BASE_DOC_FIVE_LISTS,
    predicate: (l: { title: string }) => l.title.endsWith('Commitments'),
    expected: 2,
  },
]

findLastListIndexFixtures.forEach((fixture) => {
  test(`findLastListIndex - ${fixture.description}`, () => {
    const doc = ListDocument.fromMarkdown(fixture.source)
    const actual = doc.findLastListIndex(fixture.predicate)

    assert({
      given: fixture.description,
      should: `return index ${fixture.expected}`,
      actual,
      expected: fixture.expected,
    })
  })
})

// Test that findListIndex and findLastListIndex return same result for unique match
test('findListIndex vs findLastListIndex - same result for unique match', () => {
  const doc = ListDocument.fromMarkdown(BASE_DOC_FIVE_LISTS)
  const predicate = (l: { title: string }) => l.title === 'Complete'

  const firstIndex = doc.findListIndex(predicate)
  const lastIndex = doc.findLastListIndex(predicate)

  assert({
    given: 'a predicate that matches exactly one list',
    should: 'return same index from both methods',
    actual: firstIndex,
    expected: lastIndex,
  })
})

// Test that findListIndex and findLastListIndex return different results for multiple matches
test('findListIndex vs findLastListIndex - different results for multiple matches', () => {
  const doc = ListDocument.fromMarkdown(BASE_DOC_FIVE_LISTS)
  const predicate = (l: { title: string }) => l.title.endsWith('Todos')

  const firstIndex = doc.findListIndex(predicate)
  const lastIndex = doc.findLastListIndex(predicate)

  assert({
    given: 'a predicate that matches multiple lists',
    should: 'findListIndex returns first match',
    actual: firstIndex,
    expected: 1,
  })

  assert({
    given: 'a predicate that matches multiple lists',
    should: 'findLastListIndex returns last match',
    actual: lastIndex,
    expected: 3,
  })
})

const INSERT_BASE_DOC_NO_LISTS = `---
tags: Test
---

# **2022-12-30 - Fri**
`

const BASE_DOC_TWO_LISTS = `---
tags: Test
---

# **2022-12-30 - Fri**

## First
- item 1

## Second
- item 2
`

const INSERT_BASE_DOC_THREE_LISTS = `---
tags: Test
---

# **2022-12-30 - Fri**

## Alpha
- alpha item

## Beta
- beta item

## Gamma
- gamma item
`

// Fixtures for basic insertion tests
const insertionFixtures = [
  {
    description: 'insert at beginning of two-list document',
    source: BASE_DOC_TWO_LISTS,
    insertIndex: 0,
    listTitle: 'New First',
    expectedOrder: ['New First', 'First', 'Second'],
  },
  {
    description: 'insert at end of two-list document',
    source: BASE_DOC_TWO_LISTS,
    insertIndex: 2,
    listTitle: 'New Last',
    expectedOrder: ['First', 'Second', 'New Last'],
  },
  {
    description: 'insert in middle of two-list document',
    source: BASE_DOC_TWO_LISTS,
    insertIndex: 1,
    listTitle: 'Middle',
    expectedOrder: ['First', 'Middle', 'Second'],
  },
  {
    description: 'insert at index 1 of three-list document',
    source: INSERT_BASE_DOC_THREE_LISTS,
    insertIndex: 1,
    listTitle: 'Inserted',
    expectedOrder: ['Alpha', 'Inserted', 'Beta', 'Gamma'],
  },
  {
    description: 'insert at index 2 of three-list document',
    source: INSERT_BASE_DOC_THREE_LISTS,
    insertIndex: 2,
    listTitle: 'Inserted',
    expectedOrder: ['Alpha', 'Beta', 'Inserted', 'Gamma'],
  },
  {
    description: 'insert into empty document (no lists)',
    source: INSERT_BASE_DOC_NO_LISTS,
    insertIndex: 0,
    listTitle: 'Only List',
    expectedOrder: ['Only List'],
  },
]

insertionFixtures.forEach((fixture) => {
  test(`insertList - ${fixture.description}`, () => {
    const doc = ListDocument.fromMarkdown(fixture.source)
    const newDoc = doc.insertList(fixture.insertIndex, fixture.listTitle)

    const actualOrder = newDoc.lists.map((l) => l.title)

    assert({
      given: fixture.description,
      should: `have lists in order: ${fixture.expectedOrder.join(', ')}`,
      actual: actualOrder,
      expected: fixture.expectedOrder,
    })
  })
})

// Fixtures for index clamping tests
const clampingFixtures = [
  {
    description: 'negative index clamps to 0',
    source: BASE_DOC_TWO_LISTS,
    insertIndex: -5,
    listTitle: 'Clamped',
    expectedOrder: ['Clamped', 'First', 'Second'],
  },
  {
    description: 'index beyond length clamps to end',
    source: BASE_DOC_TWO_LISTS,
    insertIndex: 100,
    listTitle: 'Clamped',
    expectedOrder: ['First', 'Second', 'Clamped'],
  },
  {
    description: 'negative index into empty document',
    source: INSERT_BASE_DOC_NO_LISTS,
    insertIndex: -1,
    listTitle: 'Only',
    expectedOrder: ['Only'],
  },
  {
    description: 'large index into empty document',
    source: INSERT_BASE_DOC_NO_LISTS,
    insertIndex: 999,
    listTitle: 'Only',
    expectedOrder: ['Only'],
  },
]

clampingFixtures.forEach((fixture) => {
  test(`insertList clamping - ${fixture.description}`, () => {
    const doc = ListDocument.fromMarkdown(fixture.source)
    const newDoc = doc.insertList(fixture.insertIndex, fixture.listTitle)

    const actualOrder = newDoc.lists.map((l) => l.title)

    assert({
      given: fixture.description,
      should: `have lists in order: ${fixture.expectedOrder.join(', ')}`,
      actual: actualOrder,
      expected: fixture.expectedOrder,
    })
  })
})

// Test inserting with ItemList object instead of string
test('insertList - with ItemList object', () => {
  const doc = ListDocument.fromMarkdown(BASE_DOC_TWO_LISTS)
  const itemList = ItemList.fromArray({ title: 'Inserted' }, ['task 1', 'task 2', 'task 3'])

  const newDoc = doc.insertList(1, itemList)

  assert({
    given: 'an ItemList object with items',
    should: 'insert the list with its items',
    actual: newDoc.lists[1].items,
    expected: ['task 1', 'task 2', 'task 3'],
  })

  assert({
    given: 'an ItemList object',
    should: 'preserve the list title',
    actual: newDoc.lists[1].title,
    expected: 'Inserted',
  })

  assert({
    given: 'insertion at index 1',
    should: 'have correct list order',
    actual: newDoc.lists.map((l) => l.title),
    expected: ['First', 'Inserted', 'Second'],
  })
})

// Note: YAML preservation tests are skipped because the YAML parser
// requires env access that the test sandbox doesn't allow.
// The implementation uses the same pattern as addList which is tested
// with fixture files in addList_test.ts.

// Test immutability
test('insertList - returns new document (immutability)', () => {
  const doc = ListDocument.fromMarkdown(BASE_DOC_TWO_LISTS)
  const newDoc = doc.insertList(1, 'Inserted')

  assert({
    given: 'inserting a list',
    should: 'return a new document instance',
    actual: doc === newDoc,
    expected: false,
  })

  assert({
    given: 'inserting a list',
    should: 'not modify original document list count',
    actual: doc.lists.length,
    expected: 2,
  })

  assert({
    given: 'inserting a list',
    should: 'have new list in returned document',
    actual: newDoc.lists.length,
    expected: 3,
  })
})

// Test chaining multiple insertions
test('insertList - can be chained', () => {
  const doc = ListDocument.fromMarkdown(INSERT_BASE_DOC_NO_LISTS)

  const newDoc = doc.insertList(0, 'First').insertList(1, 'Second').insertList(2, 'Third')

  assert({
    given: 'chaining multiple insertList calls',
    should: 'have all lists in correct order',
    actual: newDoc.lists.map((l) => l.title),
    expected: ['First', 'Second', 'Third'],
  })
})

// Test that insertList(length, x) behaves like addList(x)
test('insertList at end - equivalent to addList', () => {
  const doc = ListDocument.fromMarkdown(BASE_DOC_TWO_LISTS)

  const viaInsert = doc.insertList(doc.lists.length, 'New')
  const viaAdd = doc.addList('New')

  assert({
    given: 'insertList at index equal to list count',
    should: 'produce same list order as addList',
    actual: viaInsert.lists.map((l) => l.title),
    expected: viaAdd.lists.map((l) => l.title),
  })
})

// Test inserting same list title multiple times
test('insertList - allows duplicate list titles', () => {
  const doc = ListDocument.fromMarkdown(BASE_DOC_TWO_LISTS)

  const newDoc = doc.insertList(0, 'Duplicate').insertList(2, 'Duplicate')

  const titles = newDoc.lists.map((l) => l.title)

  assert({
    given: 'inserting lists with same title',
    should: 'allow duplicate titles',
    actual: titles.filter((t) => t === 'Duplicate').length,
    expected: 2,
  })

  assert({
    given: 'inserting duplicate titles at different positions',
    should: 'have correct order',
    actual: titles,
    expected: ['Duplicate', 'First', 'Duplicate', 'Second'],
  })
})

// Test list count after various operations
const countFixtures = [
  { source: INSERT_BASE_DOC_NO_LISTS, initialCount: 0, expectedAfterInsert: 1 },
  { source: BASE_DOC_TWO_LISTS, initialCount: 2, expectedAfterInsert: 3 },
  { source: INSERT_BASE_DOC_THREE_LISTS, initialCount: 3, expectedAfterInsert: 4 },
]

countFixtures.forEach((fixture) => {
  test(`insertList - list count: ${fixture.initialCount} -> ${fixture.expectedAfterInsert}`, () => {
    const doc = ListDocument.fromMarkdown(fixture.source)

    assert({
      given: `a document with ${fixture.initialCount} lists`,
      should: 'have correct initial count',
      actual: doc.lists.length,
      expected: fixture.initialCount,
    })

    const newDoc = doc.insertList(0, 'New')

    assert({
      given: `inserting into document with ${fixture.initialCount} lists`,
      should: `have ${fixture.expectedAfterInsert} lists`,
      actual: newDoc.lists.length,
      expected: fixture.expectedAfterInsert,
    })
  })
})

test('ListDocument.removeList', function () {
  const given = 'A standard day markdown file'
  const should = 'Should remove a list'

  const source = FIXTURES['2022-12-30_day.md']
  const doc = ListDocument.fromMarkdown(source)
  const itemListIdx = doc.lists.findIndex((il) => il.title === 'Professional Commitments')
  if (itemListIdx === -1) throw new Error('itemList is undefined')

  const expected = FIXTURES['2022-12-30_day_removed-list.md']
  const actual = doc.removeList(itemListIdx).toMarkdown()

  assert({ given, should, expected, actual })
})

test('ListDocument.removeList - works with BOTH formats (with and without blank lines)', () => {
  // IMPORTANT: ListDocument actually works with BOTH formats!
  // The markdown parser consolidates the tokens so that even with a blank line
  // in the source, the heading is still immediately followed by the list in the token stream.

  const markdownWithBlankLine = `# Document

## My List

- Item 1
- Item 2
`

  const markdownWithoutBlankLine = `# Document

## My List
- Item 1
- Item 2
`

  // Both formats are recognized!
  const docWithBlank = ListDocument.fromMarkdown(markdownWithBlankLine)

  assert({
    given: 'markdown WITH blank line between heading and list',
    should: 'still recognize the list',
    actual: docWithBlank.lists.length,
    expected: 1,
  })

  const docWithoutBlank = ListDocument.fromMarkdown(markdownWithoutBlankLine)

  assert({
    given: 'markdown WITHOUT blank line between heading and list',
    should: 'also recognize the list',
    actual: docWithoutBlank.lists.length,
    expected: 1,
  })

  // Both produce the same result
  assert({
    given: 'both formats',
    should: 'have the same title',
    actual: docWithBlank.lists[0].title,
    expected: docWithoutBlank.lists[0].title,
  })

  assert({
    given: 'both formats',
    should: 'have the same items',
    actual: docWithBlank.lists[0].items,
    expected: docWithoutBlank.lists[0].items,
  })
})

test('ListDocument.removeList - only works with correct format (no blank lines)', () => {
  // This format works - no blank line between heading and list
  const correctFormat = `# Schedule

## 2025-01-20
- Task A
- Task B

## 2025-01-25
- Task C
`

  const doc = ListDocument.fromMarkdown(correctFormat)

  assert({
    given: 'correct format (no blank lines)',
    should: 'recognize 2 lists',
    actual: doc.lists.length,
    expected: 2,
  })

  // Remove first list
  const newDoc = doc.removeList(0)

  assert({
    given: 'document after removeList(0)',
    should: 'have 1 list remaining',
    actual: newDoc.lists.length,
    expected: 1,
  })

  assert({
    given: 'document after removing first list',
    should: 'not contain 2025-01-20',
    actual: newDoc.toMarkdown().includes('2025-01-20'),
    expected: false,
  })

  assert({
    given: 'document after removing first list',
    should: 'still contain 2025-01-25',
    actual: newDoc.toMarkdown().includes('2025-01-25'),
    expected: true,
  })
})

test('ListDocument.removeList - blank lines after the heading no longer defeat removal', () => {
  // This used to be pinned as a design choice: the old string-match removal
  // only worked on the compact format, and a blank-line document was
  // silently returned unchanged. The region-based removal works for both
  // spellings; the silent no-op is gone.

  const markdownWithBlankLines = `# Schedule

## 2025-01-20

- Task A
- Task B

## 2025-01-25

- Task C
`

  const doc = ListDocument.fromMarkdown(markdownWithBlankLines)

  assert({
    given: 'document with blank lines',
    should: 'recognize 2 lists',
    actual: doc.lists.length,
    expected: 2,
  })

  const newDoc = doc.removeList(0)

  assert({
    given: 'new document after removeList(0) with blank lines',
    should: 'have 1 list — the blank-line spelling removes like any other',
    actual: newDoc.lists.length,
    expected: 1,
  })

  assert({
    given: 'new document markdown',
    should: 'no longer contain 2025-01-20',
    actual: newDoc.toMarkdown().includes('2025-01-20'),
    expected: false,
  })

  // The compact format keeps working exactly as before:
  const markdownWithoutBlankLines = `# Schedule

## 2025-01-20
- Task A
- Task B

## 2025-01-25
- Task C
`

  const doc2 = ListDocument.fromMarkdown(markdownWithoutBlankLines)
  const newDoc2 = doc2.removeList(0)

  assert({
    given: 'document WITHOUT blank lines after removeList',
    should: 'correctly have 1 list',
    actual: newDoc2.lists.length,
    expected: 1,
  })

  assert({
    given: 'document WITHOUT blank lines after removeList',
    should: 'not contain the removed heading',
    actual: newDoc2.toMarkdown().includes('2025-01-20'),
    expected: false,
  })
})

test('ListDocument.replaceList', function () {
  const given = 'A markdown file with lists'
  const should = 'Should replace the list with another using the list title'

  const md1 = FIXTURES['2022-12-30_day_with-items.md']
  const md2 = FIXTURES['2022-12-30_day_with-more-items.md']

  const doc1 = ListDocument.fromMarkdown(md1)
  const doc2 = ListDocument.fromMarkdown(md2)

  const ndx = doc2.lists.findIndex((list) => list.title === 'Professional Commitments')
  const replacementList = <ItemList>doc2.lists.at(ndx)

  const newDoc = doc1.replaceList('Professional Commitments', replacementList)

  const expected = replacementList.toMarkdown()
  const actual = newDoc.lists.at(ndx)?.toMarkdown()

  assert({ given, should, expected, actual })
})

test('ListDocument.replaceList', function () {
  const given = 'A markdown file with lists'
  const should = 'Should replace the list with another using the list index'

  const md1 = FIXTURES['2022-12-30_day_with-items.md']
  const md2 = FIXTURES['2022-12-30_day_with-more-items.md']

  const doc1 = ListDocument.fromMarkdown(md1)
  const doc2 = ListDocument.fromMarkdown(md2)

  const ndx = doc2.lists.findIndex((list) => list.title === 'Professional Commitments')
  const replacementList = <ItemList>doc2.lists.at(ndx)

  const newDoc = doc1.replaceList(ndx, replacementList)

  const expected = replacementList.toMarkdown()
  const actual = newDoc.lists.at(ndx)?.toMarkdown()

  assert({ given, should, expected, actual })
})

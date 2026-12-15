import DayDocument from '#shared/models/Day/mod.ts'
import ItemList from '#shared/models/Markdown/ItemList/mod.ts'
import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import { assert, loadFixturesSync, test } from '#test'

const FIXTURES = loadFixturesSync(import.meta.url)

test(`${ItemList.name}.fromArray(): string arrays`, () => {
  const dic = ItemList.fromArray('Professional Complete', [
    '15:00 > Inbox zero',
    '16:00 > acme/bob Slack -> make super app',
  ])

  assert({ expected: 'Professional Complete', actual: dic.title })

  assert({
    expected: ['15:00 > Inbox zero', '16:00 > acme/bob Slack -> make super app'],
    actual: Array.from(dic).map(String),
  })
})

test(`${ItemList.name}.add(): single item`, () => {
  let dic1 = new ItemList('Professional Complete')
  dic1 = dic1.add('15:00 > Inbox zero')
  dic1 = dic1.add('16:00 > acme/bob Slack -> make super app')

  let dic2 = new ItemList('Professional Complete')
  dic2 = dic2.add('15:00 > Inbox zero')
  dic2 = dic2.add('16:00 > acme/bob Slack -> make super app')

  assert({ expected: true, actual: dic1.equals(dic2) })
})

/*
test(`${ItemList.name}.add(): single item sorted`, () => {
  const given = 'adding an item out of order'
  const should = 'return a list in order'

  let dic1 = new ItemList({ title: 'Professional Complete', sorted: true })
  dic1 = dic1.add('15:00 > Inbox zero')
  dic1 = dic1.add('16:00 > acme/bob Slack -> make super app')
  dic1 = dic1.add('15:30 > acme/nick Slack -> make super app')

  let dic2 = new ItemList({ title: 'Professional Complete', sorted: true })
  dic2 = dic2.add('15:00 > Inbox zero')
  dic2 = dic2.add('15:30 > acme/nick Slack -> make super app')
  dic2 = dic2.add('16:00 > acme/bob Slack -> make super app')

  assert({ given, should, expected: dic1.toMarkdown(), actual: dic2.toMarkdown() })
})
*/

test(`${ItemList.name}._addItems()`, () => {
  let dic1 = new ItemList('Professional Complete')
  dic1 = dic1['_addItems'](['15:00 > Inbox zero', '16:00 > acme/bob Slack -> make super app'])

  let dic2 = new ItemList('Professional Complete')
  dic2 = dic2['_addItems'](['15:00 > Inbox zero', '16:00 > acme/bob Slack -> make super app'])

  assert({ expected: true, actual: dic1.equals(dic2) })
})

/*
test(`${ItemList.name}._addItems()`, () => {
  const given = 'adding an item out of order'
  const should = 'return a list in order'

  let dic1 = new ItemList({ title: 'Professional Complete', sorted: true })
  dic1 = dic1['_addItems']([
    '15:00 > Inbox zero',
    '16:00 > acme/bob Slack -> make super app',
    '15:30 > acme/nick Slack -> make super app',
  ])

  let dic2 = new ItemList({ title: 'Professional Complete', sorted: true })
  dic2 = dic2['_addItems']([
    '15:00 > Inbox zero',
    '15:30 > acme/nick Slack -> make super app',
    '16:00 > acme/bob Slack -> make super app',
  ])

  assert({ given, should, expected: true, actual: dic1.equals(dic2) })
})
*/

test(`ItemList.concat - regression with links`, function () {
  const given = 'An ItemList with links'
  const should = 'Should concat the correct number of links'

  const source = FIXTURES['next-with-links.md']

  const doc = ListDocument.fromMarkdown(source)

  const list1 = doc.lists.find((list) => list.title === 'Next 1')
  if (!list1) throw new Error('Cannot find list.')

  const list2 = doc.lists.find((list) => list.title === 'Next 2')
  if (!list2) throw new Error('Cannot find list.')

  const listNew = list1?.concat(list2, { title: 'Next New' })

  // for now, hardcode the actual number
  // in case I change the fixture file I don't silently break the test

  assert({ given, should, expected: 3, actual: listNew.links.size })
})

test(`${ItemList.name}.equals(): DayItem arrays`, () => {
  const dic1 = ItemList.fromArray('Professional Complete', [
    '15:00 > Inbox zero',
    '16:00 > acme/bob Slack -> make super app',
  ])

  const dic2 = ItemList.fromArray('Professional Complete', [
    '15:00 > Inbox zero',
    '16:00 > acme/bob Slack -> make super app',
  ])

  const dic3 = ItemList.fromArray('Professional Complete', ['16:00 > acme/bob Slack -> make super app'])

  const dic4 = ItemList.fromArray('Google Complete', ['15:00 > Inbox zero', '16:00 > acme/bob Slack -> make super app'])

  const dic5 = ItemList.fromArray('Professional Complete', [
    '15:00 > Inbox zero',
    '16:00 > acme/sally Slack -> make super app',
  ])

  assert({ expected: true, actual: dic1.equals(dic2) })
  assert({ expected: true, actual: dic2.equals(dic1) })

  assert({ expected: false, actual: dic1.equals(dic3) })
  assert({ expected: false, actual: dic1.equals(dic4) })
  assert({ expected: false, actual: dic2.equals(dic5) })
})

test(`ItemList.filter - preserves links for kept items`, function () {
  const given = 'An ItemList with items that have reference links'
  const should = 'preserve links for items that pass the filter'

  const source = FIXTURES['filter-with-links.md']
  const doc = ListDocument.fromMarkdown(source)

  const list = doc.lists.find((list) => list.title === 'Todos')
  if (!list) throw new Error('Cannot find list.')

  // Filter to keep only incomplete items (not struck through)
  const isNotDone = (item: string) => !item.startsWith('~~')
  const filtered = list.filter(isNotDone)

  // Should have 2 items (the incomplete ones)
  assert({ given, should: 'keep only incomplete items', expected: 2, actual: filtered.size })

  // Should preserve links for kept items
  assert({ given, should: 'preserve links for kept items', expected: 2, actual: filtered.links.size })
  assert({ given, should: 'have robert link', expected: true, actual: filtered.links.has('robert') })
  assert({ given, should: 'have acme link', expected: true, actual: filtered.links.has('acme') })
})

test(`ItemList.filter - removes links for filtered-out items`, function () {
  const given = 'An ItemList with items that have reference links'
  const should = 'not include links for items that were filtered out'

  const source = FIXTURES['filter-with-links.md']
  const doc = ListDocument.fromMarkdown(source)

  const list = doc.lists.find((list) => list.title === 'Todos')
  if (!list) throw new Error('Cannot find list.')

  // Filter to keep only incomplete items (not struck through)
  const isNotDone = (item: string) => !item.startsWith('~~')
  const filtered = list.filter(isNotDone)

  // Should NOT have the link for the completed item
  assert({ given, should, expected: false, actual: filtered.links.has('amazon') })
})

test(`${ItemList.name}.insert(): item in the middle`, () => {
  let dic1 = new ItemList('Professional Complete')
  dic1 = dic1.add('12:00 > Inbox zero')
  dic1 = dic1.add('14:00 > acme/bob Slack -> make super app')
  dic1 = dic1.insert('13:00 > Yuuuge task', 1)

  const actual = dic1.toMarkdown()
  const expected = [
    '## Professional Complete',
    '- 12:00 > Inbox zero',
    '- 13:00 > Yuuuge task',
    '- 14:00 > acme/bob Slack -> make super app',
  ].join('\n')

  assert({ expected, actual })
})

test(`${ItemList.name}.insert(): item at the end`, () => {
  let dic1 = new ItemList({ title: 'Professional Complete' })
  dic1 = dic1.add('12:00 > Inbox zero')
  dic1 = dic1.add('14:00 > acme/bob Slack -> make super app')
  dic1 = dic1.insert('13:00 > Yuuuge task', -1)

  const actual = dic1.toMarkdown()
  const expected = [
    '## Professional Complete',
    '- 12:00 > Inbox zero',
    '- 14:00 > acme/bob Slack -> make super app',
    '- 13:00 > Yuuuge task',
  ].join('\n')

  assert({ expected, actual })
})

/*
test(`${ItemList.name}.insert(): item at the end (does not sort)`, () => {
  let dic1 = new ItemList({ title: 'Professional Complete', sorted: true })
  dic1 = dic1.add('12:00 > Inbox zero')
  dic1 = dic1.add('14:00 > acme/bob Slack -> make super app')
  dic1 = dic1.insert('13:00 > Yuuuge task', -1)

  const actual = dic1.toMarkdown()
  const expected = [
    '## Professional Complete',
    '- 12:00 > Inbox zero',
    '- 14:00 > acme/bob Slack -> make super app',
    '- 13:00 > Yuuuge task',
  ].join('\n')

  assert({ expected, actual })
})
*/

test(`${ItemList.name}.remove(): middle item`, () => {
  const given = 'an ItemCollection that we will remove from'
  const should = 'return modified ItemCollection with item removed'

  let dic1 = new ItemList('Professional Complete')
  dic1 = dic1.add([
    '15:00 > Inbox zero',
    '15:30 > acme/nick Slack -> make super app',
    '16:00 > acme/bob Slack -> make super app',
  ])

  const res = dic1.remove(1)
  dic1 = res.newList

  let dicExpected = new ItemList('Professional Complete')
  dicExpected = dicExpected.add(['15:00 > Inbox zero', '16:00 > acme/bob Slack -> make super app'])

  assert({ given, should, expected: dicExpected.toMarkdown(), actual: dic1.toMarkdown() })
})

test(`${ItemList.name}.remove(): first`, () => {
  const given = 'an ItemCollection that we will remove from'
  const should = 'return modified ItemCollection with item removed'

  let dic1 = new ItemList('Professional Complete')
  dic1 = dic1.add([
    '15:00 > Inbox zero',
    '15:30 > acme/nick Slack -> make super app',
    '16:00 > acme/bob Slack -> make super app',
  ])

  const res = dic1.remove(0)
  dic1 = res.newList

  let dicExpected = new ItemList('Professional Complete')
  dicExpected = dicExpected.add([
    '15:30 > acme/nick Slack -> make super app',
    '16:00 > acme/bob Slack -> make super app',
  ])

  assert({ given, should, expected: dicExpected.toMarkdown(), actual: dic1.toMarkdown() })
})

test(`${ItemList.name}.remove(): last`, () => {
  const given = 'an ItemCollection that we will remove from'
  const should = 'return modified ItemCollection with item removed'

  let dic1 = new ItemList('Professional Complete')
  dic1 = dic1.add([
    '15:00 > Inbox zero',
    '15:30 > acme/nick Slack -> make super app',
    '16:00 > acme/bob Slack -> make super app',
  ])

  const res = dic1.remove(-1)
  dic1 = res.newList

  let dicExpected = new ItemList('Professional Complete')
  dicExpected = dicExpected.add(['15:00 > Inbox zero', '15:30 > acme/nick Slack -> make super app'])

  assert({ given, should, expected: dicExpected.toMarkdown(), actual: dic1.toMarkdown() })
})

test(`${ItemList.name}.toSorted(): return sorted list`, () => {
  const given = 'adding an item out of order'
  const should = 'return a list in order'

  let dic1 = new ItemList({ title: 'Professional Complete' })
  dic1 = dic1.add('15:00 > Inbox zero')
  dic1 = dic1.add('16:00 > acme/bob Slack -> make super app')
  dic1 = dic1.add('15:30 > acme/nick Slack -> make super app')

  let dic2 = new ItemList({ title: 'Professional Complete' })
  dic2 = dic2.add('15:00 > Inbox zero')
  dic2 = dic2.add('15:30 > acme/nick Slack -> make super app')
  dic2 = dic2.add('16:00 > acme/bob Slack -> make super app')

  assert({ given, should, expected: dic2.toMarkdown(), actual: dic1.toSorted().toMarkdown() })
})

/*

NOTE:

On sorting, you really only want to use this for the todos.

Any commitments with times, that might be confusing as the time should take precedence over the item's status.

*/

test(`${ItemList.name}.toSorted(): return sorted list with predicate`, () => {
  const given = 'a list with some completed items'
  const should = 'return a list in order'

  const dic1 = new ItemList({
    title: 'Professional Todos',
    items: ['tweet', '~~empty whiteboard~~', 'read book'],
  })

  const dic2 = new ItemList({
    title: 'Professional Todos',
    items: ['~~empty whiteboard~~', 'tweet', 'read book'],
  })

  const sortingPredicate = (a: string, b: string) => {
    const aDone = DayDocument.isItemDone(a) && DayDocument.itemDoesNotStartWithTime(a)
    const bDone = DayDocument.isItemDone(b) && DayDocument.itemDoesNotStartWithTime(b)

    if (aDone && bDone) return 0
    if (aDone && !bDone) return -1
    if (!aDone && bDone) return 1

    return 0
  }

  assert({ given, should, expected: dic2.toMarkdown(), actual: dic1.toSorted(sortingPredicate).toMarkdown() })
})

test(`${ItemList.name}.update()`, () => {
  const given = 'An ItemList with a title'
  const should = 'Should update with a new title'

  const list = new ItemList({ title: 'Professional Complete' })
  const updatedList = list.update({ title: 'Professional Incomplete' })

  const actual = updatedList.title
  const expected = 'Professional Incomplete'

  assert({ given, should, expected, actual })
})

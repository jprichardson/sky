import { assert, test } from '#test'
import Document from '../Document/mod.ts'
import Collection from './mod.ts'

function makeDoc(content: string): Document {
  return Document.fromMarkdown(content)
}

test('Collection creation, accessors, and iteration', () => {
  const empty = Collection.empty()
  const single = Collection.of(makeDoc('# Hello'), '/hello.md')
  const pair = Collection.from([
    { doc: makeDoc('# Doc 1'), path: '/one.md' },
    { doc: makeDoc('# Doc 2'), path: '/two.md' },
  ])

  const viaForEach: string[] = []
  pair.forEach((_, p) => viaForEach.push(p))
  const viaForOf: string[] = []
  for (const item of pair) viaForOf.push(item.path)

  assert({
    given: 'empty, single, and two-document collections',
    should: 'expose accurate size, lookups, paths, toArray, and iterators',
    actual: {
      empty: [empty.size, empty.isEmpty],
      single: [single.size, single.first()?.markdown, single.toArray().map((x) => x.path)],
      pair: [
        pair.size,
        pair.isEmpty,
        pair.paths,
        pair.getAll().length,
        pair.get('/one.md')?.markdown,
        pair.get('/missing.md'),
        pair.has('/one.md'),
        pair.has('/missing.md'),
        viaForEach,
        viaForOf,
      ],
    },
    expected: {
      empty: [0, true],
      single: [1, '# Hello', ['/hello.md']],
      pair: [
        2,
        false,
        ['/one.md', '/two.md'],
        2,
        '# Doc 1',
        undefined,
        true,
        false,
        ['/one.md', '/two.md'],
        ['/one.md', '/two.md'],
      ],
    },
  })
})

test('Collection.filter and Collection.find', () => {
  const c = Collection.from([
    { doc: makeDoc('---\nstatus: active\nname: first\n---\n'), path: '/people/john.md' },
    { doc: makeDoc('---\nstatus: archived\nname: second\n---\n'), path: '/orgs/acme.md' },
  ])

  const active = c.filter((doc) => doc.yaml['status'] === 'active')
  const people = c.filter((_, p) => p.includes('/people/'))

  assert({
    given: 'predicate filters on document content and path, plus find()',
    should: 'filter immutably and return first match or undefined',
    actual: [
      active.size,
      active.first()?.yaml['status'],
      people.paths,
      c.find((doc) => doc.yaml['name'] === 'second')?.yaml['name'],
      c.find(() => false),
    ],
    expected: [1, 'active', ['/people/john.md'], 'second', undefined],
  })
})

test('Collection.add and Collection.remove preserve immutability and no-op identity', () => {
  const c = Collection.of(makeDoc('One'), '/one.md')
  const added = c.add(makeDoc('Two'), '/two.md')
  const duplicate = c.add(makeDoc('Dup'), '/one.md')
  const removed = c.remove('/one.md')
  const missing = c.remove('/nonexistent.md')

  assert({
    given: 'add/remove on existing and missing paths',
    should: 'leave original unchanged and preserve object identity on no-ops',
    actual: [c.size, added.size, duplicate === c, removed.size, missing === c],
    expected: [1, 2, true, 0, true],
  })
})

test('Collection.merge combines collections, deduplicates first-wins, and preserves sorting', () => {
  const c1 = Collection.from([
    { doc: makeDoc('A1'), path: '/a.md' },
    { doc: makeDoc('B1'), path: '/b.md' },
  ])
  const c2 = Collection.from([
    { doc: makeDoc('A2'), path: '/a.md' },
    { doc: makeDoc('C2'), path: '/c.md' },
  ])
  const c3 = Collection.from([
    { doc: makeDoc('A3'), path: '/a.md' },
    { doc: makeDoc('B3'), path: '/b.md' },
    { doc: makeDoc('D3'), path: '/d.md' },
  ])

  const merged = c1.merge(c2).merge(c3)
  const empty = Collection.empty()
  assert({
    given: 'overlapping collections and merges with empty',
    should: 'keep first entry for duplicate paths and handle empty identity',
    actual: [
      merged.size,
      merged.paths.sort(),
      merged.get('/a.md')?.markdown,
      merged.get('/b.md')?.markdown,
      merged.get('/c.md')?.markdown,
      merged.get('/d.md')?.markdown,
      empty.merge(c1).size,
      c1.merge(empty).size,
    ],
    expected: [4, ['/a.md', '/b.md', '/c.md', '/d.md'], 'A1', 'B1', 'C2', 'D3', 2, 2],
  })

  const typedMerged = Collection.of(makeDoc('Journal'), '/time/journal/entry.md')
    .merge(Collection.of(makeDoc('Person'), '/people/alice.md'))
    .merge(Collection.of(makeDoc('Org'), '/orgs/acme.md'))
  const pathLines = typedMerged
    .toMarkdown({ sorted: true })
    .split('\n')
    .filter((l) => l.startsWith('<!-- ') && l.includes('.md') && !l.includes('START') && !l.includes('END'))

  assert({
    given: 'merged mixed entity types formatted with sorted: true',
    should: 'order org -> person -> journal',
    actual: pathLines,
    expected: ['<!-- /orgs/acme.md -->', '<!-- /people/alice.md -->', '<!-- /time/journal/entry.md -->'],
  })
})

test('Entity type detection from path and type hint override', () => {
  const fixtures: Array<[string, string]> = [
    ['/people/john.md', 'person'],
    ['/orgs/acme.md', 'org'],
    ['/decisions/2026/01/test.md', 'decision'],
    ['/goals/personal.md', 'goal'],
    ['/projects/open/alpha/_project/overview.md', 'project'],
    ['/time/2026/01/29/journal/morning.md', 'journal'],
    ['/time/2026/01/29/meeting/standup.md', 'meeting'],
    ['/messages/slack/thread.md', 'message'],
    ['/time/2026/01/29/day.md', 'day'],
    ['/random/file.md', 'document'],
  ]
  const doc = makeDoc('Test')
  for (const [p, expected] of fixtures) {
    assert({
      given: `path ${p}`,
      should: `detect ${expected}`,
      actual: Collection.of(doc, p).getAllItems()[0].type,
      expected,
    })
  }
  assert({
    given: 'explicit type hint override',
    should: 'use hint instead of path detection',
    actual: Collection.of(doc, '/some/path.md', 'meeting').getAllItems()[0].type,
    expected: 'meeting',
  })
})

test('Collection.toMarkdown - delimiters, paths, sorting, custom separator, and empty', () => {
  const doc = makeDoc('---\ntitle: Test\n---\n\nContent here')
  const single = Collection.of(doc, '/base/path/file.md')
  const defaultMd = single.toMarkdown()
  const relMd = single.toMarkdown({ relativeTo: '/base' })
  const undelimitedMd = single.toMarkdown({ delimited: false })
  const noPathMd = single.toMarkdown({ includePath: false })

  assert({
    given: 'single document with default, relativeTo, delimited:false, and includePath:false options',
    should: 'toggle markers and path comments accurately',
    actual: [
      defaultMd.includes('<!-- START FILE -->'),
      defaultMd.includes('<!-- /base/path/file.md -->'),
      defaultMd.includes('<!-- END FILE -->'),
      relMd.includes('<!-- path/file.md -->'),
      relMd.includes('<!-- /base'),
      undelimitedMd.includes('<!-- START FILE -->'),
      noPathMd.includes('/base/path/file.md'),
      noPathMd.includes('<!-- START FILE -->'),
      noPathMd.includes('Content here'),
      Collection.empty().toMarkdown(),
    ],
    expected: [true, true, true, true, false, false, false, true, true, ''],
  })

  const multi = Collection.from([
    { doc: makeDoc('---\ntitle: First\n---\nFirst content'), path: '/time/journal/a.md' },
    { doc: makeDoc('---\ntitle: Second\n---\nSecond content'), path: '/people/john.md' },
    { doc: makeDoc('---\ntitle: Third\n---\nThird content'), path: '/orgs/acme.md' },
    { doc: makeDoc('---\ntitle: Fourth\n---\nFourth content'), path: '/decisions/test.md' },
  ])
  const sortedMd = multi.toMarkdown({ sorted: true })
  const pathLines = sortedMd
    .split('\n')
    .filter((l) => l.startsWith('<!-- ') && l.includes('.md') && !l.includes('START') && !l.includes('END'))

  assert({
    given: 'four documents across entity types formatted with sorted: true',
    should: 'include all contents, 4 START FILE markers, and sort org -> person -> decision -> journal',
    actual: [
      ['First content', 'Second content', 'Third content', 'Fourth content'].every((s) => sortedMd.includes(s)),
      (sortedMd.match(/<!-- START FILE -->/g) || []).length,
      pathLines,
      multi.toMarkdown({ separator: '\n\n===SEP===\n\n' }).includes('===SEP==='),
    ],
    expected: [
      true,
      4,
      [
        '<!-- /orgs/acme.md -->',
        '<!-- /people/john.md -->',
        '<!-- /decisions/test.md -->',
        '<!-- /time/journal/a.md -->',
      ],
      true,
    ],
  })
})

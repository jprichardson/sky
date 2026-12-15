import { Document } from '#shared/models/Markdown/mod.ts'
import { assert, test } from '#test'
import { matchesInvolves, type NameResolver } from './involves.ts'
import { matchesInvolvesAll } from './involvesAll.ts'
import { matchesInvolvesAny } from './involvesAny.ts'

function md(yaml: string): Document {
  return Document.fromMarkdown(`---\n${yaml}\n---\n`)
}

const mockResolver: NameResolver = (name: string) => {
  const aliases: Record<string, string[]> = {
    jw: ['James Robert Wheeler', 'JW', 'Jim Wheeler'],
    'james robert wheeler': ['James Robert Wheeler', 'JW', 'Jim Wheeler'],
    'jim wheeler': ['James Robert Wheeler', 'JW', 'Jim Wheeler'],
  }
  return aliases[name.toLowerCase()] ?? [name]
}

test('matchesInvolves - field matching, null safety, and alias resolution', () => {
  const fixtures = [
    { yaml: 'who: Alice Smith', name: 'Alice', expected: true, description: 'who field contains name' },
    {
      yaml: 'who:\n  - Alice Smith\n  - Bob Jones',
      name: 'Bob',
      expected: true,
      description: 'who array contains name',
    },
    { yaml: 'from: Alice Smith', name: 'Alice', expected: true, description: 'from field' },
    { yaml: 'to: Bob Jones', name: 'Bob', expected: true, description: 'to field' },
    { yaml: 'to:\n  - Alice\n  - Bob', name: 'Alice', expected: true, description: 'to array' },
    { yaml: 'name: Alice Smith', name: 'Alice', expected: true, description: 'name field (person doc)' },
    { yaml: 'rel:\n  - Alice Smith', name: 'Alice', expected: true, description: 'rel field' },
    { yaml: 'who: Bob Jones', name: 'Alice', expected: false, description: 'name not in doc' },
    { yaml: 'who: Alice, Bob, Carol', name: 'Bob', expected: true, description: 'comma-separated who' },
  ]
  for (const { yaml, name, expected, description } of fixtures) {
    assert({
      given: description,
      should: expected ? 'match' : 'not match',
      actual: matchesInvolves(md(yaml), name),
      expected,
    })
  }

  // Null safety & non-string rel regression
  assert({
    given: 'null/undefined name, empty rel, and numeric rel entries',
    should: 'never throw and still match valid entries',
    actual: [
      matchesInvolves(md('who: Alice Smith'), null as unknown as string),
      matchesInvolves(md('who: Alice Smith'), undefined as unknown as string),
      matchesInvolves(Document.fromMarkdown('---\nwho: Alice\nrel: []\n---\nContent'), 'Alice'),
      matchesInvolves(Document.fromMarkdown('---\nwho: Bob\nrel:\n  - Alice\n---\nContent'), 'Alice'),
      matchesInvolves(Document.fromMarkdown('---\nwho: Alice\nrel:\n  - 123\n  - projects/Foo\n---\nContent'), 'Foo'),
    ],
    expected: [false, false, true, true, true],
  })

  const resolverFixtures = [
    { yaml: 'from: Jim Wheeler', name: 'JW', expected: true, description: 'nickname -> full name in from' },
    { yaml: 'from: JW', name: 'Jim Wheeler', expected: true, description: 'full name -> nickname in from' },
    { yaml: 'who: James Robert Wheeler', name: 'JW', expected: true, description: 'nickname -> legal name in who' },
    { yaml: 'to: Jim Wheeler', name: 'JW', expected: true, description: 'nickname -> full name in to' },
    { yaml: 'from: Someone Else', name: 'JW', expected: false, description: 'unrelated person' },
    { yaml: 'from: Jim Wheeler', name: 'Unknown', expected: false, description: 'unknown fallback' },
  ]
  for (const { yaml, name, expected, description } of resolverFixtures) {
    assert({
      given: description,
      should: expected ? 'match' : 'not match',
      actual: matchesInvolves(md(yaml), name, mockResolver),
      expected,
    })
  }
})

test('matchesInvolvesAll and matchesInvolvesAny - AND/OR semantics and alias resolution', () => {
  assert({
    given: 'matchesInvolvesAll across matching, missing, group, and aliased participants',
    should: 'enforce AND semantics with alias expansion',
    actual: [
      matchesInvolvesAll(md('from: Alice Smith\nto: Bob Jones'), ['Alice Smith', 'Bob Jones']),
      matchesInvolvesAll(md('from: Alice Smith\nto: Bob Jones'), ['Alice Smith', 'Carol Quinn']),
      matchesInvolvesAll(md('who: Alice Smith, Bob Jones, Carol Quinn'), ['Alice Smith', 'Bob Jones']),
      matchesInvolvesAll(md('from: Jim Wheeler\nto: Alice Smith'), ['JW', 'Alice Smith'], mockResolver),
    ],
    expected: [true, false, true, true],
  })

  const twoParty = md('from: Alice Smith\nto: Bob Jones')
  assert({
    given: 'matchesInvolvesAny with one, none, or all names matching',
    should: 'enforce OR semantics',
    actual: [
      matchesInvolvesAny(twoParty, ['Alice Smith', 'Carol Quinn']),
      matchesInvolvesAny(twoParty, ['Carol Quinn', 'Dave Park']),
      matchesInvolvesAny(twoParty, ['Alice Smith', 'Bob Jones']),
    ],
    expected: [true, false, true],
  })
})

import ImmutableSet from '#shared/models/ImmutableSet/mod.ts'
import { assert, test } from '#test'
import Document from './mod.ts'

test('mixed relationships expose one ordered reference with its first explanation', () => {
  const doc = Document.fromMarkdown(`---
rel:
  - Jane Doe
  - projects/Atlas
  - ref: projects/Atlas
    reason: Funds the launch.
  - { ref: projects/Atlas, reason: Duplicate }
  - { ref: "goals/Keep;Together", reason: null }
  -
  - { reason: Orphan }
  - { ref: " " }
  - { ref: 42 }
---
Review`)
  assert({
    given: 'a mixture of bare, annotated, duplicate and missing references',
    should: 'expose only targets through rel and keep matching reasons on relationships',
    actual: [[...doc.rel], doc.relationships],
    expected: [
      ['Jane Doe', 'projects/Atlas', 'goals/Keep;Together'],
      [{ ref: 'Jane Doe' }, { ref: 'projects/Atlas', reason: 'Funds the launch.' }, { ref: 'goals/Keep;Together' }],
    ],
  })
})

test('editing references retains explanations until explicitly replaced', () => {
  const original = new Document({ rel: 'Jane Doe; projects/Atlas' }, 'Review')
  const project = { ref: 'projects/Atlas', reason: 'Approved: phase one' }
  const linked = original.addRel(project).addRel('Widget')
  const edited = linked.setRel(linked.rel.delete('Jane Doe'))
  const reloaded = Document.fromMarkdown(edited.toMarkdown())
  assert({
    given: 'an explanation added to a legacy link and a later string-only edit',
    should: 'round-trip mixed YAML and support replacing or removing reasons without mutating the input',
    actual: [
      original.yaml.rel,
      reloaded.yaml.rel,
      reloaded.relationships,
      reloaded.setRelationships(['projects/Atlas']).yaml.rel,
      reloaded.setRelationships([]).yaml.rel,
    ],
    expected: [
      'Jane Doe; projects/Atlas',
      [project, 'Widget'],
      [project, { ref: 'Widget' }],
      ['projects/Atlas'],
      undefined,
    ],
  })
})

const relFixtures = [
  {
    description: 'undefined rel returns empty ImmutableSet',
    yaml: { title: 'Test' },
    markdown: '# Test',
    expectedHas: [],
    expectedSize: 0,
  },
  {
    description: 'empty array rel returns empty ImmutableSet',
    yaml: { title: 'Test', rel: [] },
    markdown: '# Test',
    expectedHas: [],
    expectedSize: 0,
  },
  {
    description: 'single rel value in array',
    yaml: { title: 'Test', rel: ['bob'] },
    markdown: '# Test',
    expectedHas: ['bob'],
    expectedSize: 1,
  },
  {
    description: 'multiple rel values as array',
    yaml: { title: 'Test', rel: ['bob', 'steve', 'susie'] },
    markdown: '# Test',
    expectedHas: ['bob', 'steve', 'susie'],
    expectedSize: 3,
  },
  {
    description: 'multiple rel values as string (backwards compat)',
    yaml: { title: 'Test', rel: 'bob; steve; susie' },
    markdown: '# Test',
    expectedHas: ['bob', 'steve', 'susie'],
    expectedSize: 3,
  },
]

relFixtures.forEach((fixture) => {
  test(`Document.rel - ${fixture.description}`, () => {
    const doc = new Document(fixture.yaml, fixture.markdown)

    assert({
      given: fixture.description,
      should: `have size ${fixture.expectedSize}`,
      actual: doc.rel.size,
      expected: fixture.expectedSize,
    })

    fixture.expectedHas.forEach((value) => {
      assert({
        given: fixture.description,
        should: `have value "${value}"`,
        actual: doc.rel.has(value),
        expected: true,
      })
    })
  })
})

test('Document.rel - has() method works', () => {
  const doc = new Document({ rel: 'bob; steve; susie' }, '# Test')

  assert({
    given: 'document with rel "bob; steve; susie"',
    should: 'return true for has("bob")',
    actual: doc.rel.has('bob'),
    expected: true,
  })

  assert({
    given: 'document with rel "bob; steve; susie"',
    should: 'return false for has("alice")',
    actual: doc.rel.has('alice'),
    expected: false,
  })
})

const addRelFixtures = [
  {
    description: 'add single rel as string to empty',
    initial: { title: 'Test' },
    addRel: 'bob',
    expectedHas: ['bob'],
    expectedSize: 1,
  },
  {
    description: 'add single rel as string to existing',
    initial: { title: 'Test', rel: ['alice'] },
    addRel: 'bob',
    expectedHas: ['alice', 'bob'],
    expectedSize: 2,
  },
  {
    description: 'add multiple rel as string',
    initial: { title: 'Test', rel: ['alice'] },
    addRel: 'bob; steve',
    expectedHas: ['alice', 'bob', 'steve'],
    expectedSize: 3,
  },
  {
    description: 'add ImmutableSet to empty',
    initial: { title: 'Test' },
    addRel: ImmutableSet._fromArray(ImmutableSet<string>, ['bob', 'steve']),
    expectedHas: ['bob', 'steve'],
    expectedSize: 2,
  },
  {
    description: 'add ImmutableSet to existing',
    initial: { title: 'Test', rel: ['alice', 'charlie'] },
    addRel: ImmutableSet._fromArray(ImmutableSet<string>, ['bob', 'steve']),
    expectedHas: ['alice', 'charlie', 'bob', 'steve'],
    expectedSize: 4,
  },
  {
    description: 'add duplicate value (no duplicates in set)',
    initial: { title: 'Test', rel: ['bob', 'alice'] },
    addRel: 'bob',
    expectedHas: ['bob', 'alice'],
    expectedSize: 2,
  },
  {
    description: 'add empty string',
    initial: { title: 'Test', rel: ['bob'] },
    addRel: '',
    expectedHas: ['bob'],
    expectedSize: 1,
  },
]

addRelFixtures.forEach((fixture) => {
  test(`Document.addRel - ${fixture.description}`, () => {
    const doc = new Document(fixture.initial, '# Test')
    const updated = doc.addRel(fixture.addRel)

    assert({
      given: fixture.description,
      should: `have size ${fixture.expectedSize}`,
      actual: updated.rel.size,
      expected: fixture.expectedSize,
    })

    fixture.expectedHas.forEach((value) => {
      assert({
        given: fixture.description,
        should: `have value "${value}"`,
        actual: updated.rel.has(value),
        expected: true,
      })
    })

    // Verify immutability - original unchanged
    assert({
      given: fixture.description,
      should: 'not modify original document',
      actual: doc.rel.size,
      expected: Array.isArray(fixture.initial.rel) ? fixture.initial.rel.length : 0,
    })
  })
})

test('Document.addRel - has() works with added values', () => {
  const doc = new Document({ rel: ['alice'] }, '# Test')
  const updated = doc.addRel('bob; steve')

  assert({
    given: 'document with added rel values',
    should: 'have original value',
    actual: updated.rel.has('alice'),
    expected: true,
  })

  assert({
    given: 'document with added rel values',
    should: 'have first added value',
    actual: updated.rel.has('bob'),
    expected: true,
  })

  assert({
    given: 'document with added rel values',
    should: 'have second added value',
    actual: updated.rel.has('steve'),
    expected: true,
  })
})

const setRelFixtures = [
  {
    description: 'set rel on document with no rel',
    initial: { title: 'Test' },
    setRel: ImmutableSet._fromArray(ImmutableSet<string>, ['bob', 'steve']),
    expectedHas: ['bob', 'steve'],
    expectedSize: 2,
  },
  {
    description: 'replace existing rel',
    initial: { title: 'Test', rel: ['alice', 'charlie'] },
    setRel: ImmutableSet._fromArray(ImmutableSet<string>, ['bob', 'steve']),
    expectedHas: ['bob', 'steve'],
    expectedSize: 2,
  },
  {
    description: 'set empty rel',
    initial: { title: 'Test', rel: ['bob', 'steve'] },
    setRel: new ImmutableSet<string>(),
    expectedHas: [],
    expectedSize: 0,
  },
  {
    description: 'set single rel value',
    initial: { title: 'Test' },
    setRel: ImmutableSet._fromArray(ImmutableSet<string>, ['bob']),
    expectedHas: ['bob'],
    expectedSize: 1,
  },
]

setRelFixtures.forEach((fixture) => {
  test(`Document.setRel - ${fixture.description}`, () => {
    const doc = new Document(fixture.initial, '# Test')
    const updated = doc.setRel(fixture.setRel)

    assert({
      given: fixture.description,
      should: `have size ${fixture.expectedSize}`,
      actual: updated.rel.size,
      expected: fixture.expectedSize,
    })

    fixture.expectedHas.forEach((value) => {
      assert({
        given: fixture.description,
        should: `have value "${value}"`,
        actual: updated.rel.has(value),
        expected: true,
      })
    })

    // Verify immutability - original unchanged
    assert({
      given: fixture.description,
      should: 'not modify original document',
      actual: doc.rel.size,
      expected: Array.isArray(fixture.initial.rel) ? fixture.initial.rel.length : 0,
    })
  })
})

test('Document.setRel - stores as array in yaml', () => {
  const doc = new Document({ title: 'Test' }, '# Test')
  const updated = doc.setRel(ImmutableSet._fromArray(ImmutableSet<string>, ['bob', 'steve', 'susie']))

  assert({
    given: 'document with rel set',
    should: 'store rel as array in yaml',
    actual: Array.isArray(updated.yaml['rel']),
    expected: true,
  })

  assert({
    given: 'document with rel set',
    should: 'have correct array values',
    actual: (updated.yaml['rel'] as string[]).sort().join(','),
    expected: 'bob,steve,susie',
  })
})

test('Document.setRel - empty rel sets yaml to undefined', () => {
  const doc = new Document({ title: 'Test', rel: ['bob'] }, '# Test')
  const updated = doc.setRel(new ImmutableSet<string>())

  assert({
    given: 'document with empty rel set',
    should: 'set yaml rel to undefined',
    actual: updated.yaml['rel'],
    expected: undefined,
  })
})

test('Document.setRel - markdown-link entries survive the YAML round-trip', () => {
  // rel can carry external artifact links: the serializer must quote the
  // string so `[` does not re-parse as a YAML flow sequence.
  const link = '[Atlas Revenue Model](https://docs.google.com/spreadsheets/d/abc123/edit)'
  const doc = new Document({ title: 'Test' }, '# Test').setRel(ImmutableSet._fromArray(ImmutableSet<string>, [link]))
  const reparsed = Document.fromMarkdown(doc.toMarkdown())

  assert({
    given: 'a rel entry shaped as a markdown link',
    should: 'come back as the same single string after serialize + parse',
    actual: Array.from(reparsed.rel),
    expected: [link],
  })
})

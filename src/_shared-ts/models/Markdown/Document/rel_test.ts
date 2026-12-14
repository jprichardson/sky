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

const fixtures = [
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

fixtures.forEach((fixture) => {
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

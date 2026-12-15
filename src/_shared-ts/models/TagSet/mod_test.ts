import TagSet from '#shared/models/TagSet/mod.ts'
import { assert, test } from '#test'

test('TagSet construction - fromArray, fromString, fromUnknown, and toString', () => {
  const tags = ['Russian Invasion', 'Family', 'Friends']
  const expected = 'Russian Invasion; Family; Friends'

  let fromAdd = new TagSet()
  for (const tag of tags) fromAdd = fromAdd.add(tag)

  assert({
    given: 'array, string, trailing semicolon, add(), null, and undefined inputs',
    should: 'normalize to semicolon-separated strings',
    actual: [
      TagSet.fromArray(tags).toString(),
      TagSet.fromString(expected).toString(),
      TagSet.fromString(`${expected};`).toString(),
      TagSet.fromUnknown(expected).toString(),
      TagSet.fromUnknown(`${expected};`).toString(),
      TagSet.fromUnknown(tags).toString(),
      TagSet.fromUnknown(undefined).toString(),
      TagSet.fromUnknown(null).toString(),
      fromAdd.toString(),
    ],
    expected: [expected, expected, expected, expected, expected, expected, '', '', expected],
  })
})

test('TagSet::isValidTag() - valid, invalid, and edge cases', () => {
  const valid = [
    'simple',
    'with-hyphen',
    'with_underscore',
    'With Spaces',
    'Assets/ETH',
    'namespace:tag',
    'v1.0.0',
    '123',
    'Mix123_of-ALL/chars:v1.0',
    'Russian Invasion',
  ]
  for (const tag of valid) {
    assert({ given: `valid tag "${tag}"`, should: 'be valid', expected: true, actual: TagSet.isValidTag(tag) })
  }

  const invalid = ['', '   ', 'has;semicolon', ';', 'tag;', ';tag', '\t\n  \r', null as any, undefined as any]
  for (const tag of invalid) {
    assert({
      given: `invalid tag ${JSON.stringify(tag)}`,
      should: 'be invalid',
      expected: false,
      actual: TagSet.isValidTag(tag),
    })
  }
})

test('TagSet.replace() - middle, first, last, and missing', () => {
  const tagSet = TagSet.fromUnknown(['Apples', 'Bananas', 'Pears'])
  assert({
    given: 'a 3-tag set replacing middle, first, last, or missing entries',
    should: 'preserve order when replacing and return unchanged when missing',
    actual: [
      String(tagSet.replace('Bananas', 'Cherries')),
      String(tagSet.replace('Apples', 'Cherries')),
      String(tagSet.replace('Pears', 'Cherries')),
      String(tagSet.replace('yyy', 'xxx')),
    ],
    expected: [
      'Apples; Cherries; Pears',
      'Cherries; Bananas; Pears',
      'Apples; Bananas; Cherries',
      'Apples; Bananas; Pears',
    ],
  })
})

test('TagSet.union() - symmetric union without duplicates', () => {
  const tagSet1 = TagSet.fromArray(['Russian Invasion', 'Family', 'Friends'])
  const tagSet2 = TagSet.fromArray(['Cooking', 'Performance', 'Russian Invasion'])
  const expected = ['Cooking', 'Family', 'Friends', 'Performance', 'Russian Invasion']

  const union1 = tagSet1.union(tagSet2)
  const union2 = tagSet2.union(tagSet1)
  const sorted = Array.from(union1).map(String).sort()

  assert({
    given: 'two intersecting TagSets',
    should: 'produce symmetric deduplicated union formatted with "; "',
    actual: [union1.equals(union2), sorted, union1.toString().includes('; ')],
    expected: [true, expected, true],
  })
})

import { assert, test } from '#test'
import { contactLine, contactRank } from './contact.ts'
import PersonDocument from './mod.ts'

test('Person.name - returns first name when name is string', () => {
  const person = new PersonDocument({ name: 'John Doe' })

  assert({
    given: 'person with string name',
    should: 'return the name',
    actual: person.name,
    expected: 'John Doe',
  })
})

test('Person.name - returns first name when name is array', () => {
  const person = new PersonDocument({ name: ['John Doe', 'Jane Doe'] })

  assert({
    given: 'person with array of names',
    should: 'return first name',
    actual: person.name,
    expected: 'John Doe',
  })
})

test('Person.name - returns empty string when name is missing', () => {
  const person = new PersonDocument({})

  assert({
    given: 'person with no name',
    should: 'return empty string',
    actual: person.name,
    expected: '',
  })
})

test('Person.name - returns empty string when name is null', () => {
  const person = new PersonDocument({ name: null })

  assert({
    given: 'person with null name',
    should: 'return empty string',
    actual: person.name,
    expected: '',
  })
})

test('Person.name - returns empty string when name is empty array', () => {
  const person = new PersonDocument({ name: [] })

  assert({
    given: 'person with empty array name',
    should: 'return empty string',
    actual: person.name,
    expected: '',
  })
})

test('Person.name - returns empty string when name is empty string', () => {
  const person = new PersonDocument({ name: '' })

  assert({
    given: 'person with empty string name',
    should: 'return empty string (first item of names array)',
    actual: person.name,
    expected: '',
  })
})

test('Person.name - works with who normalization', () => {
  const person = new PersonDocument({ who: 'John Doe' })

  assert({
    given: 'person created with who field',
    should: 'return normalized name',
    actual: person.name,
    expected: 'John Doe',
  })
})

test('Person.name - returns first name from who array', () => {
  const person = new PersonDocument({ who: ['John Doe', 'Jane Doe', 'Jack Doe'] })

  assert({
    given: 'person created with who array',
    should: 'return first name from array',
    actual: person.name,
    expected: 'John Doe',
  })
})

test('Person.name - returns empty string for invalid types', () => {
  const person = new PersonDocument({ name: 123 })

  assert({
    given: 'person with number as name',
    should: 'return empty string',
    actual: person.name,
    expected: '',
  })
})

test('Person.names - returns array with single name when name is string', () => {
  const person = new PersonDocument({ name: 'John Doe' })

  assert({
    given: 'person with string name',
    should: 'return array with single name',
    actual: person.names,
    expected: ['John Doe'],
  })
})

test('Person.names - returns array as-is when name is array', () => {
  const person = new PersonDocument({ name: ['John Doe', 'Jane Doe'] })

  assert({
    given: 'person with array name',
    should: 'return array as-is',
    actual: person.names,
    expected: ['John Doe', 'Jane Doe'],
  })
})

test('Person.names - returns empty array when name is undefined', () => {
  const person = new PersonDocument({})

  assert({
    given: 'person with no name',
    should: 'return empty array',
    actual: person.names,
    expected: [],
  })
})

test('Person.names - returns empty array when name is null', () => {
  const person = new PersonDocument({ name: null })

  assert({
    given: 'person with null name',
    should: 'return empty array',
    actual: person.names,
    expected: [],
  })
})

test('Person.names - returns array with empty string when name is empty string', () => {
  const person = new PersonDocument({ name: '' })

  assert({
    given: 'person with empty string name',
    should: 'return array with empty string',
    actual: person.names,
    expected: [''],
  })
})

test('Person.names - works with who normalization', () => {
  const person = new PersonDocument({ who: 'John Doe' })

  assert({
    given: 'person created with who field',
    should: 'return array with normalized name',
    actual: person.names,
    expected: ['John Doe'],
  })
})

test('Person.names - works with who array normalization', () => {
  const person = new PersonDocument({ who: ['John Doe', 'Jane Doe', 'Jack Doe'] })

  assert({
    given: 'person created with who array',
    should: 'return array with normalized names',
    actual: person.names,
    expected: ['John Doe', 'Jane Doe', 'Jack Doe'],
  })
})

test('Person.names - returns empty array for non-string non-array name', () => {
  const person = new PersonDocument({ name: 123 })

  assert({
    given: 'person with number as name',
    should: 'return empty array',
    actual: person.names,
    expected: [],
  })
})

test('contactLine - places read as people say them, and read back exactly', () => {
  const ranks = [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 123]
  assert({
    given: 'places from first through one hundred twenty-third, and a person with no contact logged',
    should: 'use st, nd, rd and th as English does, teens included, and give each place back unchanged',
    actual: {
      words: ranks.map((rank) => contactLine({ rank, lastContact: null }).split(' ')[3]),
      back: ranks.map((rank) => contactRank(contactLine({ rank, lastContact: '2026-10-28' }))),
      none: [contactLine(null), contactRank(contactLine(null))],
      dated: contactLine({ rank: 7, lastContact: '2026-10-28T14:00:00Z' }),
    },
    expected: {
      words: ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '123rd'],
      back: ranks,
      none: ['> Contact: no contact logged', undefined],
      dated: '> Contact: your 7th most active contact · last in touch 2026-10-28',
    },
  })
})

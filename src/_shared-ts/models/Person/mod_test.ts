import { assert, test } from '#test'
import { PlainDate, PlainYearMonth } from '#universal/dates/nbdt/mod.ts'
import { lineKey, MAX_WORDS_PER_LINE, overCap, toFactLines, wordCount } from './format.ts'
import Person from './mod.ts'

test('Person.create - creates person with template', () => {
  const person = Person.create({
    name: 'John Doe',
    email: {
      personal: 'john@example.com',
      business: 'john@work.com',
    },
    met: '2025-10-12',
  })

  assert({
    given: 'person YAML data',
    should: 'create Person instance with name accessor',
    actual: person.name,
    expected: 'John Doe',
  })

  assert({
    given: 'person YAML data',
    should: 'create Person instance with met accessor',
    actual: person.met,
    expected: PlainDate.from('2025-10-12'),
  })

  assert({
    given: 'person YAML data',
    should: 'generate markdown template',
    actual: person.markdown.includes('# John Doe'),
    expected: true,
  })

  assert({
    given: 'person YAML data',
    should: 'include Background section',
    actual: person.markdown.includes('## Background'),
    expected: true,
  })
})

test('Person.fromMarkdown - loads person from markdown', () => {
  const markdown = `---
name: Jane Smith
email:
  personal: jane@example.com
  business: jane@work.com
title: CEO
org: Acme Corp
location: New York
met: "2025-01-15"
tags: Friend/Close
created: "2025-10-12"
updated: "2025-10-12"
---

# Jane Smith

## Overview

Great person to work with.

## Family / Relationships

## Background

## Info
`

  const person = Person.fromMarkdown(markdown)

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse name',
    actual: person.name,
    expected: 'Jane Smith',
  })

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse title',
    actual: person.title,
    expected: 'CEO',
  })

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse org',
    actual: person.org,
    expected: 'Acme Corp',
  })

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse location',
    actual: person.location,
    expected: 'New York',
  })

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse met date',
    actual: person.met,
    expected: PlainDate.from('2025-01-15'),
  })

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse tags',
    actual: person.tags.has('Friend/Close'),
    expected: true,
  })

  assert({
    given: 'markdown with YAML frontmatter',
    should: 'parse markdown content',
    actual: person.markdown.includes('Great person to work with'),
    expected: true,
  })
})

test('Person.toMarkdown - round trip', () => {
  const person = Person.create({
    name: 'Bob Johnson',
    email: {
      personal: 'bob@example.com',
    },
    title: 'Engineer',
    met: '2025-06-01',
    tags: 'Work/Colleague',
  })

  const markdown = person.toMarkdown()
  const loaded = Person.fromMarkdown(markdown)

  assert({
    given: 'person converted to markdown and back',
    should: 'preserve name',
    actual: loaded.name,
    expected: 'Bob Johnson',
  })

  assert({
    given: 'person converted to markdown and back',
    should: 'preserve title',
    actual: loaded.title,
    expected: 'Engineer',
  })

  assert({
    given: 'person converted to markdown and back',
    should: 'preserve tags',
    actual: loaded.tags.has('Work/Colleague'),
    expected: true,
  })
})

test('Person.met - supports PlainYearMonth when only year-month provided', () => {
  const person = Person.create({
    name: 'Year Month Person',
    met: '2024-06',
  })

  assert({
    given: 'person with met as YYYY-MM',
    should: 'return PlainYearMonth',
    actual: person.met,
    expected: PlainYearMonth.from('2024-06'),
  })

  assert({
    given: 'PlainYearMonth met',
    should: 'have correct year',
    actual: person.met?.year,
    expected: 2024,
  })
})

test('Person - inherits Document functionality', () => {
  const person = Person.create({
    name: 'Alice Cooper',
    met: '2025-03-15',
  })

  assert({
    given: 'newly created person',
    should: 'have created date set',
    actual: person.created !== undefined,
    expected: true,
  })

  assert({
    given: 'newly created person',
    should: 'have updated date set',
    actual: person.updated !== undefined,
    expected: true,
  })

  // Test tag functionality
  const withTags = person.updateTags(person.tags.add('Friend/Close'))

  assert({
    given: 'person with added tag',
    should: 'have the tag',
    actual: withTags.tags.has('Friend/Close'),
    expected: true,
  })
})

test('Person constructor - normalizes who to name when who exists', () => {
  const person = new Person({ who: 'John Doe' })

  assert({
    given: 'person with who field',
    should: 'convert who to name',
    actual: person.yaml['name'],
    expected: 'John Doe',
  })

  assert({
    given: 'person with who field',
    should: 'remove who field',
    actual: person.yaml['who'],
    expected: undefined,
  })
})

test('Person constructor - normalizes who array to name when who exists', () => {
  const person = new Person({ who: ['John Doe', 'Jane Doe'] })

  assert({
    given: 'person with who array',
    should: 'convert who array to name',
    actual: person.yaml['name'],
    expected: ['John Doe', 'Jane Doe'],
  })

  assert({
    given: 'person with who array',
    should: 'remove who field',
    actual: person.yaml['who'],
    expected: undefined,
  })
})

test('Person constructor - preserves existing name when who does not exist', () => {
  const person = new Person({ name: 'John Doe' })

  assert({
    given: 'person with name field only',
    should: 'preserve name field',
    actual: person.yaml['name'],
    expected: 'John Doe',
  })

  assert({
    given: 'person with name field only',
    should: 'not have who field',
    actual: person.yaml['who'],
    expected: undefined,
  })
})

test('Person constructor - who takes precedence when both who and name exist', () => {
  const person = new Person({ who: 'John from who', name: 'John from name' })

  assert({
    given: 'person with both who and name fields',
    should: 'use who value for name',
    actual: person.yaml['name'],
    expected: 'John from who',
  })

  assert({
    given: 'person with both who and name fields',
    should: 'remove who field',
    actual: person.yaml['who'],
    expected: undefined,
  })
})

test('Person constructor - handles missing name and who', () => {
  const person = new Person({})

  assert({
    given: 'person with no name or who',
    should: 'have undefined name',
    actual: person.yaml['name'],
    expected: undefined,
  })

  assert({
    given: 'person with no name or who',
    should: 'have undefined who',
    actual: person.yaml['who'],
    expected: undefined,
  })
})

test('Person constructor - handles null who', () => {
  const person = new Person({ who: null, name: 'John Doe' })

  assert({
    given: 'person with null who and existing name',
    should: 'preserve name (null is falsy)',
    actual: person.yaml['name'],
    expected: 'John Doe',
  })

  assert({
    given: 'person with null who',
    should: 'preserve null who (not deleted)',
    actual: person.yaml['who'],
    expected: null,
  })
})

test('Person constructor - handles empty string who', () => {
  const person = new Person({ who: '' })

  assert({
    given: 'person with empty string who',
    should: 'not convert to name (empty is falsy)',
    actual: person.yaml['name'],
    expected: undefined,
  })

  assert({
    given: 'person with empty string who',
    should: 'preserve empty who (not deleted)',
    actual: person.yaml['who'],
    expected: '',
  })
})

test('Person constructor - preserves other yaml fields during normalization', () => {
  const person = new Person({
    who: 'John Doe',
    email: 'john@example.com',
    title: 'Engineer',
  })

  assert({
    given: 'person with who and other fields',
    should: 'convert who to name',
    actual: person.yaml['name'],
    expected: 'John Doe',
  })

  assert({
    given: 'person with who and other fields',
    should: 'remove who field',
    actual: person.yaml['who'],
    expected: undefined,
  })

  assert({
    given: 'person with who and other fields',
    should: 'preserve email field',
    actual: person.yaml['email'],
    expected: 'john@example.com',
  })

  assert({
    given: 'person with who and other fields',
    should: 'preserve title field',
    actual: person.yaml['title'],
    expected: 'Engineer',
  })
})

test('Person.fromMarkdown - normalizes who to name from markdown', () => {
  const markdown = `---
who: Jane Doe
site: http://example.com
---

# Jane Doe`

  const person = Person.fromMarkdown(markdown)

  assert({
    given: 'markdown with who field',
    should: 'convert who to name',
    actual: person.yaml['name'],
    expected: 'Jane Doe',
  })

  assert({
    given: 'markdown with who field',
    should: 'remove who field',
    actual: person.yaml['who'],
    expected: undefined,
  })

  assert({
    given: 'markdown with other fields',
    should: 'preserve site field',
    actual: person.yaml['site'],
    expected: 'http://example.com',
  })
})

test('Person roundtrip - who to name conversion persists in markdown output', () => {
  const inputMarkdown = `---
who: Jane Doe
site: http://example.com
tags: Lego
---

# Jane Doe

Some content here.`

  const person = Person.fromMarkdown(inputMarkdown)
  const outputMarkdown = person.toMarkdown()

  assert({
    given: 'markdown with who field after roundtrip',
    should: 'contain name in output',
    actual: outputMarkdown.includes('name: Jane Doe'),
    expected: true,
  })

  assert({
    given: 'markdown with who field after roundtrip',
    should: 'not contain who in output',
    actual: outputMarkdown.includes('who:'),
    expected: false,
  })

  assert({
    given: 'markdown with who field after roundtrip',
    should: 'preserve other fields',
    actual: outputMarkdown.includes('site: http://example.com'),
    expected: true,
  })

  assert({
    given: 'markdown with who field after roundtrip',
    should: 'preserve markdown content',
    actual: outputMarkdown.includes('Some content here.'),
    expected: true,
  })
})

test('toFactLines - chained clauses and sentences become one line per fact', () => {
  assert({
    given: 'a semicolon chain and a two-sentence line',
    should: 'split on the semicolon and the sentence end, capitalizing a cut piece unless it is a brand',
    actual: toFactLines('Runs the vendor program; reports to the platform lead. Joined Atlas in 2024; iPhone user.'),
    expected: ['Runs the vendor program', 'Reports to the platform lead.', 'Joined Atlas in 2024', 'iPhone user.'],
  })
})

test('toFactLines - abbreviations, initials, and dotted forms never split', () => {
  assert({
    given: 'periods that do not end a sentence',
    should: 'split only at the real sentence end',
    actual: toFactLines(
      'Met Dr. Quinn and J. Park in St. Louis. Served in the U.S. Army for four years. Now at Atlas.',
    ),
    expected: ['Met Dr. Quinn and J. Park in St. Louis.', 'Served in the U.S. Army for four years.', 'Now at Atlas.'],
  })
})

test('toFactLines - headings, heading echoes, list markers, and blank lines drop', () => {
  assert({
    given: 'model output carrying a heading, an echo of the section name, and bullets',
    should: 'keep only the facts, unbulleted',
    actual: toFactLines(['## Overview', 'Overview', '', '- Platform lead at Example Corp.', '1. Met via Atlas.']),
    expected: ['Platform lead at Example Corp.', 'Met via Atlas.'],
  })
})

test('wordCount / overCap - the cap is counted on whitespace', () => {
  const fits = Array.from({ length: MAX_WORDS_PER_LINE }, (_, i) => `w${i}`).join(' ')
  const over = `${fits} extra`
  assert({
    given: 'a line at the cap and one word past it',
    should: 'count words and name the first line over the cap',
    actual: { fits: wordCount(fits), over: wordCount(over), first: overCap([fits, over]) },
    expected: { fits: MAX_WORDS_PER_LINE, over: MAX_WORDS_PER_LINE + 1, first: over },
  })
})

test('lineKey - marker, case, and terminal period do not distinguish lines', () => {
  assert({
    given: 'the same fact as a bullet, bare, and with a period',
    should: 'produce one key',
    actual: new Set([lineKey('- Partner: Jordan.'), lineKey('partner: jordan'), lineKey('  Partner: Jordan  ')]).size,
    expected: 1,
  })
})

test('Person.slug - returns lowercase slugified name', () => {
  const person = new Person({ name: 'John Doe' })

  assert({
    given: 'person with name "John Doe"',
    should: 'return lowercase slug',
    actual: person.slug,
    expected: 'john-doe',
  })
})

test('Person.slug - handles special characters', () => {
  const person = new Person({ name: "O'Brien & Associates" })

  assert({
    given: 'person with special characters',
    should: 'return slugified version',
    actual: person.slug,
    expected: 'obrien-associates',
  })
})

test('Person.slug - returns empty string when name is empty', () => {
  const person = new Person({})

  assert({
    given: 'person with no name',
    should: 'return empty string',
    actual: person.slug,
    expected: '',
  })
})

test('Person.slugPreserveCase - preserves case in slug', () => {
  const person = new Person({ name: 'John Doe' })

  assert({
    given: 'person with name "John Doe"',
    should: 'return slug with preserved case',
    actual: person.slugPreserveCase,
    expected: 'John-Doe',
  })
})

test('Person.slugPreserveCase - preserves case with special characters', () => {
  const person = new Person({ name: "O'Brien & Associates" })

  assert({
    given: 'person with special characters',
    should: 'return slug with preserved case',
    actual: person.slugPreserveCase,
    expected: 'OBrien-Associates',
  })
})

test('Person.slugPreserveCase - returns empty string when name is empty', () => {
  const person = new Person({})

  assert({
    given: 'person with no name',
    should: 'return empty string',
    actual: person.slugPreserveCase,
    expected: '',
  })
})

test('Person.slug - works with who normalization', () => {
  const person = new Person({ who: 'Jane Smith' })

  assert({
    given: 'person created with who field',
    should: 'return lowercase slug from normalized name',
    actual: person.slug,
    expected: 'jane-smith',
  })
})

test('Person.slugPreserveCase - works with who normalization', () => {
  const person = new Person({ who: 'Jane Smith' })

  assert({
    given: 'person created with who field',
    should: 'return case-preserved slug from normalized name',
    actual: person.slugPreserveCase,
    expected: 'Jane-Smith',
  })
})

test('Person.slug - uses first name from array', () => {
  const person = new Person({ name: ['John Doe', 'Jane Doe'] })

  assert({
    given: 'person with array of names',
    should: 'return slug of first name',
    actual: person.slug,
    expected: 'john-doe',
  })
})

test('Person.slugPreserveCase - uses first name from array', () => {
  const person = new Person({ name: ['John Doe', 'Jane Doe'] })

  assert({
    given: 'person with array of names',
    should: 'return case-preserved slug of first name',
    actual: person.slugPreserveCase,
    expected: 'John-Doe',
  })
})

import { parse } from 'yaml'
import type { Link } from '#shared/models/Markdown/Link/mod.ts'
import { assert, loadFixturesSync, test } from '#test'
import { changeLinks } from './changeLinks.ts'
import Document from './mod.ts'

const FIXTURES = loadFixturesSync(import.meta.url)

test('Document: links', function () {
  const given = 'A standard day markdown file'
  const should = 'Parse and links'

  const contents = FIXTURES['2022-12-30_day-with-links.md']
  const doc = Document.fromMarkdown(contents)

  assert({ given, should, expected: 1, actual: doc.links.size })

  const expected = { label: 'super_long_essay', href: 'https://example.com' }
  const actual = doc.links.get('super_long_essay')

  assert({ given, should, expected, actual })
})

test('editing links compares only refs and preserves existing explanations', () => {
  const source = `---
rel:
  - ref: projects/Atlas
    reason: "Approved: rollout" # keep this
  - Jane Doe
  - { ref: Widget, reason: Prior work }
---
Body`
  const jane = { ref: 'Jane Doe', reason: 'Reviewed the plan' }
  const changed = changeLinks(source, ['projects/atlas', jane], ['widget'], (ref) => ref.toLowerCase())
  assert({
    given: 'an alias, an added explanation and an annotated link to remove',
    should: 'retain the original reason, its comment and the exact spelling of each surviving reference',
    actual: [
      parse(changed.split('---')[1]!).rel,
      changed.includes('"Approved: rollout" # keep this'),
      changeLinks(changed, [jane], []) === changed,
    ],
    expected: [[{ ref: 'projects/Atlas', reason: 'Approved: rollout' }, jane], true, true],
  })
})

test('link updates accept empty frontmatter and retain BOM, CRLF and the exact body', () => {
  const source = '\uFEFF---\r\n---\r\n\r\nFirst paragraph.\r\n\r\nSecond paragraph.\r\n'
  const changed = changeLinks(source, ['places/FR'], [])
  const metadata = parse(changed.split('---')[1]!)
  assert({
    given: 'valid empty frontmatter followed by two paragraphs',
    should: 'add rel without a second YAML header or a body rewrite',
    actual: [
      metadata.rel,
      changed.startsWith('\uFEFF---\r\n'),
      changed.slice(changed.indexOf('\r\n---\r\n') + 7),
      changeLinks(changed, ['places/FR'], []) === changed,
    ],
    expected: [['places/FR'], true, '\r\nFirst paragraph.\r\n\r\nSecond paragraph.\r\n', true],
  })
})

const EXTRACT_LABEL_FIXTURES: [string, string[]][] = [
  ['Read Alex follow-up [alex-follows-up][]', ['alex-follows-up']],
  ['Check the [documentation][docs]', ['docs']],
  ['No reference here', []],
  ['Multiple [first][first-ref] and [second][second-ref]', ['first-ref', 'second-ref']],
  ['Complex case with [inline][] and [text][ref] and [another-ref][]', ['inline', 'ref', 'another-ref']],
  // Whitespace-only labels are not reference links — pasted rich text emits them
  ['Pasted numbering {[1][ ][ Review the list', []],
  ['Blank shortcut [ ][] stays out', []],
  ['Mixed [1][ ] and [real][ref]', ['ref']],
]

test('Document#extractReferenceLabels', function () {
  for (const [input, labels] of EXTRACT_LABEL_FIXTURES) {
    assert({
      given: `Input: ${input}}`,
      should: `Should return [${labels.join(',')}]`,
      expected: labels,
      actual: Document.extractReferenceLabels(input),
    })
  }
})

const FIXTURE = `
---
tags: Test; Marketing
---

# **2022-12-30 - Fri**

## Personal Commitments
-

## Personal Complete
-

## Professional Commitments
- 18:00 > Read [super long essay][super_long_essay]
- 19:00 > Visit [crazy_site][]

## Professional Complete
-


[super_long_essay]: https://example.com
[crazy_site]: https://google.com
`.trim()

test(`${Document.name}.referenceLinks()`, () => {
  const given = 'A standard day markdown file with reference links'
  const should = 'Should extract'

  const input = ['- 18:00 > Read [super long essay][super_long_essay]', '- 19:00 > Visit [crazy_site][]'].join('\n')

  const expectedLinks = new Map<string, Link>()
  expectedLinks.set('super_long_essay', { label: 'super_long_essay', href: 'https://example.com' })
  expectedLinks.set('crazy_site', { label: 'crazy_site', href: 'https://google.com' })

  const doc = Document.fromMarkdown(FIXTURE)

  const expected = JSON.stringify(Array.from(expectedLinks.entries()), null, 2)
  const actualLinks = doc.referenceLinks(input)
  const actual = JSON.stringify(Array.from(actualLinks.entries()), null, 2)

  assert({
    given,
    should,
    expected,
    actual,
  })
})

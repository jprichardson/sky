import { assert, loadFixturesSync, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { unclosedFence } from './_stripHtmlComments.ts'
import Document from './mod.ts'

const FIXTURES = loadFixturesSync(import.meta.url)

test('Document: clone()', function () {
  let given = 'A standard day markdown file '
  const should = 'Should clone'

  Object.entries(FIXTURES).forEach(([fileName, contents]) => {
    const doc = Document.fromMarkdown(contents)
    const cloneDoc = doc.clone()

    const expected = contents
    const actual = cloneDoc.toMarkdown()

    given += fileName
    assert({ given, should, expected, actual })
  })
})

test('Document - created returns PlainDate when date string exists', () => {
  const markdown = `---
title: Created Test
created: 2025-10-11
---

# Test`

  const doc = Document.fromMarkdown(markdown)

  assert({
    given: 'a document with created date',
    should: 'return a PlainDate instance',
    actual: doc.created instanceof PlainDate,
    expected: true,
  })
  assert({ actual: doc.created?.ymd, expected: '2025-10-11' })
})

test('Document - created returns undefined when not set', () => {
  const markdown = `---
title: No Created Date
---

# Test`

  const doc = Document.fromMarkdown(markdown)

  assert({ actual: doc.created, expected: undefined })
})

test('Document - updated returns PlainDate when date string exists', () => {
  const markdown = `---
title: Updated Test
updated: 2025-10-11
---

# Test`

  const doc = Document.fromMarkdown(markdown)

  assert({
    given: 'a document with updated date',
    should: 'return a PlainDate instance',
    actual: doc.updated instanceof PlainDate,
    expected: true,
  })
  assert({ actual: doc.updated?.ymd, expected: '2025-10-11' })
})

test('Document - updated returns undefined when not set', () => {
  const markdown = `---
title: No Updated Date
---

# Test`

  const doc = Document.fromMarkdown(markdown)

  assert({ actual: doc.updated, expected: undefined })
})

test('Document - created and updated work together', () => {
  const markdown = `---
title: Both Dates
created: 2025-10-10
updated: 2025-10-11
---

# Test`

  const doc = Document.fromMarkdown(markdown)

  assert({ actual: doc.created instanceof PlainDate, expected: true })
  assert({ actual: doc.updated instanceof PlainDate, expected: true })
  assert({ actual: doc.created?.ymd, expected: '2025-10-10' })
  assert({ actual: doc.updated?.ymd, expected: '2025-10-11' })
})

test('Document.ensureCreatedUpdated - sets both dates when neither exists', () => {
  const markdown = `---
title: Test
---

# Test`

  const doc = Document.fromMarkdown(markdown)
  const updated = doc.ensureCreatedUpdated()
  const today = PlainDate.today().ymd

  assert({ actual: updated.created?.ymd, expected: today })
  assert({ actual: updated.updated?.ymd, expected: today })
})

test('Document.ensureCreatedUpdated - preserves created but updates updated', () => {
  const markdown = `---
title: Test
created: 2025-10-10
---

# Test`

  const doc = Document.fromMarkdown(markdown)
  const updated = doc.ensureCreatedUpdated()
  const today = PlainDate.today().ymd

  assert({ actual: updated.created?.ymd, expected: '2025-10-10' })
  assert({ actual: updated.updated?.ymd, expected: today })
})

test('Document.ensureCreatedUpdated - always updates updated field', () => {
  const markdown = `---
title: Test
created: 2025-10-10
updated: 2025-10-11
---

# Test`

  const doc = Document.fromMarkdown(markdown)
  const updated = doc.ensureCreatedUpdated()
  const today = PlainDate.today().ymd

  assert({ actual: updated.created?.ymd, expected: '2025-10-10' })
  assert({ actual: updated.updated?.ymd, expected: today })
})

test('Document.ensureCreatedUpdated - stamps a provided date instead of today', () => {
  const markdown = `---
title: Test
---

# Test`

  const doc = Document.fromMarkdown(markdown)
  const updated = doc.ensureCreatedUpdated('2026-03-05')

  assert({ actual: updated.created?.ymd, expected: '2026-03-05' })
  assert({ actual: updated.updated?.ymd, expected: '2026-03-05' })
})

test('Document.ensureCreatedUpdated - provided date never rewrites existing created', () => {
  const markdown = `---
title: Test
created: 2025-10-10
---

# Test`

  const doc = Document.fromMarkdown(markdown)
  const updated = doc.ensureCreatedUpdated('2026-03-05')

  assert({ actual: updated.created?.ymd, expected: '2025-10-10' })
  assert({ actual: updated.updated?.ymd, expected: '2026-03-05' })
})

test('Document.ensureUpdated - sets updated to today when not present', () => {
  const doc = new Document({}, '# Test')
  const today = PlainDate.today().ymd

  const updated = doc.ensureUpdated()

  assert({ actual: updated.yaml['updated'], expected: today })
})

test('Document.ensureUpdated - updates existing updated field to today', () => {
  const oldDate = '2020-01-01'
  const doc = new Document({ updated: oldDate }, '# Test')
  const today = PlainDate.today().ymd

  const updated = doc.ensureUpdated()

  assert({ actual: updated.yaml['updated'], expected: today })
  assert({
    given: 'a document with old updated date',
    should: 'change to a different date',
    actual: updated.yaml['updated'] !== oldDate,
    expected: true,
  })
})

test('Document.ensureUpdated - does not modify created field', () => {
  const createdDate = '2020-01-01'
  const doc = new Document({ created: createdDate }, '# Test')

  const updated = doc.ensureUpdated()

  assert({ actual: updated.yaml['created'], expected: createdDate })
})

test('Document.ensureUpdated - does not add created field if missing', () => {
  const doc = new Document({}, '# Test')

  const updated = doc.ensureUpdated()

  assert({ actual: updated.yaml['created'], expected: undefined })
})

test('Document.ensureUpdated - preserves other YAML fields', () => {
  const doc = new Document({ title: 'Test', tags: 'foo, bar' }, '# Test')

  const updated = doc.ensureUpdated()

  assert({ actual: updated.yaml['title'], expected: 'Test' })
  assert({ actual: updated.yaml['tags'], expected: 'foo, bar' })
})

test('Document.ensureUpdated - returns new instance (immutable)', () => {
  const doc = new Document({ updated: '2020-01-01' }, '# Test')

  const updated = doc.ensureUpdated()

  assert({
    given: 'ensureUpdated result',
    should: 'return a different object reference',
    actual: updated !== doc,
    expected: true,
  })
  assert({
    given: 'the original document',
    should: 'preserve original updated date',
    actual: doc.yaml['updated'],
    expected: '2020-01-01',
  })
})

test('Document: fromMarkdown() / toMarkdown()', function () {
  let given = 'A standard day markdown file '
  const should = 'Should parse and emit the same contents'

  Object.entries(FIXTURES).forEach(([fileName, contents]) => {
    const expected = contents
    const actual = Document.fromMarkdown(expected).toMarkdown()

    console.log(actual)

    given += fileName
    assert({ given, should, expected, actual })
  })
})

test('Document.stripHtmlComments() - removes block and inline comments', () => {
  const markdown = FIXTURES['html-comments.md']
  const stripped = Document.fromMarkdown(markdown).stripHtmlComments()
  const result = stripped.toMarkdown()

  assert({
    given: 'a document with YAML frontmatter and HTML comments',
    should: 'preserve YAML frontmatter',
    actual: stripped.yaml['title'],
    expected: 'Chat Context',
  })

  assert({
    given: 'a document with HTML comments',
    should: 'remove block comment contents',
    actual: result.includes('model: test'),
    expected: false,
  })

  assert({
    given: 'a document with inline HTML comments',
    should: 'remove inline comment contents',
    actual: result.includes('hidden inline metadata'),
    expected: false,
  })

  assert({
    given: 'a document with visible markdown around comments',
    should: 'keep visible markdown content',
    actual: result.includes('Visible text') && result.includes('still visible.'),
    expected: true,
  })
})

test('Document.stripHtmlComments() - preserves comment syntax inside fenced code', () => {
  const markdown = FIXTURES['html-comments-in-code.md']
  const result = Document.fromMarkdown(markdown).stripHtmlComments().toMarkdown()

  assert({
    given: 'a document with comment syntax inside a fenced code block',
    should: 'preserve the fenced code comment',
    actual: result.includes('<!-- keep this sample comment -->'),
    expected: true,
  })

  assert({
    given: 'a document with visible markdown around fenced code',
    should: 'keep visible markdown content',
    actual: result.includes('Before.') && result.includes('After.'),
    expected: true,
  })
})

test('Document.stripHtmlComments() - line-leading inline code is not a fence opener', () => {
  const markdown = ['```json``` is inline code, not a fence opener.', '', '<!-- machine: hidden -->', 'After.'].join(
    '\n',
  )
  const result = Document.fromMarkdown(markdown).stripHtmlComments().toMarkdown()

  assert({
    given: 'a comment after a line-leading ```code``` span (backtick info strings may not contain backticks)',
    should: 'strip the comment instead of treating the rest of the document as fence content',
    actual: [result.includes('machine: hidden'), result.includes('After.')].join(','),
    expected: 'false,true',
  })
})

test('Document.stripHtmlComments() - tilde fence info strings may contain backticks', () => {
  const markdown = ['~~~console `session`', '<!-- keep this fenced sample -->', '~~~'].join('\n')
  const result = Document.fromMarkdown(markdown).stripHtmlComments().toMarkdown()

  assert({
    given: 'a comment inside a tilde fence whose info string contains backticks (legal per CommonMark)',
    should: 'preserve the fenced comment',
    actual: result.includes('keep this fenced sample'),
    expected: true,
  })
})

test('Document.stripHtmlComments() - an unclosed fence runs to the end of the document', () => {
  const markdown = ['```ts', 'const x = 1', '<!-- shielded by the open fence -->'].join('\n')
  const result = Document.fromMarkdown(markdown).stripHtmlComments().toMarkdown()

  assert({
    given: 'a comment after an unclosed fence (CommonMark: the fence extends to end of document)',
    should: 'preserve it as fence content — writers must seal bodies before appending machine comments',
    actual: result.includes('shielded by the open fence'),
    expected: true,
  })
})

test('Document.stripHtmlComments() - removes unused reference links from comments', () => {
  const markdown = FIXTURES['html-comments-with-links.md']
  const result = Document.fromMarkdown(markdown).stripHtmlComments().toMarkdown()

  assert({
    given: 'a document with a reference link used outside comments',
    should: 'keep reference links used by visible markdown',
    actual: result.includes('[keep]: https://example.com'),
    expected: true,
  })

  assert({
    given: 'a document with a reference link used only inside comments',
    should: 'remove reference links made unused by stripping comments',
    actual: result.includes('[drop]: https://removed.example.com'),
    expected: false,
  })
})

test('Document: tags', function () {
  const given = 'A standard day markdown file'
  const should = 'Parse and have a tags property'

  const expected = 'Test; Marketing'
  const actual = String(Document.fromMarkdown(FIXTURES['2022-12-30_day.md']).tags)

  assert({ given, should, expected, actual })
})

test('unclosedFence() - balanced fences leave nothing open', () => {
  const markdown = ['Before.', '```ts', 'const x = 1', '```', 'After.'].join('\n')

  assert({
    given: 'a document whose fences all close',
    should: 'return null',
    actual: unclosedFence(markdown),
    expected: null,
  })
})

test('unclosedFence() - an unclosed backtick fence stays open to the end', () => {
  const markdown = ['```ts', 'const x = 1', '// reply truncated mid-block'].join('\n')

  assert({
    given: 'a fence opened and never closed',
    should: 'return the open fence',
    actual: unclosedFence(markdown),
    expected: { marker: '`', length: 3 },
  })
})

test('unclosedFence() - line-leading inline code opens nothing', () => {
  const markdown = ['```json``` is inline code.', 'More prose.'].join('\n')

  assert({
    given: 'a line-leading ```code``` span (backtick info strings may not contain backticks)',
    should: 'return null',
    actual: unclosedFence(markdown),
    expected: null,
  })
})

test('unclosedFence() - unclosed tilde fences report their marker and length', () => {
  const markdown = ['~~~~sh', 'echo hi'].join('\n')

  assert({
    given: 'a four-tilde fence opened and never closed',
    should: 'return the open fence with its length',
    actual: unclosedFence(markdown),
    expected: { marker: '~', length: 4 },
  })
})

test('unclosedFence() - fence-looking lines inside comments open nothing', () => {
  const markdown = ['<!--', '```ts', '-->', 'After.'].join('\n')

  assert({
    given: 'a ``` line that sits inside an HTML comment',
    should: 'return null — the stripper never treats comment content as fences',
    actual: unclosedFence(markdown),
    expected: null,
  })
})

test('unclosedFence() - a closer shorter than the opener does not close', () => {
  const markdown = ['````ts', 'code', '```'].join('\n')

  assert({
    given: 'a four-backtick fence followed by a three-backtick line',
    should: 'stay open — closers must be at least as long as the opener',
    actual: unclosedFence(markdown),
    expected: { marker: '`', length: 4 },
  })
})

test('unclosedFence() - a longer closer closes', () => {
  const markdown = ['```ts', 'code', '`````'].join('\n')

  assert({
    given: 'a three-backtick fence followed by a five-backtick line',
    should: 'return null',
    actual: unclosedFence(markdown),
    expected: null,
  })
})

test('Document: updateTags', function () {
  const given = 'A standard day markdown file and tags to update'
  const should = 'Update tags'

  const markdownContents = FIXTURES['2022-12-30_day.md']
  const baseDoc = Document.fromMarkdown(markdownContents)

  const expected = 'Test; Marcom'
  const actual = baseDoc.updateTags(baseDoc.tags.replace('Marketing', 'Marcom')).tags.toString()

  assert({ given, should, expected, actual })
})

test('Document: updateYaml', function () {
  const given = 'A standard day markdown file with yaml to update'
  const should = 'Update yaml'

  const markdownContents = FIXTURES['2022-12-30_day.md']
  const baseDoc = Document.fromMarkdown(markdownContents)

  const newDoc = baseDoc.updateYaml({
    tz: 'America/New_York',
  })

  const expected = FIXTURES['2022-12-30_day_yaml-update.md']
  const actual = newDoc.toMarkdown()

  assert({ given, should, expected, actual })
})

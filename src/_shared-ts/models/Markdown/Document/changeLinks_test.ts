import { parse } from 'yaml'
import { assert, test } from '#test'
import { changeLinks } from './changeLinks.ts'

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

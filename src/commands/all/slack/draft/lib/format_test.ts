import { assert, test } from '#test'
import { slackDraftText } from './format.ts'

test('Ghostwriter converts Markdown to Slack composer text only for a native draft', () => {
  const sample = [
    '# Atlas',
    '',
    '**Status** is *green*. ~~Yesterday~~ [Plan](https://example.com/plan)',
    '',
    '- A `**literal**`',
    '- B',
    '',
    '```',
    '**code**',
    '```',
  ]
  assert({
    given: 'a heading, emphasis, link, list, and literal code',
    should: 'preserve words, line breaks, list markers, and code in the private Slack draft',
    actual: slackDraftText(sample.join('\n')).split('\n'),
    expected: [
      '*Atlas*',
      '*=====*',
      '',
      '*Status* is _green_. ~Yesterday~ <https://example.com/plan|Plan>',
      ...sample.slice(3),
    ],
  })
})

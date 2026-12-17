import { assert, test } from '#test'
import { plainText } from '../../editor/wysiwyg/lexer.ts'
import { readScript } from './script.ts'

test('the reading column and outline share the editor’s Markdown structure', () => {
  const script = readScript(`---
summary: Hidden
---

# Atlas

A preface.

## **First** :wave:
### Details

- One
- Two

#### Follow-up

> [Read this](https://example.com/)

##### Examples

~~~
## Literal
:tada:
~~~

###### End
`)
  assert({
    given: 'a title, adjacent headings, nested blocks, a code example and a trailing heading',
    should: 'map headings to the following text in document order and keep code literal',
    actual: { sections: script.sections, spoken: script.blocks.map(({ content }) => plainText(content)) },
    expected: {
      sections: [
        { label: 'First 👋', level: 2, block: 1 },
        { label: 'Details', level: 3, block: 1 },
        { label: 'Follow-up', level: 4, block: 3 },
        { label: 'Examples', level: 5, block: 4 },
        { label: 'End', level: 6, block: 5 },
      ],
      spoken: ['A preface.', 'One', 'Two', 'Read this', '## Literal\n:tada:'],
    },
  })
})

test('emoji and inline marks in a script', () => {
  const { blocks } = readScript('**:wave: Hi** *team* 🎉 :TADA: :thumbsup: :unknown_label: `:wave:`')
  assert({
    given: 'a shortcode inside a mark, plain and Unicode emoji, an unknown name and inline code',
    should: 'render named emoji in prose only, preserving the marks and unknown text',
    actual: [
      plainText(blocks[0]!.content),
      blocks[0]!.content.filter((node) => node.type === 'emphasis').map((node) => node.kind),
    ],
    expected: ['👋 Hi team 🎉 🎉 👍 :unknown_label: :wave:', ['strong', 'em']],
  })
})

test('script pauses and indentation survive Markdown parsing', () => {
  const { blocks, sections } = readScript(
    [
      '# Atlas',
      '',
      '## Opening',
      '',
      '  First   line',
      'Next',
      '',
      '  ',
      '',
      '- One',
      '- Two',
      '',
      '- Three',
      '',
      '## Details',
      '',
      '> Here',
      '>',
      '> Now',
      '',
      '    Four spaces',
      '\tOne tab',
    ].join('\r\n'),
  )
  assert({
    given: 'multiple blank lines, tight and loose list items, a hidden heading, a quote and indented text',
    should: 'keep the original gaps and indents while numbering only the spoken blocks',
    actual: [blocks.map(({ content, blankLines }) => [blankLines, plainText(content)]), sections.map((s) => s.block)],
    expected: [
      [
        [0, '  First   line\nNext'],
        [3, 'One'],
        [0, 'Two'],
        [1, 'Three'],
        [2, 'Here'],
        [1, 'Now'],
        [1, '    Four spaces\n\tOne tab'],
      ],
      [0, 4],
    ],
  })
})

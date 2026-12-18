import { assert, test } from '#test'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { chatLinkHref } from './chatLinks.ts'
import { renderChatMarkdown, renderStreamingChatMarkdown, settleStreamingMarkdown } from './chatMarkdown.ts'

test('chat notebook links open the file page instead of a path under the thread', () => {
  for (const [source, href] of [
    ['[the journal](time/2030/W14/04-01/journal/Reflection.md)', '/explorer/time/2030/W14/04-01/journal/Reflection.md'],
    ['[the roster](./projects/Atlas/Roster.md#guests)', '/explorer/projects/Atlas/Roster.md#guests'],
    ['[the plan](<projects/Atlas/Launch plan.md>)', '/explorer/projects/Atlas/Launch%20plan.md'],
    [
      '[the plan](projects/Atlas/Launch%20plan.md?view=read#next)',
      '/explorer/projects/Atlas/Launch%20plan.md?view=read#next',
    ],
    ['[the plan][plan]\n\n[plan]: projects/Atlas/Plan.md "Review"', '/explorer/projects/Atlas/Plan.md'],
    [
      '[the video](/time/2030/W14/04-01/actions/videos/Video_Demo.md)',
      '/explorer/time/2030/W14/04-01/actions/videos/Video_Demo.md',
    ],
    ['[the brief](/projects/Atlas/Brief.md?view=read#next)', '/explorer/projects/Atlas/Brief.md?view=read#next'],
    ['[the note](</notes/Atlas Launch.md>)', '/explorer/notes/Atlas%20Launch.md'],
    ['[the memory](/ai/memory/use-metric-units.md)', '/explorer/ai/memory/use-metric-units.md'],
    ['[the profile](/people/2030/ja/Jane-Doe.md)', '/explorer/people/2030/ja/Jane-Doe.md'],
    [
      '[the video](/Users/jane/Sky/time/2030/W14/04-01/actions/videos/Video_Demo.md)',
      '/explorer/time/2030/W14/04-01/actions/videos/Video_Demo.md',
    ],
    ['[the day](/Users/jane/projects/Sky/time/2030/W14/04-01/day.md)', '/explorer/time/2030/W14/04-01/day.md'],
    [
      '[the brief](/Users/jane/Library/CloudStorage/Sky/projects/Atlas/Brief.md#summary)',
      '/explorer/projects/Atlas/Brief.md#summary',
    ],
    ['[the brief](/Users/me/Sky/projects/Atlas/Brief.md)', '/explorer/projects/Atlas/Brief.md'],
  ]) {
    const finished = renderChatMarkdown(source!)
    assert({
      given: 'a notebook-relative Markdown link in a chat reply',
      should: 'render an absolute Explorer URL, including when the reply is still arriving',
      actual: {
        finished: finished.match(/href="([^"]*)"/)?.[1],
        streaming: renderStreamingChatMarkdown(source!)
          .join('\n')
          .match(/href="([^"]*)"/)?.[1],
      },
      expected: { finished: href, streaming: href },
    })
  }
})

test("chat links to a day's file by its full path open the file the day serves", () => {
  for (const [source, href] of [
    [
      '[the contract](</Users/jane/Media/attachments/2030/04/01/2030-04-01_Atlas Contract.pdf>)',
      '/day/2030-04-01/files/2030-04-01_Atlas%20Contract.pdf',
    ],
    [
      '[page 3](/Users/jane/Media/attachments/2030/04/01/Atlas%20Brief.pdf#page=3)',
      '/day/2030-04-01/files/Atlas%20Brief.pdf#page=3',
    ],
    [
      '[the rows](</Users/jane/Media/attachments/2030/04/01/2030-04-01_slack_Atlas/rows.csv>)',
      '/day/2030-04-01/files/2030-04-01_slack_Atlas/rows.csv',
    ],
    ['[the notes](/Users/jane/Media/attachments/2030/04/01/Notes.md)', '/day/2030-04-01/files/Notes.md'],
  ]) {
    assert({
      given: "a chat link to a file in a day's attachments folder, by its full path on the Mac",
      should: "link the day's served copy, which the browser can open",
      actual: renderChatMarkdown(source!).match(/href="([^"]*)"/)?.[1],
      expected: href,
    })
  }
})

test('chat notebook links leave web addresses, app routes, and in-page jumps intact', () => {
  for (const href of [
    'https://example.com/Guide.md',
    'https://example.com/attachments/2030/04/01/Brief.pdf',
    '//example.com/Guide.md',
    '/explorer/projects/Atlas/Brief.md',
    '/docs/projects/Atlas/Brief.md',
    '/day/2030-04-01/files/Notes.md',
    '/2030-04-01/files/Notes.md',
    '/thread/atlas',
    '/projects/atlas',
    '/people/jane-doe',
    '/projects/_api/example.md',
    '/chat/attachments/example/Plan.md',
    '/Users/jane/Desktop/Notes.md',
    '/tmp/Plan.md',
    '#checklist',
    '?view=read',
    'mailto:jane@example.com',
    'file:///tmp/Plan.md',
    'tel:+15555550100',
  ]) {
    const source = `[Read](${href})`
    assert({
      given: `a chat link to ${href}`,
      should: 'keep its original destination',
      actual: renderChatMarkdown(source),
      expected: renderStatic(source),
    })
  }
})

test('chat markdown renders a legacy Slack draft as readable prose', () => {
  const source = [
    'Here is the draft:',
    '',
    '```',
    '*Atlas update*',
    '*============*',
    '',
    'The plan is ready for review. Please read <https://example.com/plan|the plan>.',
    '',
    '1. Review the proposal.',
    '2. Confirm the owner.',
    '',
    '*Next steps*: _review_ before ~sending~.',
    '```',
    '',
    'A note after the draft.',
  ].join('\n')
  assert({
    given: 'an existing reply containing a fenced Slack draft and surrounding commentary',
    should: 'quote the formatted draft while leaving commentary outside, without a code block or underline',
    actual: renderChatMarkdown(source),
    expected: [
      '<p>Here is the draft:</p>',
      '<blockquote><p><strong>Atlas update</strong></p>',
      '<p>The plan is ready for review. Please read <a href="https://example.com/plan">the plan</a>.</p>',
      '<ol start="1"><li>Review the proposal.  </li>\n<li>Confirm the owner.</li></ol>',
      '<p><strong>Next steps</strong>: <em>review</em> before <del>sending</del>.</p></blockquote>',
      '<p>A note after the draft.</p>',
    ].join('\n'),
  })
})

test('chat markdown recognizes explicit Slack fences and legacy plain-text labels', () => {
  for (const language of ['', 'text', 'plaintext', 'markdown', 'md', 'slack', 'mrkdwn']) {
    assert({
      given: `a ${language || 'bare'} draft fence using CRLF and tilde markers`,
      should: 'show the formatted subject and body',
      actual: renderChatMarkdown(`~~~${language}\r\n*Atlas update*\r\n*============*\r\n\r\nReady.\r\n~~~`),
      expected: '<blockquote><p><strong>Atlas update</strong></p>\n<p>Ready.</p></blockquote>',
    })
  }
  assert({
    given: 'a Slack-labelled draft inside a quote without the legacy subject convention',
    should: 'render its formatting within the existing quote without nesting another review quote',
    actual: renderChatMarkdown('> ```slack\n> *Ready*\n> • Review\n> ```'),
    expected: '<blockquote><p><strong>Ready</strong>  </p>\n<ul><li>Review</li></ul></blockquote>',
  })
})

test('chat markdown highlights explicit GraphQL fences as they arrive and on replay', () => {
  const query = '{ documents(where: {bodyContains: "<img> & Atlas"}) { path } }'
  for (const lang of ['graphql', 'GQL']) {
    const source = '~~~' + lang + '\n' + query
    const html = renderChatMarkdown(source + '\n~~~')
    assert({
      given: 'a ' + lang + ' fence with HTML-like search text',
      should: 'color the same code before and after the closing fence and keep the search inert',
      actual: [
        renderStreamingChatMarkdown(source)
          .join('')
          .replace(/<span class="sky-caret"[^>]*><\/span>/, ''),
        html.includes('class="sky-gql-name">documents</span>'),
        html.includes('class="sky-gql-string">"&lt;img&gt; &amp; Atlas"</span>'),
        html.includes('<img>'),
      ],
      expected: [html, true, true, false],
    })
  }
})

test('chat markdown keeps code, structured data, and ordinary Markdown unchanged', () => {
  for (const source of [
    '### Draft\n\n**Ready** for review.\n\n- First step\n- Second step',
    'Here is the draft:\n\n> **Atlas update**\n>\n> Ready for review.\n>\n> - First step\n> - Second step\n\nA note after the draft.',
    '```typescript\nconst subject = "*Atlas update*"\nconsole.log(subject)\n```',
    '```json\n{"title":"*Atlas update*","ready":true}\n```',
    '```\nconst total = 3 * 4\n```',
    '```text\nNAME       STATUS\nAtlas      Ready\n```',
    '```markdown\n# Heading\n\n**bold** and _italic_\n```',
    '    *Atlas update*\n    *============*\n\n    indented code',
  ]) {
    assert({
      given: 'a reply without a Slack draft fence',
      should: 'retain the standard Markdown rendering',
      actual: renderChatMarkdown(source),
      expected: renderStatic(source),
    })
  }
})

test('chat markdown escapes HTML and retains code quoted inside a Slack draft', () => {
  assert({
    given: 'a Slack draft containing raw HTML, inline code, and a nested fenced code sample',
    should: 'keep HTML inert and code literal',
    actual: renderChatMarkdown(
      '````slack\n*Review*\n\n<script>alert(1)</script>\n\nKeep `*literal*` as code.\n\n```js\nconst value = "*literal*"\n```\n````',
    ),
    expected: [
      '<blockquote><p><strong>Review</strong></p>',
      '<pre>&lt;script&gt;alert(1)&lt;/script&gt;</pre>',
      '<p>Keep <code>*literal*</code> as code.</p>',
      '<pre><code class="language-js">const value = "*literal*"</code></pre></blockquote>',
    ].join('\n'),
  })
})

test('a reply still being written reads as formatted text, never as raw marks', () => {
  const caret = '<span class="sky-caret" aria-hidden="true"></span>'
  for (const [given, source, expected] of [
    ['bold opened and not yet closed', 'Four tabs: **Visi', [`<p>Four tabs: <strong>Visi${caret}</strong></p>`]],
    ['half of the closing bold mark', 'Four tabs: **Vision*', [`<p>Four tabs: <strong>Vision${caret}</strong></p>`]],
    [
      'a bold mark with nothing after it',
      'Four tabs: **Vision** and **',
      [`<p>Four tabs: <strong>Vision</strong> and ${caret}</p>`],
    ],
    ['bold stopped at a space', 'Four tabs: **What has ', [`<p>Four tabs: <strong>What has${caret}</strong> </p>`]],
    ['italic opened and not yet closed', 'Read *Atlas no', [`<p>Read <em>Atlas no${caret}</em></p>`]],
    ['a code span opened and not yet closed', 'Run `sky day:st', [`<p>Run <code>sky day:st${caret}</code></p>`]],
    [
      'a link whose address is still arriving',
      'See [the plan](https://example.com/pl',
      [`<p>See the plan${caret}</p>`],
    ],
    ['a link whose text is still arriving', 'See [the pl', [`<p>See the pl${caret}</p>`]],
    [
      'a list item being written under finished blocks',
      'Intro:\n\n- one\n- **two',
      ['<p>Intro:</p>', `<ul><li>one</li>\n<li><strong>two${caret}</strong></li></ul>`],
    ],
    ['a list marker arriving straight under a paragraph', 'Intro:\n-', [`<p>Intro:${caret}</p>`]],
    ['arithmetic, which opens nothing', 'It is 2 * 3 and a * b', [`<p>It is 2 * 3 and a * b${caret}</p>`]],
  ] as const) {
    assert({
      given,
      should: 'render the finished form with the caret after the last word',
      actual: renderStreamingChatMarkdown(source),
      expected: [...expected],
    })
  }
})

test('a reply still being written leaves code and finished lines as written', () => {
  assert({
    given: 'marks inside an open code fence, including a shorter fence nested in a longer one',
    should: 'keep them literal',
    actual: [
      settleStreamingMarkdown('```ts\nconst a = **1'),
      settleStreamingMarkdown('````slack\n*Review*\n\n```js\nconst value = `x'),
    ],
    expected: ['```ts\nconst a = **1', '````slack\n*Review*\n\n```js\nconst value = `x'],
  })
  assert({
    given: 'an unclosed mark on an earlier line',
    should: 'settle only the line being written',
    actual: settleStreamingMarkdown('A stray ** here\nand **more'),
    expected: 'A stray ** here\nand **more**',
  })
})

test('a streamed reply arrives at the HTML the finished reply shows', () => {
  const reply = [
    'Four tabs: **Vision** (the vision), `sky day:start`, *Atlas* and [the plan](https://example.com/plan).',
    '## Next',
    '- one **two**\n- three',
    '```ts\nconst a = `x` * 2\n```',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    'Done.',
  ].join('\n\n')
  const raw: string[] = []
  for (let end = 1; end < reply.length; end++) {
    const html = renderStreamingChatMarkdown(reply.slice(0, end)).join('\n')
    const prose = html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<[^>]+>/g, '')
    if (/\*\*|`|\]\(/.test(prose)) raw.push(reply.slice(0, end))
  }
  assert({
    given: 'a reply cut at every character',
    should: 'never show a raw bold, code or link mark outside a code block',
    actual: raw,
    expected: [],
  })
  assert({
    given: 'the whole reply',
    should: 'match the finished rendering, apart from the caret',
    actual: renderStreamingChatMarkdown(reply)
      .join('\n')
      .replace(/<span class="sky-caret"[^>]*><\/span>/, ''),
    expected: renderChatMarkdown(reply),
  })
})

test('user messages and approval previews keep literal code and HTML inert while decoding safe entities', () => {
  const userMessage = [
    '> Please turn the plan into **clear next steps**.',
    '',
    '## Next steps',
    '',
    '- Read [the proposal](https://example.com/proposal).',
    '- Visit https://example.com/status.',
    '',
    '```slack',
    '*Literal source*',
    '```',
    '',
    '<span data-example="raw">Literal HTML</span>',
  ].join('\n')
  const userHtml = renderStatic(userMessage, chatLinkHref)
  assert({
    given: 'a user message rendered through renderStatic with a slack code block and raw HTML',
    should: 'keep the slack block as literal code and escape raw HTML instead of mounting elements',
    actual: {
      hasHeading: userHtml.includes('<h2>Next steps</h2>'),
      hasLiteralCode: userHtml.includes('<pre><code class="language-slack">*Literal source*</code></pre>'),
      mountsRawSpan: userHtml.includes('<span data-example="raw">'),
      keepsRawText: userHtml.includes('&lt;span data-example="raw"&gt;Literal HTML&lt;/span&gt;'),
    },
    expected: { hasHeading: true, hasLiteralCode: true, mountsRawSpan: false, keepsRawText: true },
  })

  const approval = [
    '  Account: (default)',
    '  To:      Jane Doe &lt;jane@example.com&gt;',
    '  Subject: Atlas &amp; Widget-V2',
    '',
    'Keep &lt;script&gt;alert(1)&lt;/script&gt; as text.',
  ].join('\n')
  const approvalHtml = renderStatic(approval, chatLinkHref)
  assert({
    given: 'a Gmail approval with encoded angle brackets, ampersands, and script tags',
    should: 'keep the readable address text while never producing an executable script element',
    actual: {
      hasScriptElement: /<script\b/i.test(approvalHtml),
      keepsAddress: approvalHtml.includes('Jane Doe &lt;jane@example.com&gt;'),
      keepsSubject: approvalHtml.includes('Atlas &amp; Widget-V2'),
      keepsScriptText: approvalHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),
    },
    expected: { hasScriptElement: false, keepsAddress: true, keepsSubject: true, keepsScriptText: true },
  })
})

import { assert, test } from '#test'
import { attemptOf, fileTitle, googleKind, headline, madeBy } from './makers.ts'

test('a finished PDF is a made thing; a draft and a failure are not', () => {
  const made = madeBy({
    tool: 'markdown_pdf',
    input: { file: '/tmp/atlas-board-one-pager.md', title: 'Atlas board one-pager' },
    output: { success: true, pdfPath: '/Users/jane/Desktop/atlas-board-one-pager.pdf', missingImages: [] },
  })
  assert({
    given: 'a final PDF with a title',
    should: 'give one PDF under that title, at the path the tool saved',
    actual: made,
    expected: [
      {
        kind: 'pdf',
        title: 'Atlas board one-pager',
        action: 'created',
        paths: ['/Users/jane/Desktop/atlas-board-one-pager.pdf'],
      },
    ],
  })

  assert({
    given: 'a final PDF with no title',
    should: 'read the file name as the title',
    actual: madeBy({
      tool: 'markdown_pdf',
      input: { file: '/tmp/week-49_review.md' },
      output: { success: true, pdfPath: '/Users/jane/Desktop/week-49_review-2.pdf' },
    })[0]?.title,
    expected: 'week 49 review 2',
  })

  assert({
    given: 'a draft the model renders to check its own pages, and a run that failed',
    should: 'make nothing of either',
    actual: [
      madeBy({
        tool: 'markdown_pdf',
        input: { file: '/tmp/a.md', draft: true },
        output: { success: true, pdfPath: '/tmp/sky-pdf-drafts/a.pdf', draft: true },
      }),
      madeBy({ tool: 'markdown_pdf', input: { file: '/tmp/a.md' }, output: { success: false, error: 'No such file' } }),
    ],
    expected: [[], []],
  })
})

test('an image run is one made thing: the files the tool saved', () => {
  const [image] = madeBy({
    tool: 'ai_image',
    input: { prompt: 'An invitation   for the beach house weekend', refs: '/tmp/house.png, /tmp/sea.jpg' },
    output: {
      success: true,
      images: [
        '/data/attachments/2026/12/05/sky-made/invite.png',
        '/data/attachments/2026/12/05/sky-made/invite-2.png',
      ],
      imageArtifacts: [
        {
          name: 'invite.png',
          url: '/chat/files/2026-12-05/invite.png',
          path: '/data/attachments/2026/12/05/invite.png',
        },
        {
          name: 'invite-2.png',
          url: '/chat/files/2026-12-05/invite-2.png',
          path: '/data/attachments/2026/12/05/invite-2.png',
        },
      ],
      svgs: [],
      artifact: '/notebook/time/2026/W49/12-05/actions/images/09-30_image_Invitation.md',
    },
  })
  assert({
    given: "a chat's image run with two images kept in the day's Sky Made folder, and two references",
    should:
      'title it by the prompt and list the images themselves, not the copies the chat shows, with the note and the references',
    actual: image,
    expected: {
      kind: 'image',
      title: 'An invitation for the beach house weekend',
      action: 'created',
      paths: ['/data/attachments/2026/12/05/sky-made/invite.png', '/data/attachments/2026/12/05/sky-made/invite-2.png'],
      note: '/notebook/time/2026/W49/12-05/actions/images/09-30_image_Invitation.md',
      from: [{ label: 'house.png' }, { label: 'sea.jpg' }],
      detail: '2 images',
    },
  })

  assert({
    given: 'an image run from the command line, with no chat copies',
    should: 'list the files the tool saved',
    actual: madeBy({
      tool: 'ai_image',
      input: { prompt: 'A lighthouse at dawn' },
      output: { success: true, images: ['/Users/jane/Desktop/lighthouse.png'], svgs: [] },
    })[0]?.paths,
    expected: ['/Users/jane/Desktop/lighthouse.png'],
  })

  assert({
    given: 'a result that names only the copies a chat shows',
    should: 'take those as the images',
    actual: madeBy({
      tool: 'ai_image',
      input: { prompt: 'A lighthouse at dawn' },
      output: {
        success: true,
        imageArtifacts: [{ name: 'lighthouse.png', path: '/data/attachments/2026/12/05/lighthouse.png' }],
      },
    })[0]?.paths,
    expected: ['/data/attachments/2026/12/05/lighthouse.png'],
  })
})

test('a Google mission makes one thing per file it created or changed', () => {
  const made = madeBy({
    tool: 'google_agent',
    input: { mission: 'Build a launch budget from the email' },
    output: {
      success: true,
      files: [
        {
          id: 'f1',
          title: 'Widget-V2 launch budget',
          url: 'https://docs.google.com/spreadsheets/d/f1/edit',
          kind: 'sheet',
          action: 'created',
        },
        {
          id: 'f2',
          title: 'Team-Survey results',
          url: 'https://docs.google.com/presentation/d/f2/edit',
          action: 'updated',
        },
        {
          id: 'f3',
          title: 'Launch notes',
          url: 'https://docs.google.com/document/d/f3/edit',
          kind: 'doc',
          action: 'read',
        },
      ],
      artifact: '/notebook/time/2026/W49/12-05/actions/google-docs/16-20_gsheet_Widget-V2-launch-budget.md',
    },
  })
  assert({
    given: 'a mission that created a sheet, changed a deck and read a doc',
    should: 'give the sheet and the deck, each made from the doc it read',
    actual: made.map((thing) => [thing.kind, thing.title, thing.action, thing.from?.map((source) => source.label)]),
    expected: [
      ['spreadsheet', 'Widget-V2 launch budget', 'created', ['Launch notes']],
      ['slides', 'Team-Survey results', 'updated', ['Launch notes']],
    ],
  })

  assert({
    given: 'a mission that only read',
    should: 'make nothing',
    actual: madeBy({
      tool: 'google_agent',
      input: {},
      output: { success: true, files: [{ id: 'f3', title: 'Launch notes', action: 'read' }] },
    }),
    expected: [],
  })
})

test('a Notion page and table are made things at their address', () => {
  assert({
    given: 'a new page and a new table',
    should: 'give a page each, the table saying so',
    actual: [
      madeBy({
        tool: 'notion_new',
        input: { title: 'Onboarding checklist' },
        output: {
          success: true,
          url: 'https://www.notion.so/p1',
          files: [{ title: 'Onboarding checklist', url: 'https://www.notion.so/p1' }],
        },
      }),
      madeBy({
        tool: 'notion_table_new',
        input: { title: 'Vendors' },
        output: {
          success: true,
          url: 'https://www.notion.so/t1',
          files: [{ title: 'Vendors', url: 'https://www.notion.so/t1' }],
        },
      }),
    ],
    expected: [
      [{ kind: 'page', title: 'Onboarding checklist', action: 'created', url: 'https://www.notion.so/p1' }],
      [{ kind: 'page', title: 'Vendors', action: 'created', url: 'https://www.notion.so/t1', detail: 'table' }],
    ],
  })

  assert({
    given: 'an existing Notion page edited with an image',
    should: 'record an update to the page at its existing address',
    actual: madeBy({
      tool: 'notion_edit',
      input: { image: 'chart.png' },
      output: { success: true, files: [{ title: 'Atlas', url: 'https://www.notion.so/p1' }] },
    }),
    expected: [{ kind: 'page', title: 'Atlas', action: 'updated', url: 'https://www.notion.so/p1' }],
  })

  assert({
    given: 'a tool Sky Made does not follow',
    should: 'make nothing',
    actual: madeBy({ tool: 'notebook_query', input: {}, output: { success: true, files: [] } }),
    expected: [],
  })
})

test('only a tool that always makes something shows while it runs', () => {
  assert({
    given: 'runs of each maker as they start',
    should: 'name the PDF, the image, the page and the podcast, and wait on a draft and on a Google mission',
    actual: [
      attemptOf({ tool: 'markdown_pdf', input: { file: '/tmp/atlas-kickoff-recap.md' } }),
      attemptOf({ tool: 'markdown_pdf', input: { file: '/tmp/a.md', draft: true } }),
      attemptOf({ tool: 'ai_image', input: { prompt: 'A lighthouse at dawn' } }),
      attemptOf({ tool: 'notion_new', input: { title: 'Onboarding checklist' } }),
      attemptOf({ tool: 'google_agent', input: { mission: 'Build a deck' } }),
      attemptOf({ tool: 'ai_podcast', input: { title: 'Week 49 in review', script: 'A: Hello.' } }),
    ],
    expected: [
      { kind: 'pdf', title: 'atlas kickoff recap' },
      null,
      { kind: 'image', title: 'A lighthouse at dawn' },
      { kind: 'page', title: 'Onboarding checklist' },
      null,
      { kind: 'podcast', title: 'Week 49 in review' },
    ],
  })
})

test('titles are cut at a word and kinds read from an address', () => {
  assert({
    given: 'a long prompt, a slugged file name and three Google addresses',
    should: 'cut at a word with an ellipsis, read dashes as spaces, and name each kind',
    actual: [
      headline('one two three four five six seven', 20),
      fileTitle('/tmp/Atlas_board-one-pager.pdf'),
      googleKind(undefined, 'https://docs.google.com/document/d/a/edit'),
      googleKind(undefined, 'https://docs.google.com/spreadsheets/d/a/edit'),
      googleKind('slides'),
      googleKind(undefined, 'https://drive.google.com/file/d/a/view'),
    ],
    expected: ['one two three four…', 'Atlas board one pager', 'document', 'spreadsheet', 'slides', 'file'],
  })
})

test('a recorded podcast is a made thing with its length and the parts it can jump to', () => {
  const output = {
    success: true,
    path: '/Users/jane/Desktop/2026-12-06_091400_Week-49-in-review.m4a',
    title: 'Week 49 in review',
    seconds: 542.3,
    length: '9 min 2 s',
    parts: [
      { title: 'The week in one line', start: 0 },
      { title: 'What slipped', start: 330.5 },
      { title: '', start: 400 },
      { title: 'No start' },
    ],
  }
  assert({
    given: 'a finished episode in parts, two of them not whole',
    should: 'give one podcast with its file, its length and only the parts that have a name and a start',
    actual: madeBy({ tool: 'ai_podcast', input: { title: 'Week 49 in review', script: 'A: Hello.' }, output }),
    expected: [
      {
        kind: 'podcast',
        title: 'Week 49 in review',
        action: 'created',
        paths: ['/Users/jane/Desktop/2026-12-06_091400_Week-49-in-review.m4a'],
        seconds: 542.3,
        parts: [
          { title: 'The week in one line', start: 0 },
          { title: 'What slipped', start: 330.5 },
        ],
      },
    ],
  })
  assert({
    given: 'an episode recorded as one piece, with its title only in what was asked',
    should: 'take that title and list no parts',
    actual: madeBy({
      tool: 'ai_podcast',
      input: { title: 'Atlas kickoff recap' },
      output: { success: true, path: '/Users/jane/Desktop/atlas.wav', seconds: 47, parts: [] },
    }),
    expected: [
      {
        kind: 'podcast',
        title: 'Atlas kickoff recap',
        action: 'created',
        paths: ['/Users/jane/Desktop/atlas.wav'],
        seconds: 47,
      },
    ],
  })
  assert({
    given: 'a recording that failed, and one that names no file',
    should: 'make nothing of either',
    actual: [
      madeBy({
        tool: 'ai_podcast',
        input: { title: 'Atlas' },
        output: { success: false, error: 'No Gemini API key.' },
      }),
      madeBy({ tool: 'ai_podcast', input: { title: 'Atlas' }, output: { success: true } }),
    ],
    expected: [[], []],
  })
})

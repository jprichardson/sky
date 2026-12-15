import { assert, test } from '#test'
import type { SearchResponse } from '../search/types.ts'
import { notebookSearchTool, SEARCH_NOTEBOOK_TOOL } from './notebookSearch.ts'

const RESPONSE: SearchResponse = {
  query: 'atlas',
  total: 14,
  offset: 0,
  today: '2026-03-12',
  dayItems: [],
  results: [
    {
      relativePath: 'time/2026/W11/03-11/actions/meetings/10-00_Zoom_Jane-Doe_Atlas-review.md',
      href: '/explorer/x',
      title: 'Atlas review',
      kind: 'meeting',
      date: '2026-03-11',
      snippet: 'We agreed to   ship the Atlas plan\non Friday.',
      properties: [{ label: 'Who', value: 'Jane Doe' }],
    },
    {
      relativePath: 'projects/open/Atlas/README.md',
      href: '/explorer/y',
      title: 'Atlas',
      kind: 'project',
      properties: [],
    },
  ],
}

test('search_notebook clamps queries, returns absolute paths, guards empty/unknown inputs, and surfaces 503 errors', async () => {
  const asked: string[] = []
  const okTool = notebookSearchTool({
    port: 9999,
    notebookDir: '/notebook',
    fetcher: async (url) => {
      asked.push(url)
      return Response.json(RESPONSE)
    },
  })
  const emptyOut = (await okTool.run({})) as string
  const badKindOut = (await okTool.run({ query: 'atlas', kind: 'meetings' })) as string
  const callsAfterInvalid = [...asked]

  const okOut = (await okTool.run({ query: ' atlas ', kind: 'meeting', newest: true, limit: 50 })) as string

  const downTool = notebookSearchTool({
    port: 9999,
    notebookDir: '/notebook',
    fetcher: async () =>
      Response.json({ message: 'The notebook search is still loading. Try again shortly.' }, { status: 503 }),
  })
  const downOut = (await downTool.run({ query: 'atlas' })) as string

  assert({
    given: 'empty input, unknown kind, bounded search with limit=50, and a 503 index response',
    should:
      'reject invalid inputs before fetching, clamp limit to 20, include absolute paths and collapsed snippet, and surface 503 reason',
    actual: {
      name: okTool.definition.name,
      callsAfterInvalid,
      emptyGuided: emptyOut.length > 0,
      badKindListsValid: badKindOut.includes('meetings') && badKindOut.includes('meeting'),
      asked,
      hasPaths:
        okOut.includes('/notebook/time/2026/W11/03-11/actions/meetings/10-00_Zoom_Jane-Doe_Atlas-review.md') &&
        okOut.includes('/notebook/projects/open/Atlas/README.md'),
      collapsedSnippet: okOut.includes('We agreed to ship the Atlas plan on Friday.'),
      surfaces503: downOut.includes('503') && downOut.includes('still loading'),
    },
    expected: {
      name: SEARCH_NOTEBOOK_TOOL,
      callsAfterInvalid: [],
      emptyGuided: true,
      badKindListsValid: true,
      asked: ['http://localhost:9999/search/_api?q=atlas&limit=20&kind=meeting&sort=newest'],
      hasPaths: true,
      collapsedSnippet: true,
      surfaces503: true,
    },
  })
})

test('search_notebook date queries include day record and deduplicate items already in results', async () => {
  const message = {
    relativePath: 'time/2026/W11/03-11/actions/messages/09-10_email_Jane-Doe.md',
    href: '/explorer/z',
    title: 'Atlas contract',
    kind: 'message' as const,
    date: '2026-03-11',
    properties: [],
  }
  const dated: SearchResponse = {
    ...RESPONSE,
    query: '2026-03-11',
    day: { ...RESPONSE.results[0]!, kind: 'day', relativePath: 'time/2026/W11/03-11/day.md', title: 'Wednesday' },
    dayItems: [RESPONSE.results[0]!, message],
  }
  const output = (await notebookSearchTool({
    port: 9999,
    notebookDir: '/notebook',
    fetcher: async () => Response.json(dated),
  }).run({ query: '2026-03-11', kind: 'meeting' })) as string

  assert({
    given: "a date search whose results already hold one of the day's records",
    should: 'include the day record and missing day item with absolute paths without duplicating the existing match',
    actual: [
      output.includes('/notebook/time/2026/W11/03-11/day.md'),
      output.includes('/notebook/time/2026/W11/03-11/actions/messages/09-10_email_Jane-Doe.md'),
      output.split('Atlas review').length - 1,
    ],
    expected: [true, true, 1],
  })
})

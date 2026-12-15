import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { FIXTURES_DIR } from '../../fixtures/mod.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { searchNotebook } from './searchNotebook.ts'

const storePromise = MarkdownStore.build({
  peopleDirs: [`${FIXTURES_DIR}/people`],
  orgDirs: [`${FIXTURES_DIR}/orgs`],
  projectsDir: `${FIXTURES_DIR}/projects`,
  timeDirs: [`${FIXTURES_DIR}/time`],
})

test('search api returns 503 before index is ready, serves ranked matches, and clamps limits', async () => {
  const unready = createTestHttpApp([FIXTURES_DIR])
  const beforeReady = await unready.request('http://localhost/docs/_api/search?q=test')

  const app = createTestHttpApp([FIXTURES_DIR], { markdownStore: await storePromise })
  const matchResp = await app.request('http://localhost/docs/_api/search?q=rivera')
  const matchPayload = (await matchResp.json()) as {
    results: Array<{ title: string; kind: string; relativePath: string }>
  }
  const empty = (await (await app.request('http://localhost/docs/_api/search?q=')).json()) as { results: unknown[] }
  const clamped = (await (await app.request('http://localhost/docs/_api/search?q=a&limit=999')).json()) as {
    results: unknown[]
  }

  assert({
    given: 'unready index, entity query, empty query, and oversized limit=999',
    should: 'return 503 until ready, rank Alex Rivera first, return [] for empty, and clamp to <= 50',
    actual: [
      beforeReady.status,
      matchResp.status,
      matchPayload.results[0] && {
        kind: matchPayload.results[0].kind,
        title: matchPayload.results[0].title,
        relativePath: matchPayload.results[0].relativePath,
      },
      empty.results,
      clamped.results.length <= 50,
    ],
    expected: [
      503,
      200,
      { kind: 'person', title: 'Alex Rivera', relativePath: 'fixtures/people/Alex-Rivera.md' },
      [],
      true,
    ],
  })
})

test('searchNotebook ranks entities above docs, titles from summary, includes body snippets, and sorts by interaction score', async () => {
  const store = await storePromise
  const acme = searchNotebook(store, FIXTURES_DIR, 'acme')
  const deployment = searchNotebook(store, FIXTURES_DIR, 'deployment')
  const bodyOnly = searchNotebook(store, FIXTURES_DIR, 'exhausted').find((r) =>
    r.relativePath.endsWith('slack_Sarah-Mitchell_Deployment-Issue.md'),
  )
  const orgScores = new Map<string, { score: number }>()
  const lisaFirst = searchNotebook(store, FIXTURES_DIR, 'chen', 20, undefined, {
    personScores: new Map([
      ['Lisa Chen', { score: 42 }],
      ['Chen Wei', { score: 3 }],
    ]),
    orgScores,
  })
  const chenWeiFirst = searchNotebook(store, FIXTURES_DIR, 'chen', 20, undefined, {
    personScores: new Map([
      ['Lisa Chen', { score: 3 }],
      ['Chen Wei', { score: 42 }],
    ]),
    orgScores,
  })
  const limited = searchNotebook(store, FIXTURES_DIR, 'a', 3)

  assert({
    given: 'queries for orgs, frontmatter summaries, body-only terms, scored entities, and explicit limits',
    should:
      'rank orgs above docs, use summary titles, include body snippets, respect interaction score, and obey limit',
    actual: [
      { kind: acme[0]?.kind, title: acme[0]?.title, hasDoc: acme.some((r) => r.kind === 'doc') },
      deployment.some((r) => r.title === 'Production Deployment Issue'),
      bodyOnly !== undefined && (bodyOnly.snippet ?? '').toLowerCase().includes('exhausted'),
      lisaFirst[0]?.title,
      chenWeiFirst[0]?.title,
      limited.length <= 3,
      searchNotebook(store, FIXTURES_DIR, '   '),
    ],
    expected: [{ kind: 'org', title: 'Acme Corp', hasDoc: true }, true, true, 'Lisa Chen', 'Chen Wei', true, []],
  })
})

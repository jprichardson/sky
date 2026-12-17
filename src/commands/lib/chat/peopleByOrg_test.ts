import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { executeQuery } from '#shared/models/DomainCollection/query/execute.ts'
import { DEFAULT_QUERY_LIMIT } from '#shared/models/DomainCollection/query/resolvers/shared.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { createYogaInstance } from '../../../service/graphql/schema.ts'
import { Store } from '../../../service/store.ts'
import { createPeopleByOrgTool } from './peopleByOrg.ts'

const call = { toolCallId: 'profiles', messages: [], context: {} }

async function directory() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-by-org-'))
  const store = await MarkdownStore.build({ peopleDirs: [root], orgDirs: [] })
  const add = (file: string, yaml: string, body = '') =>
    store.set(path.join(root, 'people', file), `---\n${yaml}\n---\n${body}`)
  const yoga = createYogaInstance(new Store(), store)
  const { people_by_org } = createPeopleByOrgTool({
    notebookDir: root,
    request: async (url, init) => yoga.handleRequest(new Request(url, init), {}),
  })
  const execute = people_by_org.execute!
  const lookup = async (input: Parameters<typeof execute>[0]) => {
    const result = await execute(input, call)
    if (!('success' in result)) throw new Error('Expected a single result')
    if (!result.success) throw new Error(result.error)
    return result
  }
  return { store, add, lookup, close: () => rmdir(root) }
}

test('People filters match current and past organizations across profile formats', async () => {
  const f = await directory()
  try {
    f.add('Jane.md', 'name: [Jane Doe, JD]\norg: Atlas\norgs: { past: Widget }')
    f.add('Jane-2.md', 'name: Jane Doe\norgs:\n  current: Widget\n  past:\n    - " ATLAS "\n    - Atlas')
    f.add('Sam.md', 'name: Sam Example\norg: Widget\norgs: { current: [Other, atlas], past: Atlas }')
    f.add('Alex.md', 'name: Alex Example\norgs: { current: Atlas Labs, past: [42, null, "  ", Atlas Labs] }', 'Atlas')
    f.add('Kim.md', 'name: Kim Example\norgs: { current: Atlas }')
    const result = await executeQuery<Record<string, { path: string }[]>>(
      `{
        current: people(where: { currentOrg: "ATLAS" }) { path }
        past: people(where: { pastOrg: "atlas" }) { path }
        ever: people(where: { anyOrg: " Atlas " }) { path }
        moved: people(where: { pastOrg: "Atlas", currentOrg: "Widget" }) { path }
        legacy: people(where: { org: "Atlas" }) { path }
        empty: people(where: { anyOrg: "  " }) { path }
      }`,
      f.store,
    )
    if (result.errors) throw new Error(JSON.stringify(result.errors))
    assert({
      given: 'legacy and structured names, two namesakes, a returning employee and an incidental mention',
      should: 'match whole names across all entries, count each profile once and keep the legacy filter intact',
      actual: Object.fromEntries(
        Object.entries(result.data!).map(([key, rows]) => [key, rows.map((row) => path.basename(row.path)).sort()]),
      ),
      expected: {
        current: ['Jane.md', 'Kim.md', 'Sam.md'],
        past: ['Jane-2.md', 'Sam.md'],
        ever: ['Jane-2.md', 'Jane.md', 'Kim.md', 'Sam.md'],
        moved: ['Jane-2.md', 'Sam.md'],
        legacy: ['Jane.md'],
        empty: [],
      },
    })
    const past = await f.lookup({ organization: 'Atlas', status: 'past' })
    const current = await f.lookup({ organization: 'Atlas', status: 'current', countOnly: true })
    const any = await f.lookup({ organization: 'Atlas', status: 'any', countOnly: true })
    assert({
      given: 'a live chat lookup for the same organization over the service',
      should: 'return the requested totals and source paths even without an organization file',
      actual: [current.total, any.total, past.total, past.people.map((p) => p.path).sort()],
      expected: [3, 4, 2, ['people/Jane-2.md', 'people/Sam.md']],
    })
    f.add('Jane-2.md', 'name: Jane Doe\norgs: { current: Atlas }')
    const changed = await f.lookup({ organization: 'Atlas', status: 'past', countOnly: true })
    const none = await f.lookup({ organization: 'Missing', status: 'past', countOnly: true })
    assert({
      given: 'a changed affiliation and an organization with no matching profiles',
      should: 'return fresh counts including zero',
      actual: [changed.total, none.total],
      expected: [1, 0],
    })
  } finally {
    await f.close()
  }
})

test('people_by_org counts all profiles before paging or loading document text', async () => {
  const f = await directory()
  try {
    const total = DEFAULT_QUERY_LIMIT + 3
    for (let i = 0; i < total; i++) {
      f.add(`Person-${i}.md`, `name: Person ${i}\norgs: { past: [Atlas, Atlas] }`)
    }
    const input = { organization: 'Atlas', status: 'past' } as const
    const count = await f.lookup({ ...input, countOnly: true })
    const first = await f.lookup(input)
    const paths = first.people.map((person) => person.path)
    let page = first
    while (page.nextOffset != null) {
      if (page.nextOffset !== paths.length || page.nextOffset >= total) throw new Error('Invalid continuation')
      page = await f.lookup({ ...input, offset: page.nextOffset })
      paths.push(...page.people.map((person) => person.path))
    }
    assert({
      given: 'more matches than a bare people query can return',
      should: 'return an exact count with no rows and give every path once across bounded pages',
      actual: [
        count.total,
        count.people.length,
        count.nextOffset,
        first.total,
        first.nextOffset,
        page.total,
        paths.length,
        new Set(paths).size,
      ],
      expected: [total, 0, undefined, total, 50, total, total, total],
    })
  } finally {
    await f.close()
  }
})

test('people_by_org distinguishes failed and disabled lookups from an empty result', async () => {
  let requests = 0
  const lookup = async (contextTokens: number) => {
    const { people_by_org } = createPeopleByOrgTool({
      notebookDir: '/notebook',
      contextTokens,
      request: async () => {
        requests++
        return Response.json({ data: { people: [] }, errors: [{ message: 'Directory unavailable' }] })
      },
    })
    const result = await people_by_org.execute!({ organization: 'Atlas', status: 'any' }, call)
    if (!('success' in result)) throw new Error('Expected a single result')
    return [result.success, result.error?.includes('Atlas'), 'total' in result]
  }
  assert({
    given: 'a closed notebook followed by a failed service query with partial data',
    should: 'skip the disabled request, name the organization and withhold both counts',
    actual: [await lookup(0), requests, await lookup(1000), requests],
    expected: [[false, true, false], 0, [false, true, false], 1],
  })
})

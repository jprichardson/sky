/**
 * Tests for GraphQL query execution against DomainCollection.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Document } from '#shared/models/Markdown/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { executeQuery, isGraphQL } from './execute.ts'

// =============================================================================
// Test Fixtures
// =============================================================================

function createMockCollection(items: Array<{ doc: Document; path: string }>) {
  return {
    getAll: () => ({
      toArray: () => items,
    }),
  }
}

function createMockStore(): MarkdownStore {
  // Create a minimal mock store with test data
  const peopleData = [
    {
      doc: Document.fromMarkdown(`---
name: Alice Smith
org: Acme Corp
title: Engineer
tags: [Engineering]
---
Alice is an engineer.`),
      path: '/test/people/alice.md',
    },
    {
      doc: Document.fromMarkdown(`---
name: Bob Jones
org: MoonPay
title: Designer
tags: [Design]
---
Bob is a designer.`),
      path: '/test/people/bob.md',
    },
  ]

  const orgsData = [
    {
      doc: Document.fromMarkdown(`---
name: Acme Corp
sector: Technology
tags: [Organization/Company]
---
A tech company.`),
      path: '/test/orgs/acme.md',
    },
  ]

  const chatsData = [
    {
      doc: Document.fromMarkdown(`---
created: 2026-02-03
summary: Planning the Widget Launch
provider: claude
model: claude-opus-4-6
turns: 1
tags: Work
---

# Planning the Widget Launch

## Conversation

### **Sam**

How should we plan the widget launch?

### **Sky**

Start with a small beta group.`),
      path: '/test/time/2026/W06/02-03/actions/ai-chats/09-15_Planning-the-Widget-Launch.md',
    },
    {
      doc: Document.fromMarkdown(`---
from: Alice Smith
to: Bob Jones
medium: Slack
summary: Widget launch sync
---
Alice to Bob about the widget launch.`),
      path: '/test/time/2026/W06/02-04/actions/messages/slack_Alice-to-Bob_Widget-launch-sync.md',
    },
    {
      doc: Document.fromMarkdown(`---
from: Carol White
to: "#next-data"
medium: Slack
summary: Funnel metrics request
---
Posted in the next-data channel.`),
      path: '/test/time/2026/W06/02-05/actions/messages/slack_Carol-to-next-data_Funnel-metrics-request.md',
    },
    {
      doc: Document.fromMarkdown(`---
from: Jane Doe
to: "#finance-updates"
medium: Loom
summary: Finance Weekly Update
tags: [Finance]
---
Weekly finance video.`),
      path: '/test/time/2026/W06/02-05/actions/videos/Loom_Jane_Finance-Weekly-Update.md',
    },
  ]

  const store = {
    // people doubles as the PeopleStore for involves name resolution; the
    // empty index (names/find) makes resolution fall back to literal names
    people: { ...createMockCollection(peopleData), names: [], find: () => undefined },
    orgs: createMockCollection(orgsData),
    projects: { ...createMockCollection([]), getDocuments: () => ({ toArray: () => [] }) },
    decisions: createMockCollection([]),
    goals: createMockCollection([]),
    streaks: createMockCollection([]),
    tracking: createMockCollection([]),
    ideas: createMockCollection([]),
    places: createMockCollection([]),
    time: createMockCollection(chatsData),
    library: createMockCollection([]),
    ai: createMockCollection([]),
    other: createMockCollection([]),
  } as unknown as MarkdownStore

  return store
}

// =============================================================================
// isGraphQL Tests
// =============================================================================

const isGraphQLFixtures = [
  { input: '{ people { name } }', expected: true, desc: 'simple query' },
  { input: 'query { people { name } }', expected: true, desc: 'explicit query keyword' },
  { input: 'query{people{name}}', expected: true, desc: 'no spaces' },
  { input: '  { people { name } }', expected: true, desc: 'leading whitespace' },
  { input: 'meeting:recent(7d)', expected: false, desc: 'CSS selector' },
  { input: 'person[org=MoonPay]', expected: false, desc: 'CSS selector with attribute' },
  { input: '*[tags~=Work]', expected: false, desc: 'CSS selector with wildcard' },
]

for (const { input, expected, desc } of isGraphQLFixtures) {
  test(`isGraphQL - ${desc}`, () => {
    assert({
      given: `input "${input}"`,
      should: `return ${expected}`,
      actual: isGraphQL(input),
      expected,
    })
  })
}

// =============================================================================
// executeQuery Tests
// =============================================================================

test('executeQuery - annotated links are searchable and project and reason match on the same link', async () => {
  const store = createMockStore()
  const links = [
    { ref: 'Jane Doe', reason: null },
    { ref: 'projects/Atlas', reason: 'Approved the launch budget' },
    { ref: 'projects/Widget', reason: 'Discussed packaging' },
  ]
  const doc = new Document({ rel: ['Jane Doe', ...links.slice(1)] }, 'Review')
  const path = '/test/time/2026/W06/02-04/actions/meetings/10-00_Review.md'
  const result = await executeQuery(
    `{
    meetings(where: { relContains: "atlas", relReasonContains: "BUDGET" }) { rel relationships { ref reason } }
    documents(where: { relReasonContains: "launch" }, orderBy: RELEVANCE) { path relationships { ref reason } }
    mismatch: meetings(where: { relContains: "atlas", relReasonContains: "packaging" }) { path }
    targets: documents(where: { relContains: "budget" }) { path }
    legacy: meetings(where: { relContains: "jane" }) { path }
  }`,
    { ...store, time: createMockCollection([{ doc, path }]) } as unknown as MarkdownStore,
  )
  assert({
    given: 'a meeting with a plain name and two links that explain different project contributions',
    should: 'keep legacy strings, nullable reasons and precise case-insensitive filters on typed and generic queries',
    actual: { errors: result.errors, data: structuredClone(result.data) },
    expected: {
      errors: undefined,
      data: {
        meetings: [{ rel: links.map(({ ref }) => ref), relationships: links }],
        documents: [{ path, relationships: links }],
        mismatch: [],
        targets: [],
        legacy: [{ path }],
      },
    },
  })
})

test('executeQuery - returns people with requested fields', async () => {
  const store = createMockStore()
  const query = '{ people { name org path } }'

  const result = await executeQuery<{ people: Array<{ name: string; org: string; path: string }> }>(query, store)

  assert({
    given: 'a query for people with name, org, path',
    should: 'return people array with those fields',
    actual: result.errors,
    expected: undefined,
  })

  assert({
    given: 'a query for people',
    should: 'return 2 people',
    actual: result.data?.people.length,
    expected: 2,
  })

  assert({
    given: 'a query for people',
    should: 'include Alice',
    actual: result.data?.people.some((p) => p.name === 'Alice Smith'),
    expected: true,
  })
})

test('executeQuery - filters people by org', async () => {
  const store = createMockStore()
  const query = '{ people(where: { org: "MoonPay" }) { name org } }'

  const result = await executeQuery<{ people: Array<{ name: string; org: string }> }>(query, store)

  assert({
    given: 'a query for people at MoonPay',
    should: 'return only Bob',
    actual: result.data?.people.length,
    expected: 1,
  })

  assert({
    given: 'a query for people at MoonPay',
    should: 'return Bob Jones',
    actual: result.data?.people[0]?.name,
    expected: 'Bob Jones',
  })
})

test('executeQuery - respects limit', async () => {
  const store = createMockStore()
  const query = '{ people(limit: 1) { name } }'

  const result = await executeQuery<{ people: Array<{ name: string }> }>(query, store)

  assert({
    given: 'a query with limit 1',
    should: 'return only 1 person',
    actual: result.data?.people.length,
    expected: 1,
  })
})

test('executeQuery - returns orgs with derived kind', async () => {
  const store = createMockStore()
  const query = '{ orgs { name kind } }'

  const result = await executeQuery<{ orgs: Array<{ name: string; kind: string }> }>(query, store)

  assert({
    given: 'a query for orgs',
    should: 'return Acme Corp',
    actual: result.data?.orgs[0]?.name,
    expected: 'Acme Corp',
  })

  assert({
    given: 'an org with Organization/Company tag',
    should: 'derive kind as company',
    actual: result.data?.orgs[0]?.kind,
    expected: 'company',
  })
})

test('executeQuery - returns every website of an org', async () => {
  const store = {
    ...createMockStore(),
    orgs: createMockCollection([
      {
        doc: Document.fromMarkdown(`---
name: Atlas
sites:
  - https://atlas.example
  - https://atlas-labs.example
---
A research lab.`),
        path: '/test/orgs/atlas.md',
      },
      {
        doc: Document.fromMarkdown(`---
name: Cedar
site: https://cedar.example
---
A foundation.`),
        path: '/test/orgs/cedar.md',
      },
      {
        doc: Document.fromMarkdown(`---
name: Birch
---
No website.`),
        path: '/test/orgs/birch.md',
      },
    ]),
  } as unknown as MarkdownStore

  const result = await executeQuery<{ orgs: Array<{ name: string; site: string | null; sites: string[] }> }>(
    '{ orgs { name site sites } }',
    store,
  )

  assert({
    given: 'orgs with several websites, one website, and none',
    should: 'list every website and give the first as site',
    // GraphQL rows have no prototype; the copies compare as plain objects
    actual: [result.errors, result.data?.orgs.map((org) => ({ ...org }))],
    expected: [
      undefined,
      [
        {
          name: 'Atlas',
          site: 'https://atlas.example',
          sites: ['https://atlas.example', 'https://atlas-labs.example'],
        },
        { name: 'Cedar', site: 'https://cedar.example', sites: ['https://cedar.example'] },
        { name: 'Birch', site: null, sites: [] },
      ],
    ],
  })
})

test('executeQuery - returns errors for invalid query', async () => {
  const store = createMockStore()
  const query = '{ invalidField }'

  const result = await executeQuery(query, store)

  assert({
    given: 'an invalid query',
    should: 'return errors',
    actual: result.errors !== undefined && result.errors.length > 0,
    expected: true,
  })
})

test('executeQuery - empty result for non-matching filter', async () => {
  const store = createMockStore()
  const query = '{ people(where: { org: "NonExistent" }) { name } }'

  const result = await executeQuery<{ people: Array<{ name: string }> }>(query, store)

  assert({
    given: 'a query with non-matching filter',
    should: 'return empty array',
    actual: result.data?.people.length,
    expected: 0,
  })
})

test('executeQuery - chats query works end-to-end against the schema', async () => {
  const store = createMockStore()
  const query = '{ chats(where: { bodyContains: "beta group" }) { date when summary provider turns markdown path } }'

  const result = await executeQuery<{
    chats: Array<{ date: string; when: string; summary: string; provider: string; turns: number; path: string }>
  }>(query, store)

  assert({
    given: 'a chats query with bodyContains',
    should: 'execute without schema errors',
    actual: result.errors,
    expected: undefined,
  })

  assert({
    given: 'a chats query with bodyContains',
    should: 'return the matching chat',
    actual: result.data?.chats.length,
    expected: 1,
  })

  assert({
    given: 'a chats query',
    should: 'map summary, when, and turns',
    actual: [result.data?.chats[0]?.summary, result.data?.chats[0]?.when, result.data?.chats[0]?.turns],
    expected: ['Planning the Widget Launch', '09:15', 1],
  })
})

test('executeQuery - chats are included in tag queries', async () => {
  const store = createMockStore()

  const chatResult = await executeQuery<{ chats: Array<{ summary: string; tags: string[] }> }>(
    '{ chats(where: { tagsContains: "Work" }) { summary tags } }',
    store,
  )

  assert({
    given: 'a chats query filtering by tag',
    should: 'execute without schema errors',
    actual: chatResult.errors,
    expected: undefined,
  })

  assert({
    given: 'a chats query filtering by tag',
    should: 'return the tagged chat with its tags',
    actual: [chatResult.data?.chats[0]?.summary, chatResult.data?.chats[0]?.tags],
    expected: ['Planning the Widget Launch', ['Work']],
  })

  const docResult = await executeQuery<{ documents: Array<{ type: string; path: string }> }>(
    '{ documents(where: { tagsContains: "Work" }) { type path } }',
    store,
  )

  assert({
    given: 'a cross-type documents query filtering by tag',
    should: 'include the chat, typed as chat',
    actual: docResult.data?.documents.filter((d) => d.path.includes('/ai-chats/')).map((d) => d.type),
    expected: ['chat'],
  })
})

test('executeQuery - involvesAny and involvesAll work end-to-end against the schema', async () => {
  const store = createMockStore()

  const anyResult = await executeQuery<{ messages: Array<{ path: string }> }>(
    '{ messages(where: { involvesAny: ["Alice Smith", "Carol Quinn"] }) { path } }',
    store,
  )

  assert({
    given: 'an involvesAny query where one listed person participates',
    should: 'execute without schema errors',
    actual: anyResult.errors,
    expected: undefined,
  })

  assert({
    given: 'an involvesAny query where one listed person participates',
    should: 'return the message (OR semantics)',
    actual: anyResult.data?.messages.length,
    expected: 1,
  })

  const allHit = await executeQuery<{ messages: Array<{ path: string }> }>(
    '{ messages(where: { involvesAll: ["Alice Smith", "Bob Jones"] }) { path } }',
    store,
  )

  assert({
    given: 'an involvesAll query where every listed person participates',
    should: 'return the mutual message (AND semantics)',
    actual: allHit.data?.messages.length,
    expected: 1,
  })

  const allMiss = await executeQuery<{ messages: Array<{ path: string }> }>(
    '{ messages(where: { involvesAll: ["Alice Smith", "Carol Quinn"] }) { path } }',
    store,
  )

  assert({
    given: 'an involvesAll query where one listed person is absent',
    should: 'return no messages',
    actual: allMiss.data?.messages.length,
    expected: 0,
  })
})

test('executeQuery - message recipients support exact inclusion and exclusion alongside substring searches', async () => {
  const messages = [
    ['Slack', '#atlas'],
    ['Slack', '#atlas-news'],
    ['Email', 'Jane Doe'],
    ['Email', 'Jane Doe, Sam Smith'],
  ].map(([medium, to], i) => ({
    doc: new Document({ medium, to }, 'See #atlas for the discussion.'),
    path: `/test/time/2031/W03/01-16/actions/messages/Example-${i}.md`,
  }))
  const store = { ...createMockStore(), time: createMockCollection(messages) } as unknown as MarkdownStore
  const result = await executeQuery(
    `{
      channel: messages(where: { medium: "Slack", to: "#atlas" }) { to }
      others: messages(where: { medium: "Slack", toNot: "#atlas" }) { to }
      partial: messages(where: { toContains: "#atlas" }) { to }
      excluded: messages(where: { toNotContains: "#atlas", medium: "Slack" }) { to }
      recipient: messages(where: { to: "Jane Doe" }) { to }
    }`,
    store,
  )
  assert({
    given: 'channels with overlapping names and email addressed to one or several people',
    should: 'compare the whole recipient for to and toNot and keep partial matching opt-in',
    actual: { errors: result.errors, data: structuredClone(result.data) },
    expected: {
      errors: undefined,
      data: {
        channel: [{ to: '#atlas' }],
        others: [{ to: '#atlas-news' }],
        partial: [{ to: '#atlas' }, { to: '#atlas-news' }],
        excluded: [],
        recipient: [{ to: 'Jane Doe' }],
      },
    },
  })
})

test('executeQuery - toContains filters channel messages and videos', async () => {
  const store = createMockStore()

  const msgHit = await executeQuery<{ messages: Array<{ to: string }> }>(
    '{ messages(where: { toContains: "#next-data" }) { to } }',
    store,
  )

  assert({
    given: 'a messages query filtering to a Slack channel',
    should: 'return only the channel message',
    actual: [msgHit.data?.messages.length, msgHit.data?.messages[0]?.to],
    expected: [1, '#next-data'],
  })

  const videoHit = await executeQuery<{ videos: Array<{ to: string }> }>(
    '{ videos(where: { toContains: "#finance-updates" }) { to } }',
    store,
  )

  assert({
    given: 'a videos query filtering to a Slack channel',
    should: 'return only the channel video',
    actual: [videoHit.data?.videos.length, videoHit.data?.videos[0]?.to],
    expected: [1, '#finance-updates'],
  })

  const videoMiss = await executeQuery<{ videos: Array<{ to: string }> }>(
    '{ videos(where: { toNotContains: "#finance-updates" }) { to } }',
    store,
  )

  assert({
    given: 'a videos query excluding the channel',
    should: 'return no videos',
    actual: videoMiss.data?.videos.length,
    expected: 0,
  })
})

test('executeQuery - resolver cache follows store mutations via version bumps', async () => {
  const store = await MarkdownStore.build({
    peopleDirs: ['/nb/people'],
    orgDirs: ['/nb/orgs'],
    timeDirs: ['/nb/time'],
  })
  store.set('/nb/people/jane.md', '---\nname: Jane Doe\n---\n\nJane.')

  const before = await executeQuery<{ people: Array<{ path: string }> }>('{ people { path } }', store)

  store.delete('/nb/people/jane.md')

  const after = await executeQuery<{ people: Array<{ path: string }> }>('{ people { path } }', store)

  assert({
    given: 'a person set on the store',
    should: 'appear in query results',
    actual: before.data?.people.map((p) => p.path),
    expected: ['/nb/people/jane.md'],
  })

  assert({
    given: 'the person deleted after a cached query',
    should: 'disappear from the next query without any manual cache reset',
    actual: after.data?.people,
    expected: [],
  })
})

test('executeQuery - a capped root field surfaces its truncation', async () => {
  const store = await MarkdownStore.build({
    peopleDirs: ['/nb/people'],
    orgDirs: ['/nb/orgs'],
    timeDirs: ['/nb/time'],
  })
  for (let i = 0; i < 4; i++) {
    store.set(`/nb/time/2025/03/10-16/03-1${i}/actions/notes/note-${i}.md`, `# Note ${i}\n`)
  }

  const capped = await executeQuery('{ documents(limit: 2) { path } }', store)
  const uncapped = await executeQuery('{ documents(limit: 10) { path } }', store)

  assert({
    given: '4 documents queried with limit: 2',
    should: 'return the truncation with exact counts',
    actual: capped.truncations,
    expected: [{ field: 'documents', matched: 4, returned: 2, limit: 2, defaulted: false }],
  })

  assert({
    given: 'a limit above the match count',
    should: 'carry no truncations key at all',
    actual: 'truncations' in uncapped,
    expected: false,
  })
})

test('executeQuery - orderBy: RELEVANCE keeps the titled match inside the limit', async () => {
  const today = PlainDate.today()
  const at = (daysAgo: number, name: string) => {
    const d = today.addDays(-daysAgo)
    return `/test/time/${d.toString().slice(0, 4)}/W40/${d.toString().slice(5)}/actions/messages/${name}`
  }
  const msg = (summary: string, body: string) =>
    Document.fromMarkdown(`---\nfrom: Alice Smith\nto: Bob Jones\nmedium: Slack\nsummary: ${summary}\n---\n${body}`)
  const items = [
    {
      doc: msg('Weekly sync', 'A passing word about widget among other things.'),
      path: at(1, 'slack_Alice-to-Bob_Weekly-sync.md'),
    },
    { doc: msg('Standup', 'widget came up once.'), path: at(2, 'slack_Alice-to-Bob_Standup.md') },
    {
      doc: msg('Widget launch plan', 'The widget plan, step by step.'),
      path: at(10, 'slack_Alice-to-Bob_Widget-launch-plan.md'),
    },
    // Unrelated traffic: the term's rarity is measured against the whole type.
    ...Array.from({ length: 20 }, (_, i) => ({
      doc: msg(`Thread ${i}`, 'Nothing about the launch here.'),
      path: at(3 + i, `slack_Alice-to-Bob_Thread-${i}.md`),
    })),
  ]
  const store = {
    people: { ...createMockCollection([]), names: [], find: () => undefined },
    orgs: createMockCollection([]),
    projects: { ...createMockCollection([]), getDocuments: () => ({ toArray: () => [] }) },
    decisions: createMockCollection([]),
    goals: createMockCollection([]),
    streaks: createMockCollection([]),
    tracking: createMockCollection([]),
    ideas: createMockCollection([]),
    places: createMockCollection([]),
    time: createMockCollection(items),
    library: createMockCollection([]),
    ai: createMockCollection([]),
    other: createMockCollection([]),
  } as unknown as MarkdownStore
  const newest = await executeQuery<{ messages: { path: string }[] }>(
    '{ messages(where: { bodyContains: "widget" }, limit: 2) { path } }',
    store,
  )
  const relevant = await executeQuery<{ messages: { path: string }[] }>(
    '{ messages(where: { bodyContains: "widget" }, orderBy: RELEVANCE, limit: 2) { path } }',
    store,
  )
  const names = (r: typeof newest) => r.data?.messages.map((m) => m.path.split('_').pop()) ?? r.errors
  assert({
    given: 'three matches among twenty-three messages, the only titled one ten days old, and a limit of two',
    should: 'drop the titled one under DATE and keep it first under RELEVANCE',
    actual: { newest: names(newest), relevant: names(relevant) },
    expected: { newest: ['Weekly-sync.md', 'Standup.md'], relevant: ['Widget-launch-plan.md', 'Weekly-sync.md'] },
  })
})

test('people(where: { locatedIn }) finds people in a place and the places inside it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-located-in-'))
  try {
    const write = async (file: string, yaml: string) => {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await writeFile(path.join(root, file), `---\n${yaml}\n---\n`)
    }
    await write(
      'places/locations/US/VT.md',
      'name: Vermont\nkind: region\nref: places/US/VT\nlocation:\n  country: US\n  region: VT',
    )
    await write(
      'places/locations/US/VT/Burlington.md',
      'name: Burlington\nalt: [BTV]\nkind: city\nref: places/US/VT/Burlington\nparent: places/US/VT',
    )
    await write(
      'places/locations/US/VT/Burlington/Old-North-End.md',
      'name: Old North End\nkind: neighborhood\nref: places/US/VT/Burlington/Old-North-End\nparent: places/US/VT/Burlington',
    )
    await write('people/ja/Jane-Doe.md', 'name: Jane Doe\ntitle: Banker\nlocation: places/US/VT/Burlington')
    await write(
      'people/sa/Sam-Rivera.md',
      'name: Sam Rivera\ntitle: Designer\nlocation: places/US/VT/Burlington/Old-North-End',
    )
    await write('people/al/Alex-Kim.md', 'name: Alex Kim\ntitle: Banker\nlocation: places/FR')
    await write('people/ri/Riley-Voss.md', 'name: Riley Voss\nlocation: Somewhere, VT')
    const store = await MarkdownStore.build({
      peopleDirs: [path.join(root, 'people')],
      orgDirs: [],
      placesDir: path.join(root, 'places'),
      timeDirs: [],
    })
    const names = async (where: string) => {
      const result = await executeQuery<{ people: Array<{ name: string }> }>(
        `{ people(where: ${where}) { name } }`,
        store,
      )
      if (result.errors?.length) throw new Error(result.errors[0]!.message)
      return result.data!.people.map((person) => person.name).sort()
    }
    assert({
      given:
        'a city by name and by another name, its state, a place link, a role in the city, and a place no one is in',
      should: 'find the people there and in its neighborhood, never text that only names it',
      actual: [
        await names('{ locatedIn: "Burlington" }'),
        await names('{ locatedIn: "BTV" }'),
        await names('{ locatedIn: "Vermont" }'),
        await names('{ locatedIn: "places/US/VT/Burlington/Old-North-End" }'),
        await names('{ locatedIn: "Burlington", titleContains: "banker" }'),
        await names('{ locatedIn: "Atlantis" }'),
      ],
      expected: [
        ['Jane Doe', 'Sam Rivera'],
        ['Jane Doe', 'Sam Rivera'],
        ['Jane Doe', 'Sam Rivera'],
        ['Sam Rivera'],
        ['Jane Doe'],
        [],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

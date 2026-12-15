import { parse } from 'graphql'
import { DEFAULT_QUERY_LIMIT } from '#shared/models/DomainCollection/query/resolvers/shared.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { assert, test } from '#test'
import type { Store } from '../store.ts'
import { createResolvers, createYogaInstance, typeDefs } from './schema.ts'

/**
 * Execution and resolver-coverage test for the service GraphQL layer.
 *
 * First guards resolver *presence* (every `Query` field in `typeDefs` has a
 * resolver), then guards resolver *behavior*: every DomainCollection root field
 * is executed through the real yoga instance with a discriminating filter that
 * only returns the expected row when args arrive in the right parameter
 * position. DC resolvers take (args) root-value style while createSchema passes
 * (parent, args) — the delegates in schema.ts adapt between them.
 */

test('every schema Query field has a service resolver', () => {
  // A Query field without a resolver returns null, which violates the
  // non-null list types ([Chat!]! etc.) and surfaces to clients as the
  // masked "Unexpected error." — exactly how the chats query broke ai:chat.
  const doc = parse(typeDefs)
  const fields: string[] = []
  for (const def of doc.definitions) {
    if ((def.kind === 'ObjectTypeDefinition' || def.kind === 'ObjectTypeExtension') && def.name.value === 'Query') {
      for (const field of def.fields ?? []) fields.push(field.name.value)
    }
  }
  const resolvers = createResolvers({} as Store, null)
  assert({
    given: 'the service GraphQL schema and its resolver map',
    should: 'define a resolver for every Query field',
    actual: fields.filter((name) => !(name in resolvers.Query)),
    expected: [],
  })
})

// =============================================================================
// Fixture store — two docs per type; each case's filter must select exactly one
// =============================================================================

function doc(markdown: string): Document {
  return Document.fromMarkdown(markdown)
}

function createMockCollection(items: Array<{ doc: Document; path: string }>) {
  return {
    getAll: () => ({
      toArray: () => items,
    }),
  }
}

const meetings = [
  {
    doc: doc(`---
who: Alice, Bob
when: "14:00"
medium: Zoom
date: "2026-02-01"
summary: Project kickoff
tags: [Work]
---
Meeting notes here.`),
    path: '/test/time/2026/W06/02-03/actions/meetings/kickoff.md',
  },
  {
    doc: doc(`---
who: Charlie
when: "10:00"
medium: Phone
date: "2026-02-02"
summary: Quick sync
tags: [Personal]
---
Phone call notes.`),
    path: '/test/time/2026/W06/02-03/actions/meetings/sync.md',
  },
]

const messages = [
  {
    doc: doc(`---
from: Kai
to: Sam
when: "09:00"
medium: Slack
summary: Status update
created: 2026-02-03
---
Recent message.`),
    path: '/test/time/2026/W06/02-03/actions/messages/status.md',
  },
  {
    doc: doc(`---
from: Tanisha
to: Sam
when: "18:18"
medium: Slack
summary: Candidate intro
created: 2026-02-03
---
Another message.`),
    path: '/test/time/2026/W06/02-03/actions/messages/intro.md',
  },
]

const videos = [
  {
    doc: doc(`---
from: TechChannel
to: "#engineering"
when: "20:00"
medium: Video
summary: Conference talk
created: 2026-02-03
---
Talk notes.`),
    path: '/test/time/2026/W06/02-03/actions/videos/talk.md',
  },
  {
    doc: doc(`---
from: CookingShow
when: "21:00"
medium: Video
summary: Recipe walkthrough
created: 2026-02-03
---
Recipe notes.`),
    path: '/test/time/2026/W06/02-03/actions/videos/recipe.md',
  },
]

const journals = [
  {
    doc: doc(`---
time: "08:00"
tags: [Journal]
---
Morning gratitude entry about the launch.`),
    path: '/test/time/2026/W06/02-03/journal/morning.md',
  },
  {
    doc: doc(`---
time: "22:00"
tags: [Journal]
---
Evening review of the day.`),
    path: '/test/time/2026/W06/02-04/journal/evening.md',
  },
]

const chats = [
  {
    doc: doc(`---
created: 2026-02-03
summary: Planning the Widget Launch
provider: claude
model: claude-opus-4-6
turns: 2
---
# Planning the Widget Launch`),
    path: '/test/time/2026/W06/02-03/actions/ai-chats/09-15_Planning-the-Widget-Launch.md',
  },
  {
    doc: doc(`---
created: 2026-02-04
summary: Brainstorm Marketing Ideas
provider: claude
model: claude-haiku-4-5
turns: 1
---
# Brainstorm Marketing Ideas`),
    path: '/test/time/2026/W06/02-04/actions/ai-chats/18-42_Brainstorm-Marketing-Ideas.md',
  },
]

const days = [
  {
    doc: doc(`---
date: "2026-02-03"
started: "07:30"
tags: [Day]
---
Day file.`),
    path: '/test/time/2026/W06/02-03/day.md',
  },
  {
    doc: doc(`---
date: "2026-02-04"
started: "08:00"
tags: [Day]
---
Day file.`),
    path: '/test/time/2026/W06/02-04/day.md',
  },
]

const people = [
  {
    doc: doc(`---
name: Alice Smith
org: Acme Corp
title: Engineer
---
Alice is an engineer.`),
    path: '/test/people/alice.md',
  },
  {
    doc: doc(`---
name: Bob Jones
org: Globex
title: Designer
---
Bob is a designer.`),
    path: '/test/people/bob.md',
  },
]

const orgs = [
  {
    doc: doc(`---
name: Acme Corp
sector: Software
---
Acme makes widgets.`),
    path: '/test/orgs/acme.md',
  },
  {
    doc: doc(`---
name: Globex
sector: Energy
---
Globex makes power.`),
    path: '/test/orgs/globex.md',
  },
]

const projects = [
  {
    doc: doc(`---
name: Widget-Launch
status: open
---
Launch the widget.`),
    path: '/test/projects/open/widget-launch/_project/overview.md',
  },
  {
    doc: doc(`---
name: Office-Move
status: closed
---
Move offices.`),
    path: '/test/projects/closed/office-move/_project/overview.md',
  },
]

// Folder files arrive from ProjectStore with the project rel injected
const projectFiles = [
  {
    doc: doc(`---
rel: [projects/Widget-Launch]
---
Launch checklist.`),
    path: '/test/projects/open/widget-launch/checklist.md',
  },
]

const decisions = [
  {
    doc: doc(`---
name: hire-designer
summary: Hire a new designer
identified: "2026-01-15"
---
Still open.`),
    path: '/test/decisions/hire-designer.md',
  },
  {
    doc: doc(`---
name: new-office
summary: Move to new office
identified: "2026-01-10"
decided: "2026-01-25"
---
Decided.`),
    path: '/test/decisions/new-office.md',
  },
  {
    doc: doc(`---
name: no-friday-releases
summary: No releases on Fridays
identified: "2026-01-12"
decided: "2026-01-12"
inForce: true
---
Still binding.`),
    path: '/test/decisions/2026/in-force/01/no-friday-releases.md',
  },
]

const goals = [
  {
    doc: doc(`---
name: Ship Widgets V2
status: active
---
Ship it.`),
    path: '/test/goals/ship-widgets.md',
  },
  {
    doc: doc(`---
name: Run a marathon
status: active
---
Train for it.`),
    path: '/test/goals/marathon.md',
  },
  {
    doc: doc(`---
title: Learn Spanish
---
Reached in 2025.`),
    path: '/test/goals/archived/2025/Learn-Spanish.md',
  },
]

const ideas = [
  {
    doc: doc(`---
name: Robot assistant
---
Explore robots.`),
    path: '/test/ideas/exploring/robot.md',
  },
  {
    doc: doc(`---
name: Phone app
---
Draft idea.`),
    path: '/test/ideas/drafts/app.md',
  },
]

const places = [
  {
    doc: doc(`---
name: Don Julio
type: eat
location:
  country: AR
  city: Buenos Aires
---
Steakhouse.`),
    path: '/test/places/AR/Buenos-Aires/eat/Don-Julio.md',
  },
  {
    doc: doc(`---
name: Ty Bar
type: drink
location:
  country: US
  city: New York
---
Cocktail bar.`),
    path: '/test/places/US/NY/New-York/drink/Ty-Bar.md',
  },
]

const streaks = [
  {
    doc: doc(`---
name: eat-clean
title: Eat clean
schedule: daily
start: 2026-02-01
---
# Eat clean`),
    path: '/test/streaks/active/eat-clean.md',
  },
  {
    doc: doc(`---
name: old-habit
title: Old habit
schedule: daily
start: 2025-01-01
end: 2025-06-01
---
# Old habit`),
    path: '/test/streaks/archived/old-habit.md',
  },
]

function createMockMarkdownStore(): MarkdownStore {
  return {
    people: createMockCollection(people),
    orgs: createMockCollection(orgs),
    projects: {
      ...createMockCollection(projects),
      getDocuments: () => ({ toArray: () => projectFiles }),
    },
    decisions: createMockCollection(decisions),
    goals: createMockCollection(goals),
    streaks: createMockCollection(streaks),
    tracking: createMockCollection([]),
    ideas: createMockCollection(ideas),
    places: createMockCollection(places),
    time: createMockCollection([...meetings, ...messages, ...videos, ...journals, ...chats, ...days]),
    library: createMockCollection([]),
    ai: createMockCollection([]),
    other: createMockCollection([]),
  } as unknown as MarkdownStore
}

// =============================================================================
// Cases — one per DomainCollection root field
// =============================================================================

interface SmokeCase {
  field: string
  query: string
  expectPaths: string[]
}

const CASES: SmokeCase[] = [
  {
    field: 'meetings',
    query: '{ meetings(where: { whoContains: "Alice" }) { path } }',
    expectPaths: [meetings[0].path],
  },
  {
    field: 'messages',
    query: '{ messages(where: { from: "Kai" }) { path } }',
    expectPaths: [messages[0].path],
  },
  {
    field: 'videos',
    query: '{ videos(where: { fromContains: "TechChannel" }) { path } }',
    expectPaths: [videos[0].path],
  },
  // Exact from/to: the selector transpiler emits these for `video[from="X"]` and
  // `video[to="X"]`, so they must validate against VideoFilter, not just *Contains.
  {
    field: 'videos',
    query: '{ videos(where: { from: "TechChannel" }) { path } }',
    expectPaths: [videos[0].path],
  },
  {
    field: 'videos',
    query: '{ videos(where: { fromNot: "TechChannel" }) { path } }',
    expectPaths: [videos[1].path],
  },
  {
    field: 'videos',
    query: '{ videos(where: { to: "#engineering" }) { path } }',
    expectPaths: [videos[0].path],
  },
  {
    field: 'videos',
    query: '{ videos(where: { toNot: "#engineering" }) { path } }',
    expectPaths: [videos[1].path],
  },
  {
    field: 'journals',
    query: '{ journals(where: { bodyContains: "gratitude" }) { path } }',
    expectPaths: [journals[0].path],
  },
  {
    field: 'chats',
    query: '{ chats(where: { summaryContains: "Widget" }) { path } }',
    expectPaths: [chats[0].path],
  },
  {
    field: 'days',
    query: '{ days(where: { date: "2026-02-03" }) { path } }',
    expectPaths: [days[0].path],
  },
  {
    field: 'people',
    query: '{ people(where: { nameContains: "Alice" }) { path } }',
    expectPaths: [people[0].path],
  },
  {
    field: 'orgs',
    query: '{ orgs(where: { nameContains: "Acme" }) { path } }',
    expectPaths: [orgs[0].path],
  },
  {
    field: 'projects',
    query: '{ projects(where: { status: "open" }) { path } }',
    expectPaths: [projects[0].path],
  },
  {
    field: 'documents',
    query: '{ documents(where: { relContains: "Widget-Launch" }) { path } }',
    expectPaths: [projectFiles[0].path],
  },
  {
    field: 'decisions',
    query: '{ decisions(where: { pending: true }) { path } }',
    expectPaths: [decisions[0].path],
  },
  {
    field: 'decisions',
    query: '{ decisions(where: { inForce: true }) { path } }',
    expectPaths: [decisions[2].path],
  },
  {
    field: 'decisions',
    query: '{ decisions(where: { decided: true }) { path } }',
    expectPaths: [decisions[1].path, decisions[2].path],
  },
  {
    field: 'goals',
    query: '{ goals(where: { nameContains: "Widgets" }) { path } }',
    expectPaths: [goals[0].path],
  },
  {
    field: 'goals',
    query: '{ goals(where: { status: "active" }) { path } }',
    expectPaths: [goals[0].path, goals[1].path],
  },
  {
    field: 'goals',
    query: '{ goals(where: { status: "archived", titleContains: "spanish" }) { path } }',
    expectPaths: [goals[2].path],
  },
  {
    field: 'ideas',
    query: '{ ideas(where: { status: "exploring" }) { path } }',
    expectPaths: [ideas[0].path],
  },
  {
    field: 'streaks',
    query: '{ streaks(where: { status: "active" }) { path } }',
    expectPaths: [streaks[0].path],
  },
  {
    field: 'streaks',
    query: '{ streaks(where: { nameContains: "old" }) { path } }',
    expectPaths: [streaks[1].path],
  },
  {
    field: 'places',
    query: '{ places(where: { country: "AR" }) { path } }',
    expectPaths: [places[0].path],
  },
  {
    field: 'documents',
    query: '{ documents(where: { type: "goal" }) { path } }',
    expectPaths: goals.map((g) => g.path),
  },
]

// =============================================================================
// Test
// =============================================================================

async function runQuery<T = Array<{ path: string }>>(
  yoga: ReturnType<typeof createYogaInstance>,
  query: string,
): Promise<{
  data?: Record<string, T>
  errors?: Array<{ message: string }>
  extensions?: { truncations?: Array<Record<string, unknown>> }
}> {
  const response = await yoga.fetch(
    new Request('http://yoga/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    }),
  )
  return (await response.json()) as {
    data?: Record<string, T>
    errors?: Array<{ message: string }>
    extensions?: { truncations?: Array<Record<string, unknown>> }
  }
}

/** A scoring store with no interactions logged yet */
const NO_SCORES = { getPeopleWithScores: () => [] } as unknown as Store

test('The writing voice can look up just the intended recipient’s priorities', async () => {
  const profiles = await PeopleStore.build([])
  profiles.set(
    '/test/people/Jane-Doe.md',
    '---\nname: [Jane Doe, JD]\nemail: jane@example.com\n---\n# Jane Doe\n\n## What This Person Cares About\n\n- Inferred: Values reliability (“show the rollback plan”).\n\n## Family\n\nA private detail.',
  )
  profiles.set('/test/people/Jane-Quinn.md', '---\nname: Jane Quinn\n---\n# Jane Quinn\n')
  const yoga = createYogaInstance(NO_SCORES, { ...createMockMarkdownStore(), people: profiles } as MarkdownStore)
  const result = await runQuery<string | null>(
    yoga,
    `{
    named: recipientPriorities(recipient: "JD")
    address: recipientPriorities(recipient: "Jane <jane@example.com>")
    ambiguous: recipientPriorities(recipient: "Jane")
    empty: recipientPriorities(recipient: "Jane Quinn")
    group: recipientPriorities(recipient: "Jane Quinn, Jane <jane@example.com>")
  }`,
  )
  const priority = '- Inferred: Values reliability (“show the rollback plan”).'
  assert({
    given: 'two people sharing a first name, one with a recorded priority and unrelated private notes',
    should: 'return only the matched section by alias or address and abstain for an ambiguous or absent section',
    actual: result.data,
    expected: { named: priority, address: priority, ambiguous: null, empty: null, group: null },
  })
})

test('service yoga executes every DomainCollection root field with the filter applied', async (t) => {
  const yoga = createYogaInstance(NO_SCORES, createMockMarkdownStore())

  for (const { field, query, expectPaths } of CASES) {
    await t.step(field, async () => {
      const result = await runQuery(yoga, query)

      assert({
        given: `a ${field} query through the yoga execution path`,
        should: 'execute without errors',
        actual: result.errors?.map((e) => e.message) ?? [],
        expected: [],
      })

      assert({
        given: `a ${field} query with a filter matching a known subset`,
        should: 'return exactly the matching rows (filter args reached the resolver)',
        actual: (result.data?.[field] ?? []).map((r) => r.path).toSorted(),
        expected: expectPaths.toSorted(),
      })
    })
  }
})

test('service yoga returns project folder files via Project.files', async () => {
  const yoga = createYogaInstance(NO_SCORES, createMockMarkdownStore())

  const result = await runQuery(yoga, '{ projects(where: { nameContains: "Widget-Launch" }) { path files } }')

  assert({
    given: 'a projects query selecting files',
    should: 'execute without errors',
    actual: result.errors?.map((e) => e.message) ?? [],
    expected: [],
  })

  assert({
    given: 'a project with one folder file',
    should: 'list the folder file path',
    actual: (result.data?.projects ?? []).flatMap((p) => (p as unknown as { files: string[] }).files),
    expected: [projectFiles[0].path],
  })
})

test('service yoga surfaces capped results as response extensions', async () => {
  const yoga = createYogaInstance(NO_SCORES, createMockMarkdownStore())

  const capped = await runQuery(yoga, '{ journals(limit: 1) { path } }')
  const complete = await runQuery(yoga, '{ journals { path } }')

  assert({
    given: 'two fixture journals queried with limit: 1 through yoga',
    should: 'report the truncation with exact counts in extensions',
    actual: capped.extensions?.truncations,
    expected: [{ field: 'journals', matched: 2, returned: 1, limit: 1, defaulted: false }],
  })

  assert({
    given: 'the same query uncapped',
    should: 'carry no extensions at all',
    actual: complete.extensions === undefined,
    expected: true,
  })
})

test('service yoga tracks MarkdownStore mutations via version bumps', async () => {
  // Live mock: a mutable journal list plus a version counter, mimicking the
  // real MarkdownStore where the watcher's set()/delete() bump the version.
  // Guards the regression where yoga served the boot-time DomainCollection
  // for the whole process lifetime (deleted journals kept resolving).
  const liveJournals = [...journals]
  let version = 0
  const mdStore = {
    people: createMockCollection(people),
    orgs: createMockCollection(orgs),
    projects: {
      ...createMockCollection(projects),
      getDocuments: () => ({ toArray: () => projectFiles }),
    },
    decisions: createMockCollection(decisions),
    goals: createMockCollection(goals),
    streaks: createMockCollection(streaks),
    tracking: createMockCollection([]),
    ideas: createMockCollection(ideas),
    places: createMockCollection(places),
    time: { getAll: () => ({ toArray: () => liveJournals }) },
    library: createMockCollection([]),
    ai: createMockCollection([]),
    other: createMockCollection([]),
    get version() {
      return version
    },
  } as unknown as MarkdownStore
  const yoga = createYogaInstance(NO_SCORES, mdStore)

  const before = await runQuery(yoga, '{ journals { path } }')

  // Mutate WITHOUT a version bump: the cached snapshot must keep serving
  liveJournals.pop()
  const cached = await runQuery(yoga, '{ journals { path } }')

  version++
  const after = await runQuery(yoga, '{ journals { path } }')

  assert({
    given: 'a journals query before any mutation',
    should: 'see both fixture journals',
    actual: (before.data?.journals ?? []).length,
    expected: 2,
  })

  assert({
    given: 'a store mutation without a version bump',
    should: 'keep serving the cached snapshot (rebuilds are version-gated)',
    actual: (cached.data?.journals ?? []).length,
    expected: 2,
  })

  assert({
    given: 'a store mutation with a version bump',
    should: 'rebuild the DomainCollection and reflect the change',
    actual: (after.data?.journals ?? []).length,
    expected: 1,
  })
})

test('service yoga allPeople lists every profile, past the default query cap', async () => {
  const many = Array.from({ length: DEFAULT_QUERY_LIMIT + 10 }, (_, i) => ({
    doc: doc(`---\nname: Person ${i}\n---\n`),
    path: `/test/people/person-${i}.md`,
  }))
  const mdStore = { ...createMockMarkdownStore(), people: createMockCollection(many) } as unknown as MarkdownStore
  const yoga = createYogaInstance(NO_SCORES, mdStore)

  const all = await runQuery(yoga, '{ allPeople { path } }')
  const bare = await runQuery(yoga, '{ people { path } }')

  assert({
    given: `${DEFAULT_QUERY_LIMIT + 10} profiles queried through allPeople`,
    should: 'return them all — an index, not a search, so the runaway cap does not apply',
    actual: { returned: all.data?.allPeople.length, truncations: all.extensions?.truncations },
    expected: { returned: DEFAULT_QUERY_LIMIT + 10, truncations: undefined },
  })

  assert({
    given: 'the same profiles through a bare people query',
    should: 'still cap at the default and report it',
    actual: { returned: bare.data?.people.length, field: bare.extensions?.truncations?.[0]?.field },
    expected: { returned: DEFAULT_QUERY_LIMIT, field: 'people' },
  })
})

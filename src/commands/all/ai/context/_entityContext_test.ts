import PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { assert, test } from '#test'
import {
  buildTagVocabulary,
  formatEntityContext,
  formatPeopleBlock,
  formatTagVocabulary,
  mergeScoredPeople,
  type TagVocabulary,
} from './_entityContext.ts'

const NO_TAGS: TagVocabulary = { active: [], branches: [], unlisted: 0 }
const TEST_OPTS = { limit: 2, splitAt: 2, minLoneFiles: 3 }

async function buildStore(): Promise<PeopleStore> {
  const store = await PeopleStore.build([])
  store.set(
    '/people/bo/Bob-Smith.md',
    `---\nname:\n  - Bob Smith\n  - Bob\ntitle: CFO\norg: Acme\n---\n\n# Bob Smith\n`,
  )
  store.set('/people/ja/Jane-Doe.md', `---\nname: Jane Doe\norg: Initech\n---\n\n# Jane Doe\n`)
  return store
}

test('mergeScoredPeople collapses aliases into canonical records, deduplicates unknowns, and respects limit', async () => {
  const store = await buildStore()
  const merged = mergeScoredPeople([{ name: 'Bob' }, { name: 'Bob Smith' }, { name: 'Jane Doe' }], store)
  const unknown = mergeScoredPeople([{ name: 'Stranger Dan' }, { name: 'stranger dan' }], store)
  const limited = mergeScoredPeople([{ name: 'A One' }, { name: 'B Two' }, { name: 'C Three' }], null, 2)

  assert({
    given: 'scored names with aliases, case-variant unknowns, and a null store with limit 2',
    should: 'collapse aliases to canonical metadata, deduplicate unknowns, and honor limit',
    actual: {
      merged: [merged.length, merged[0]],
      unknown,
      limited: limited.map((p) => p.name),
    },
    expected: {
      merged: [2, { name: 'Bob Smith', aliases: ['Bob'], title: 'CFO', org: 'Acme' }],
      unknown: [{ name: 'Stranger Dan', aliases: [] }],
      limited: ['A One', 'B Two'],
    },
  })
})

test('formatEntityContext, formatPeopleBlock, and formatTagVocabulary omit empty sections and return empty when blank', () => {
  const emptyCtx = formatEntityContext({ people: [], projects: [], decisions: [], goals: [], tags: NO_TAGS })
  const partial = formatEntityContext({
    people: [],
    projects: ['Only-Project'],
    decisions: [],
    goals: [],
    tags: { active: [{ name: 'Some/Tag', fileCount: 4, lastSeen: '2026-01-05' }], branches: [], unlisted: 0 },
  })
  const fullTags = formatTagVocabulary({
    active: [{ name: 'Acme/Product/GTM', fileCount: 12, lastSeen: '2026-01-20' }],
    branches: [{ prefix: 'Archive', tagCount: 5, fileCount: 9, lastSeen: '2024-01-02', residual: true }],
    unlisted: 14,
  })
  assert({
    given: 'empty vs populated entity context and tag vocabulary',
    should: 'return empty strings when blank and include only populated sections',
    actual: {
      empty: [emptyCtx, formatPeopleBlock([]), formatTagVocabulary(NO_TAGS)],
      partialHas: [partial.includes('Only-Project'), partial.includes('Some/Tag'), partial.includes('Active People')],
      tagsHas: [fullTags.includes('Acme/Product/GTM'), fullTags.includes('Archive/…'), fullTags.includes('14')],
    },
    expected: {
      empty: ['', '', ''],
      partialHas: [true, true, false],
      tagsHas: [true, true, true],
    },
  })
})

test('buildTagVocabulary selects actives by score, rolls up prefixes, splits oversized branches, and counts dust', () => {
  const actives = buildTagVocabulary(
    [
      { name: 'Work/Cloud', score: 9, lastSeen: '2026-01-27', fileCount: 40 },
      { name: 'Atlas/Beta', score: 5, lastSeen: null, fileCount: 12 },
      { name: 'Dormant/Theme', score: 0.2, lastSeen: '2024-06-01', fileCount: 80 },
    ],
    TEST_OPTS,
  )
  const rollup = buildTagVocabulary(
    [
      { name: 'Hot/One', score: 9, lastSeen: '2026-01-27', fileCount: 4 },
      { name: 'Hot/Two', score: 8, lastSeen: '2026-01-20', fileCount: 4 },
      { name: 'Archive/Old', score: 0.4, lastSeen: '2025-02-11', fileCount: 90 },
      { name: 'Archive/Older', score: 0.2, lastSeen: '2024-06-01', fileCount: 2 },
    ],
    TEST_OPTS,
  )
  const split = buildTagVocabulary(
    [
      { name: 'Active/A', score: 9, lastSeen: null, fileCount: 1 },
      { name: 'Active/B', score: 8, lastSeen: null, fileCount: 1 },
      { name: 'Big/Sub/One', score: 1, lastSeen: '2025-05-01', fileCount: 5 },
      { name: 'Big/Sub/Two', score: 0.9, lastSeen: '2025-04-01', fileCount: 5 },
      { name: 'Big/Lone', score: 0.8, lastSeen: '2024-03-01', fileCount: 7 },
      { name: 'Big/Dust', score: 0.1, lastSeen: '2023-01-15', fileCount: 1 },
    ],
    TEST_OPTS,
  )
  const lone = buildTagVocabulary(
    [
      { name: 'Active/A', score: 9, lastSeen: null, fileCount: 1 },
      { name: 'Active/B', score: 8, lastSeen: null, fileCount: 1 },
      { name: 'Atlas-Legacy', score: 0.5, lastSeen: '2023-05-20', fileCount: 30 },
      { name: 'one-off', score: 0.1, lastSeen: '2022-08-09', fileCount: 1 },
    ],
    TEST_OPTS,
  )
  const callerRows = [
    { name: 'B/Low', score: 1, lastSeen: null, fileCount: 1 },
    { name: 'A/High', score: 9, lastSeen: null, fileCount: 9 },
  ]
  buildTagVocabulary(callerRows, TEST_OPTS)

  assert({
    given: 'scored tag rows spanning active limits, prefix rollups, split thresholds, lone tags, and unsorted input',
    should: 'compute exact active/branch/unlisted buckets without mutating the caller array',
    actual: {
      actives: actives.active,
      rollup: rollup.branches,
      split: split.branches,
      lone: [lone.branches, lone.unlisted],
      callerOrder: callerRows.map((r) => r.name),
    },
    expected: {
      actives: [
        { name: 'Atlas/Beta', fileCount: 12, lastSeen: null },
        { name: 'Work/Cloud', fileCount: 40, lastSeen: '2026-01-27' },
      ],
      rollup: [{ prefix: 'Archive', tagCount: 2, fileCount: 92, lastSeen: '2025-02-11' }],
      split: [
        { prefix: 'Big/Lone', tagCount: 1, fileCount: 7, lastSeen: '2024-03-01' },
        { prefix: 'Big/Sub', tagCount: 2, fileCount: 10, lastSeen: '2025-05-01' },
        { prefix: 'Big', tagCount: 1, fileCount: 1, lastSeen: '2023-01-15', residual: true },
      ],
      lone: [[{ prefix: 'Atlas-Legacy', tagCount: 1, fileCount: 30, lastSeen: '2023-05-20' }], 1],
      callerOrder: ['B/Low', 'A/High'],
    },
  })
})

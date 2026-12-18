import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { CONSOLIDATE_POLICY, planConsolidation } from './consolidate.ts'
import type { MemoryEntry, MemoryKind } from './mod.ts'
import type { MemoryUsage } from './usage.ts'

const TODAY = new PlainDate('2026-06-01')

function entry(over: Partial<MemoryEntry> & { slug: string }): MemoryEntry {
  return {
    path: `/nb/ai/memory/${over.slug}.md`,
    kind: 'glossary' as MemoryKind,
    summary: `About ${over.slug}`,
    body: `Body of ${over.slug}.`,
    freshness: '2026-05-20',
    uses: 0,
    ...over,
  }
}

function plan(entries: MemoryEntry[], usage: Array<[string, MemoryUsage]> = [], usageAvailable = true) {
  return planConsolidation({ entries, usage: new Map(usage), usageAvailable, today: TODAY })
}

test('planConsolidation - threads expire by age, fresh ones stay', () => {
  const result = plan([
    entry({ slug: 'fresh-loop', kind: 'thread', freshness: '2026-05-25' }),
    entry({ slug: 'stale-loop', kind: 'thread', freshness: '2026-04-01' }),
  ])
  assert({
    given: 'a fresh and a stale thread',
    should: 'delete only the stale one',
    actual: result.ops,
    expected: [{ op: 'delete', slug: 'stale-loop', reason: 'expired thread (stale since 2026-04-01)' }],
  })
})

test('planConsolidation - observations promote at the confirmation bar or expire stale', () => {
  const result = plan([
    entry({ slug: 'confirmed-fact', kind: 'observation', uses: 3, summary: 'Jane lifts on weekdays' }),
    entry({ slug: 'stale-guess', kind: 'observation', uses: 1, freshness: '2026-04-01' }),
    entry({ slug: 'young-guess', kind: 'observation', uses: 0, freshness: '2026-05-28' }),
  ])
  assert({
    given: 'a well-confirmed, a stale unconfirmed, and a young observation',
    should: 'propose the confirmed one, expire the stale one, keep the young one',
    actual: result.ops,
    expected: [
      { op: 'propose', flow: 'notebook capture', gist: 'Jane lifts on weekdays' },
      { op: 'delete', slug: 'stale-guess', reason: 'stale observation, never promoted (since 2026-04-01)' },
    ],
  })
})

test('planConsolidation - durable kinds need stale AND unshipped AND telemetry', () => {
  const entries = [
    entry({ slug: 'old-unused', kind: 'lesson', freshness: '2025-10-01' }),
    entry({ slug: 'old-but-shipping', kind: 'glossary', freshness: '2025-10-01' }),
    entry({ slug: 'recent-unused', kind: 'preference', freshness: '2026-05-01' }),
  ]
  const withTelemetry = plan(entries, [['old-but-shipping', { ships: 4, lastShipped: '2026-05-30' }]])
  const withoutTelemetry = planConsolidation({
    entries,
    usage: new Map(),
    usageAvailable: false,
    today: TODAY,
  })
  assert({
    given: 'durable memories with and without ships, with and without telemetry',
    should: 'expire only the stale unshipped one, and nothing blind',
    actual: { withTelemetry: withTelemetry.ops, withoutTelemetry: withoutTelemetry.ops },
    expected: {
      withTelemetry: [{ op: 'delete', slug: 'old-unused', reason: 'stale and unshipped (since 2025-10-01)' }],
      withoutTelemetry: [],
    },
  })
})

test('planConsolidation - locked and undated memories are spared and noted', () => {
  const result = plan([
    entry({ slug: 'locked-thread', kind: 'thread', freshness: '2026-01-01', locked: true }),
    entry({ slug: 'undated-thread', kind: 'thread', freshness: undefined }),
    entry({ slug: 'mystery', kind: undefined }),
  ])
  assert({
    given: 'a locked stale thread, an undated thread, and an unknown kind',
    should: 'plan no ops and note the undated and unknown ones',
    actual: { ops: result.ops, notes: result.notes },
    expected: {
      ops: [],
      notes: ['undated-thread: no dates — expiry cannot age it', 'mystery: unknown kind — left alone'],
    },
  })
})

test('planConsolidation - a large store only triggers a diagnostic', () => {
  const bigBody = 'memory '.repeat(4000)
  const entries = [
    entry({ slug: 'locked-big', body: bigBody, locked: true, uses: 0 }),
    entry({ slug: 'weak-big', body: bigBody, uses: 0 }),
    entry({ slug: 'strong-big', body: bigBody, uses: 5 }),
  ]
  const result = plan(entries, [['strong-big', { ships: 9 }]])
  assert({
    given: 'a store over budget with a locked, a weak, and a well-used memory',
    should: 'report the budget without removing any memory',
    actual: {
      deleted: result.ops.filter((o) => o.op === 'delete').map((o) => (o.op === 'delete' ? o.slug : '')),
      overBudget: result.storeTokens > CONSOLIDATE_POLICY.storeMaxTokens,
      warning: result.notes.some((note) => note.includes('budget')),
    },
    expected: { deleted: [], overBudget: true, warning: true },
  })
})

test('planConsolidation - explicit end dates include the last notebook day and override age', () => {
  const old = { kind: 'thread' as const, freshness: '2025-01-01' }
  const result = plan([
    entry({ ...old, slug: 'ends-today', through: TODAY.ymd }),
    entry({ ...old, slug: 'ended-yesterday', through: TODAY.addDays(-1).ymd }),
    entry({ slug: 'stated', basis: 'stated', kind: 'preference', freshness: old.freshness }),
    entry({ ...old, slug: 'pinned', pinned: true }),
  ])
  assert({
    given: 'long-running threads, a stated preference and a pinned note',
    should: 'expire only the thread whose explicit final day has passed',
    actual: result.ops,
    expected: [{ op: 'delete', slug: 'ended-yesterday', reason: 'ended after 2026-05-31' }],
  })
})

test('planConsolidation - merge groups are disjoint and cannot also expire', () => {
  const merge = { keep: 'first', absorb: ['second'], summary: 'A joint note', body: 'Merged.' }
  const result = planConsolidation({
    today: TODAY,
    usage: new Map(),
    usageAvailable: true,
    entries: [
      entry({ slug: 'first', kind: 'thread', freshness: '2025-01-01' }),
      entry({ slug: 'second', kind: 'thread' }),
      entry({ slug: 'third', kind: 'thread' }),
      entry({ slug: 'other-scope', kind: 'thread', scope: { project: 'Atlas' } }),
    ],
    merges: [
      merge,
      { ...merge, keep: 'second', absorb: ['third'] },
      { ...merge, keep: 'third', absorb: ['other-scope'] },
    ],
  })
  assert({
    given: 'a stale survivor, overlapping suggestions and an entry with a separate scope',
    should: 'plan just the first merge and make retirement depend on its survivor',
    actual: result.ops,
    expected: [
      { op: 'update', slug: 'first', summary: merge.summary, body: merge.body },
      { op: 'delete', slug: 'second', reason: 'merged into first', mergedInto: 'first' },
    ],
  })
})

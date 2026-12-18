import * as path from 'node:path'
import type { AIErrorEntry } from '#shared/ai/errorLog.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { ContextTurnLog } from '../document/ContextLog/mod.ts'
import { serializeContextLog, splitContextLog } from '../document/ContextLog/mod.ts'
import type { ResumeState } from '../document/resume.ts'
import ChatContext, { type ChatContextOptions, type ProducerResult } from './mod.ts'

// The fixture notebook is real files on disk — ChatContext reads and merges
// documents through the filesystem exactly as in production.
const BASE_DIR = path.join(import.meta.dirname!, 'fixtures', 'notebook')
const TODAY = new PlainDate('2026-01-27')

const abs = (rel: string) => path.join(BASE_DIR, rel)

const FIX = {
  day: abs('time/2026/W05/01-27/day.md'),
  journal: abs('time/2026/W04/01-20/journal/10_Morning_Reflection.md'),
  summary: abs('time/2026/W04/01-20/summary.md'),
  meeting: abs('time/2026/W04/01-20/actions/meetings/11-00_Atlas_Sync.md'),
  prevDay: abs('time/2026/W05/01-26/day.md'),
  prevSummary: abs('time/2026/W05/01-26/summary.md'),
  prevMeeting: abs('time/2026/W05/01-26/actions/meetings/14-00_Atlas_Review.md'),
  prevMessage: abs('time/2026/W05/01-26/actions/messages/slack_Ops-to-atlas-general_Deploy-Window.md'),
  todayMessage: abs('time/2026/W05/01-27/actions/messages/slack_Jane-to-atlas-general_Deploy-Question.md'),
  oldDay: abs('time/2026/W04/01-22/day.md'),
  oldMessage: abs('time/2026/W04/01-22/actions/messages/slack_Ops-to-atlas-general_Standup-Notes.md'),
  goal: abs('goals/2026.md'),
  decision: abs('decisions/2026-01_Atlas-Tooling.md'),
  inForce: abs('decisions/2026/in-force/01/No-Friday-Releases.md'),
  recentlyDecided: abs('decisions/2026/decided/01/Ship-Widget-In-February.md'),
  archivedDecision: abs('decisions/2026/archived/01/Pick-A-Vendor.md'),
  roadmap: abs('projects/Atlas/Roadmap.md'),
  person: abs('people/Jane-Doe.md'),
  ownChat: abs('time/2026/W05/01-27/actions/ai-chats/09-00_Prior-Session.md'),
  pastChat: abs('time/2026/W05/01-26/actions/ai-chats/16-00_Atlas-Launch-Plan.md'),
  weekPlan: abs('time/2026/W05/week.md'),
  memory: abs('ai/memory/atlas-terms.md'),
}

async function fixtureDoc(absPath: string): Promise<{ doc: Document; path: string }> {
  return { doc: Document.fromMarkdown(await readTextFile(absPath)), path: absPath }
}

const ok = <T>(value: T): ProducerResult<T> => ({ ok: true, value })
const fail = (message: string): ProducerResult<never> => ({ ok: false, message })

test('request fitting preserves the selected notebook allowance and saves the actual kept set', async () => {
  const { context } = makeContext({
    maxTokens: 25_000,
    fetchContext: fetchFake({ today: [FIX.day, FIX.journal], goals: [FIX.goal] }),
  })
  await context.seedBaseline()
  const first = await context.firstTurn('Review the notebook.')
  context.recordTurnSettings({ model: 'test-model' })
  const fitted = context.fitForRequest(0)
  const adjustment = { notebookTokens: fitted.stats!.docTokens, shortenedToolResults: 0 }
  context.recordTurnAdjustment(adjustment)
  const [saved] = splitContextLog(serializeContextLog(context.log)).entries
  assert({
    given: 'a full request that leaves room only for pinned notebook material',
    should: 'keep pins, reduce other retrieval, retain the preference and serialize the fitted provenance',
    actual: {
      reduced: fitted.kept.length < first.rebuilt!.kept.length,
      pinned: fitted.kept.some((doc) => doc.pinned),
      preference: context.budget,
      setting: saved.settings?.contextTokens,
      requestBudget: saved.stats?.requestBudget,
      kept: saved.universe
        ?.filter((doc) => !doc.cut)
        .map((doc) => doc.path)
        .sort(),
      adjustment: saved.adjustment,
      turns: context.log.length,
    },
    expected: {
      reduced: true,
      pinned: true,
      preference: 25_000,
      setting: 25_000,
      requestBudget: 0,
      kept: fitted.kept.map((doc) => doc.path).sort(),
      adjustment,
      turns: 1,
    },
  })
})

/** Producers that a test overrides per scenario; defaults produce nothing. */
function makeContext(overrides: Partial<ChatContextOptions> = {}) {
  const errorEntries: AIErrorEntry[] = []
  const context = new ChatContext({
    today: TODAY,
    days: 7,
    baseDir: BASE_DIR,
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
    logError: (entry) => {
      errorEntries.push(entry)
      return Promise.resolve()
    },
    ...overrides,
  })
  return { context, errorEntries }
}

/** A service fetch fake keyed on the query's distinguishing substring. */
function fetchFake(sets: {
  today?: string[]
  prev?: string[]
  goals?: string[]
  decisions?: string[]
  inForce?: string[]
  recent?: string[]
  awaiting?: string[]
  memory?: string[]
}) {
  return async (query: string): Promise<Array<{ doc: Document; path: string }>> => {
    let paths: string[] = []
    if (query.includes('awaitingFirstStep')) paths = sets.awaiting ?? []
    else if (query.includes('decidedGte')) paths = sets.recent ?? []
    else if (query.includes('dateGte')) paths = sets.prev ?? []
    else if (query.includes('goals')) paths = sets.goals ?? []
    else if (query.includes('inForce')) paths = sets.inForce ?? []
    else if (query.includes('decisions')) paths = sets.decisions ?? []
    else if (query.includes('ai/memory')) paths = sets.memory ?? []
    else paths = sets.today ?? []
    return await Promise.all(paths.map(fixtureDoc))
  }
}

// ---------------------------------------------------------------------------
// seedBaseline
// ---------------------------------------------------------------------------

test('ChatContext.seedBaseline', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({
      today: [FIX.day],
      prev: [FIX.summary, FIX.journal, FIX.meeting],
      goals: [FIX.goal],
      decisions: [FIX.decision],
      memory: [FIX.memory],
    }),
  })
  const report = await context.seedBaseline()

  assert({
    given: 'a previous day that has a summary alongside raw activity, plus an AI memory',
    should: 'keep the summary and journal, drop the raw meeting, and admit the memory',
    actual: {
      paths: [...context.paths].sort(),
      size: report.size,
      counts: report.counts,
    },
    expected: {
      paths: [FIX.day, FIX.summary, FIX.journal, FIX.goal, FIX.decision, FIX.memory].sort(),
      size: 6,
      counts: { today: 1, prev: 3, goals: 1, decisions: 1, memory: 1 },
    },
  })
})

test('ChatContext.seedBaseline - a decision in force rides along beside a pending one', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], decisions: [FIX.decision], inForce: [FIX.inForce] }),
  })
  const report = await context.seedBaseline()

  assert({
    given: 'one pending decision and one decision in force',
    should: 'seed both and count both as decisions',
    actual: { paths: [...context.paths].sort(), decisions: report.counts.decisions },
    expected: { paths: [FIX.day, FIX.decision, FIX.inForce].sort(), decisions: 2 },
  })
})

test('ChatContext.seedBaseline - a decision made in the last 30 days rides along, and an archived one does not', async () => {
  const queries: string[] = []
  const fake = fetchFake({
    today: [FIX.day],
    decisions: [FIX.decision],
    inForce: [FIX.inForce],
    recent: [FIX.recentlyDecided, FIX.inForce, FIX.archivedDecision],
  })
  const { context } = makeContext({
    fetchContext: async (query) => {
      queries.push(query)
      return await fake(query)
    },
  })
  const report = await context.seedBaseline()

  assert({
    given: 'a call made last week, the decision in force again, and an archived call among the recent ones',
    should:
      'ask for the calls made in the last 30 days, seed the recent one once beside the others, and leave the archived one out',
    actual: {
      window: queries.some((query) => query.includes('decidedGte: "2025-12-28"')),
      paths: [...context.paths].sort(),
      decisions: report.counts.decisions,
    },
    expected: {
      window: true,
      paths: [FIX.day, FIX.decision, FIX.inForce, FIX.recentlyDecided].sort(),
      decisions: 3,
    },
  })
})

test('ChatContext.seedBaseline - a decision still waiting on its first step rides along, however old', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], awaiting: [FIX.recentlyDecided] }),
  })
  const report = await context.seedBaseline()

  assert({
    given: 'a made call whose first step is not done, outside the last 30 days',
    should: 'seed it as a decision beside the day',
    actual: { paths: [...context.paths].sort(), decisions: report.counts.decisions },
    expected: { paths: [FIX.day, FIX.recentlyDecided].sort(), decisions: 1 },
  })
})

test('ChatContext.seedBaseline - dedupe', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({
      today: [FIX.day],
      prev: [FIX.journal],
      goals: [FIX.goal, FIX.goal],
      decisions: [],
    }),
  })
  const report = await context.seedBaseline()

  assert({
    given: 'the same path returned by more than one baseline fetch',
    should: 'enter the universe once',
    actual: report.size,
    expected: 3,
  })
})

test('ChatContext.seedBaseline - summary baseline', async () => {
  const { context } = makeContext({
    summaryBaseline: true,
    fetchContext: fetchFake({
      // Today seeds whole, minus its message capture
      today: [FIX.day, FIX.todayMessage],
      prev: [
        // Yesterday (01-26) is exempt: raw survives even its own summary —
        // except message bodies, which the lean baseline never seeds
        FIX.prevDay,
        FIX.prevMeeting,
        FIX.prevSummary,
        FIX.prevMessage,
        // 01-20 has a summary: it replaces raw, the journal rides along
        FIX.summary,
        FIX.journal,
        FIX.meeting,
        // 01-22 has no summary: the day.md ledger stands in alone
        FIX.oldDay,
        FIX.oldMessage,
      ],
      goals: [FIX.goal],
    }),
  })
  await context.seedBaseline()
  await context.firstTurn('what happened with Atlas this week?')

  assert({
    given:
      'the summary baseline over message captures on today and the exempt yesterday, a summarized day, and an unsummarized day',
    should:
      'seed today and yesterday whole minus message bodies, collapse the other days to summary/ledger, and tag the turn stats',
    actual: {
      paths: [...context.paths].sort(),
      baseline: context.log[0].stats?.baseline,
    },
    expected: {
      paths: [
        FIX.day,
        FIX.prevDay,
        FIX.prevMeeting,
        FIX.prevSummary,
        FIX.summary,
        FIX.journal,
        FIX.oldDay,
        FIX.goal,
      ].sort(),
      baseline: 'summary',
    },
  })
})

test('ChatContext.seedBaseline - message bodies seed without the summary baseline', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({
      today: [FIX.day, FIX.todayMessage],
      prev: [FIX.prevDay, FIX.prevMessage],
    }),
  })
  const report = await context.seedBaseline()

  assert({
    given: 'message captures on today and yesterday with the summary baseline off',
    should: 'seed the bodies whole — the old flood stays reachable',
    actual: { paths: [...context.paths].sort(), size: report.size },
    expected: {
      paths: [FIX.day, FIX.todayMessage, FIX.prevDay, FIX.prevMessage].sort(),
      size: 4,
    },
  })
})

test('ChatContext.seedBaseline - week-level docs seed whole and the week plan pins', async () => {
  const { context } = makeContext({
    summaryBaseline: true,
    fetchContext: fetchFake({
      today: [FIX.day],
      // 01-20 is summarized, so its raw meeting collapses — the week plan is
      // week-level and must ride the sweep untouched by the per-day policy.
      prev: [FIX.weekPlan, FIX.summary, FIX.journal, FIX.meeting],
      goals: [FIX.goal],
    }),
  })
  await context.seedBaseline()
  await context.firstTurn('what should this week focus on?')

  const entry = context.log[0]
  assert({
    given: 'a baseline sweep returning the week plan alongside a summarized day',
    should: 'seed the plan whole, exempt from the per-day policy, and pin it',
    actual: {
      paths: [...context.paths].sort(),
      planPinned: entry.universe?.find((r) => r.path === 'time/2026/W05/week.md')?.pinned,
    },
    expected: {
      paths: [FIX.day, FIX.weekPlan, FIX.summary, FIX.journal, FIX.goal].sort(),
      planPinned: true,
    },
  })
})

// ---------------------------------------------------------------------------
// firstTurn
// ---------------------------------------------------------------------------

test('ChatContext.firstTurn', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: '{ people { path } }' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  const report = await context.firstTurn('who is Jane Doe?')

  const entry = context.log[0]
  assert({
    given: 'a first turn whose query returned a person document',
    should: 'record the full turn-1 universe with the query, stats, and pinned goal',
    actual: {
      turn: entry.turn,
      queries: entry.queries,
      universePaths: entry.universe?.map((r) => r.path),
      goalPinned: entry.universe?.find((r) => r.path === 'goals/2026.md')?.pinned,
      // Admission by evidence: the pinned goal, the query-returned person,
      // and today's ledger (ambient core) all ship; nothing here is refused.
      kept: entry.stats?.kept,
      dayCut: entry.universe?.find((r) => r.path.endsWith('/day.md'))?.cut,
      merged: context.paths.includes(FIX.person),
      collectionSize: report.rebuilt?.collectionSize,
      errors: report.errors,
    },
    expected: {
      turn: 1,
      queries: ['{ people { path } }'],
      universePaths: ['goals/2026.md', 'people/Jane-Doe.md', 'time/2026/W05/01-27/day.md'],
      goalPinned: true,
      kept: 3,
      dayCut: undefined,
      merged: true,
      collectionSize: 3,
      errors: [],
    },
  })
})

test('ChatContext.firstTurn - own chat exclusion', async () => {
  const { context } = makeContext({
    ownChatPath: FIX.ownChat,
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.ownChat, FIX.person] })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  const report = await context.firstTurn('what did we discuss?')

  assert({
    given: "a query that matched the session's own transcript",
    should: 'merge everything except the own chat',
    actual: { paths: context.paths, size: report.rebuilt?.collectionSize },
    expected: { paths: [FIX.person], size: 1 },
  })
})

test('ChatContext keeps its own and ancestor reply threads out of baseline and retrieval', async () => {
  const branch = FIX.ownChat.replace(/\.md$/, '/Option.md')
  const hidden = [
    FIX.ownChat,
    branch,
    FIX.ownChat.replace(/\.md$/, '/_threads/response.md'),
    branch.replace(/\.md$/, '/_threads/refinement.md'),
  ]
  const unrelated = abs('time/2026/W05/01-27/actions/ai-chats/11-00_Other/_threads/response.md')
  const { context } = makeContext({
    ancestors: [FIX.ownChat],
    fetchContext: async (query) =>
      query.includes('date:')
        ? [...hidden, unrelated].map((file) => ({ path: file, doc: Document.fromMarkdown('Mock discussion.') }))
        : [],
    producers: {
      produceInitialQuery: async () => ok({ paths: [...hidden, FIX.person] }),
      evolveQueries: async () => ok({ queries: [], changed: false }),
      executeQuery: async () => ok({ paths: [] }),
    },
  })
  // The title can become fixed after construction, when the first reply thread is opened.
  context.excludeConversation(branch)
  await context.seedBaseline()
  await context.firstTurn('What should we do next?')
  assert({
    given: 'a branch whose baseline and query both match its own refinement history and its parent’s',
    should: 'leave those conversations out while retaining unrelated context',
    actual: context.paths.toSorted(),
    expected: [unrelated, FIX.person].toSorted(),
  })
})

test('ChatContext.firstTurn - producer failure', async () => {
  const { context, errorEntries } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(fail('query generation failed')),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  const report = await context.firstTurn('anything')

  assert({
    given: 'a first turn whose query pipeline reported failure',
    should: 'record the error on the turn entry and in the AI error log',
    actual: {
      reportErrors: report.errors,
      entryErrors: context.log[0]?.errors,
      logged: errorEntries.map((e) => ({ stage: e.stage, message: e.message })),
    },
    expected: {
      reportErrors: ['query generation failed'],
      entryErrors: ['query generation failed'],
      logged: [{ stage: 'context:files', message: 'query generation failed' }],
    },
  })
})

test('ChatContext.firstTurn - score parts recorded', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: '{ people { path } }' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane?')

  const rec = context.log[0].universe?.find((r) => r.path === 'people/Jane-Doe.md')
  assert({
    given: 'a first turn whose targeted query returned the person the question names',
    should: 'record the retrieval tier and lexical part on the universe record',
    actual: {
      prov: rec?.prov,
      lexRecorded: (rec?.lex ?? 0) > 0,
      scoreCarriesBoost: (rec?.score ?? 0) >= 16,
    },
    expected: { prov: 'targeted', lexRecorded: true, scoreCarriesBoost: true },
  })
})

test('ChatContext.firstTurn - admission by evidence sizes context to the question', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({
      today: [FIX.day],
      prev: [FIX.summary, FIX.journal],
      goals: [FIX.goal],
    }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: '{ people { path } }' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane Doe?')

  const entry = context.log[0]
  const summary = entry.universe?.find((r) => r.path.endsWith('/summary.md'))
  const journal = entry.universe?.find((r) => r.path.includes('/journal/'))
  const day = entry.universe?.find((r) => r.path.endsWith('/day.md'))
  const person = entry.universe?.find((r) => r.path === 'people/Jane-Doe.md')
  assert({
    given: 'a targeted person question against an ambient baseline',
    should:
      'ship the query hit, the pinned goal and the day ledger; refuse the rest for want of evidence; record the bar',
    actual: {
      personKept: person?.cut === undefined,
      dayKept: day?.cut === undefined,
      journalCut: journal?.cut,
      summaryCut: summary?.cut,
      kept: entry.stats?.kept,
      floored: entry.stats?.floored,
      bar: entry.stats?.floor,
      budget: entry.stats?.budget,
      scoring: entry.stats?.scoring,
    },
    expected: {
      personKept: true,
      dayKept: true,
      // The old week's summary and journal sit outside the seven-day window and name nothing asked.
      journalCut: 'floor',
      summaryCut: 'floor',
      kept: 3,
      floored: 2,
      bar: 4,
      budget: 300_000,
      scoring: 's7',
    },
  })
})

test('ChatContext.firstTurn - alias-repeated paths earn no multi-hit bonus', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], goals: [FIX.goal] }),
    producers: {
      // Real query results repeat a path once per matching alias — one
      // execution, one hit.
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person, FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane Doe?')

  const rec = context.log[0].universe?.find((r) => r.path === 'people/Jane-Doe.md')
  assert({
    given: 'a turn-1 query returning the same path under two aliases',
    should: 'score it as one targeted hit (prior 6 + lex 8 + boost 10), not two',
    actual: rec?.score,
    expected: 24,
  })
})

test('ChatContext.evolveTurn - a quiet turn logs the reused partition', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane Doe?')
  const report = await context.evolveTurn('and her role?', [])

  const t1 = context.log[0]
  const t2 = context.log[1]
  assert({
    given: 'an evolve turn whose queries did not change',
    should: 'return no rebuild but log the reused partition with the shipped stats',
    actual: {
      noRebuild: report.rebuilt === undefined,
      turn: t2?.turn,
      reused: t2?.stats?.reused,
      sameTokens: t2?.stats?.docTokens === t1?.stats?.docTokens,
      sameKept: t2?.stats?.kept === t1?.stats?.kept,
      noDiff: t2?.diff === undefined && t2?.universe === undefined,
    },
    expected: { noRebuild: true, turn: 2, reused: true, sameTokens: true, sameKept: true, noDiff: true },
  })
})

test('ChatContext.evolveTurn - a failed evolve stays distinguishable from a quiet one', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(fail('evolve exploded')),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane Doe?')
  await context.evolveTurn('and her role?', [])

  const t2 = context.log[1]
  assert({
    given: 'an evolve turn whose pipeline failed',
    should: 'log errors and no stats — never a reused partition',
    actual: { errors: t2?.errors?.length, stats: t2?.stats },
    expected: { errors: 1, stats: undefined },
  })
})

test('ChatContext.restore - distinct recorded executions accumulate the multi-hit bonus', async () => {
  const state: ResumeState = {
    conversation: [],
    universePaths: ['people/Jane-Doe.md', 'time/2026/W04/01-20/actions/meetings/11-00_Atlas_Sync.md'],
    queries: ['q1'],
    lastTurn: 3,
    contextLog: [
      { turn: 1, queries: ['q1'] },
      { turn: 2, queries: ['q1'], diff: [{ path: 'people/Jane-Doe.md', score: 16, tokens: 9 }] },
      { turn: 3, queries: ['q1'], diff: [{ path: 'people/Jane-Doe.md', score: 16, tokens: 9 }] },
    ],
  }
  const { context } = makeContext()
  const report = await context.restore(state)

  // The restored record carries the score the evidence earns: two recorded
  // executions → prior 6 + targeted 10 + multi-hit 1 = 17. A single hit
  // would score 16.
  assert({
    given: "a resume log where two different turns' diffs returned the same doc",
    should: 'restore two hits and surface the multi-hit bonus in the score',
    actual: report.rebuild.kept.find((r) => r.path === 'people/Jane-Doe.md')?.score,
    expected: 17,
  })
})

// ---------------------------------------------------------------------------
// evolveTurn
// ---------------------------------------------------------------------------

test('ChatContext - empty query results remain inspectable and new queries surface before execution', async () => {
  const query = '{ people(name: "Jane Doe") { path } }'
  const next = '{ projects(name: "Atlas") { path } }'
  const seen: Array<{ turn: number; queries: string[] }> = []
  let atExecution: string[] = []
  const { context } = makeContext({
    onProgress: (event) => {
      if (event.type === 'context-queries') seen.push({ turn: event.turn, queries: event.queries })
    },
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ query, paths: [] })),
      evolveQueries: () => Promise.resolve(ok({ queries: [query, next], changed: true })),
      executeQuery: () => {
        atExecution = seen.at(-1)?.queries ?? []
        return Promise.resolve(fail('Query failed'))
      },
    },
  })
  await context.firstTurn('Find Jane Doe')
  await context.evolveTurn('And Atlas?', [])
  assert({
    given: 'an initial query with zero matches and a later query that fails',
    should: 'keep both full query sets and announce the new set before executing it',
    actual: { seen, atExecution, saved: context.log.map((entry) => entry.queries) },
    expected: {
      seen: [
        { turn: 1, queries: [query] },
        { turn: 2, queries: [query, next] },
      ],
      atExecution: [query, next],
      saved: [[query], [query, next]],
    },
  })
})

test('ChatContext.evolveTurn', async () => {
  const executed: string[] = []
  const progress: string[] = []
  const { context } = makeContext({
    onProgress: (e) => progress.push(e.type),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1', 'q2'], changed: true })),
      executeQuery: (query) => {
        executed.push(query)
        // The alias-repeated path exercises the diff dedupe.
        return Promise.resolve(ok({ paths: [FIX.roadmap, FIX.roadmap] }))
      },
    },
  })
  await context.firstTurn('who is Jane?')
  const report = await context.evolveTurn('what about the Atlas roadmap?', [])

  const entry = context.log[1]
  assert({
    given: 'an evolved query set where one query is new',
    should: 'execute only the new query and diff each new doc once',
    actual: {
      executed,
      progress,
      turn: entry.turn,
      queries: entry.queries,
      diff: entry.diff?.map((r) => r.path),
      merged: context.paths.includes(FIX.roadmap),
      rebuilt: report.rebuilt !== undefined,
    },
    expected: {
      executed: ['q2'],
      progress: ['context-queries', 'queries-changed', 'context-queries'],
      turn: 2,
      queries: ['q1', 'q2'],
      diff: ['projects/Atlas/Roadmap.md'],
      merged: true,
      rebuilt: true,
    },
  })
})

test('ChatContext.evolveTurn - a refused doc is admitted when the topic shifts onto it', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], prev: [FIX.journal], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1', 'q2'], changed: true })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane Doe?')
  const journalAtTurn1 = context.log[0].universe?.find((r) => r.path.includes('/journal/'))
  // Admission is per rebuild, not a permanent verdict: evidence that
  // appears as the conversation moves admits a document it earlier refused.
  const turn2 = await context.evolveTurn('what did my morning reflection say about the Atlas rollout?', [])

  assert({
    given: 'a journal refused by a person question, then a question about its content',
    should: 'refuse it at turn 1 and ship it at turn 2',
    actual: {
      turn1Cut: journalAtTurn1?.cut,
      journalShips: turn2.rebuilt?.kept.some((r) => r.path.includes('/journal/')),
    },
    expected: { turn1Cut: 'floor', journalShips: true },
  })
})

test('ChatContext.evolveTurn - unchanged', async () => {
  const { context } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1'], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.firstTurn('who is Jane?')
  const report = await context.evolveTurn('tell me more', [])
  context.recordTurnTools([])

  assert({
    given: 'an evolve turn that changed nothing',
    should: 'skip the rebuild and log the reused partition',
    actual: {
      rebuilt: report.rebuilt,
      errors: report.errors,
      entries: context.log.map((e) => ({ turn: e.turn, queries: e.queries, reused: e.stats?.reused === true })),
    },
    expected: {
      rebuilt: undefined,
      errors: [],
      entries: [
        { turn: 1, queries: ['q1'], reused: false },
        { turn: 2, queries: ['q1'], reused: true },
      ],
    },
  })
})

test('ChatContext.evolveTurn - evolve failure', async () => {
  const { context, errorEntries } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(fail('evolve broke')),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.firstTurn('who is Jane?')
  const report = await context.evolveTurn('next question', [])

  assert({
    given: 'an evolve pipeline that reported failure',
    should: 'skip the rebuild, record a minimal entry with the error, and log it',
    actual: {
      rebuilt: report.rebuilt,
      entry: context.log[1],
      logged: errorEntries.map((e) => e.stage),
    },
    expected: {
      rebuilt: undefined,
      entry: { turn: 2, queries: ['q1'], errors: ['evolve broke'] },
      logged: ['context:evolve'],
    },
  })
})

test('ChatContext.evolveTurn - query failure', async () => {
  const { context, errorEntries } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1', 'q2'], changed: true })),
      executeQuery: () => Promise.resolve(fail('bad GraphQL')),
    },
  })
  await context.firstTurn('who is Jane?')
  const report = await context.evolveTurn('next question', [])

  assert({
    given: 'a new query whose execution reported failure',
    should: 'still rebuild, carry the error on the entry, and not double-log it',
    actual: {
      rebuilt: report.rebuilt !== undefined,
      entryErrors: context.log[1]?.errors,
      logged: errorEntries.length,
    },
    expected: {
      rebuilt: true,
      entryErrors: ['bad GraphQL'],
      logged: 0,
    },
  })
})

// ---------------------------------------------------------------------------
// recordTurnTools
// ---------------------------------------------------------------------------

test('ChatContext.recordTurnTools', async () => {
  const { context } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.firstTurn('who is Jane?')
  context.recordTurnTools([{ tool: 'web_search', outcome: 'ok' }])

  assert({
    given: 'a turn that already has a log entry',
    should: 'attach the tools to it rather than appending a duplicate',
    actual: {
      entries: context.log.length,
      tools: context.log[0].tools,
    },
    expected: {
      entries: 1,
      tools: [{ tool: 'web_search', outcome: 'ok' }],
    },
  })
})

// ---------------------------------------------------------------------------
// recordTurnSettings
// ---------------------------------------------------------------------------

test('ChatContext.recordTurnSettings', async () => {
  const { context } = makeContext({ maxTokens: 0 })
  await context.firstTurn('who is Jane?')
  context.recordTurnSettings({ model: 'test-model', preset: 'deep-work', effort: 'medium' })
  context.continueAfter(2)
  context.recordTurnSettings({ model: 'test-model' })

  assert({
    given: 'a closed turn with a log entry, then a turn that logged nothing of its own',
    should: 'stamp the settings and the zero budget on the entry, and open an entry for the turn without one',
    actual: context.log.map((e) => [
      e.turn,
      e.settings?.model,
      e.settings?.preset ?? null,
      e.settings?.effort ?? null,
      e.settings?.contextTokens,
    ]),
    expected: [
      [1, 'test-model', 'deep-work', 'medium', 0],
      [2, 'test-model', null, null, 0],
    ],
  })
})

// ---------------------------------------------------------------------------
// restore
// ---------------------------------------------------------------------------

test('ChatContext.restore', async () => {
  const carried: ContextTurnLog[] = [
    { turn: 1, queries: ['q1'], universe: [{ path: 'goals/2026.md', tokens: 10, pinned: true }] },
    { turn: 2, queries: ['q1', 'q2'], diff: [{ path: 'projects/Atlas/Roadmap.md', score: 15, tokens: 12 }] },
  ]
  const state: ResumeState = {
    conversation: [],
    universePaths: ['goals/2026.md', 'projects/Atlas/Roadmap.md'],
    queries: ['q1', 'q2'],
    lastTurn: 2,
    contextLog: carried,
  }
  const { context } = makeContext()
  const report = await context.restore(state)

  assert({
    given: 'a recorded resume state',
    should: 'restore the universe and log without appending a new entry',
    actual: {
      resolved: report.resolution.resolved.sort(),
      unresolved: report.resolution.unresolved,
      recorded: report.rebuild.recorded,
      stats: report.rebuild.stats?.kept,
      entries: context.log.length,
      goalPinnedOnResume: report.rebuild.stats !== undefined && context.paths.includes(FIX.goal),
    },
    expected: {
      resolved: ['goals/2026.md', 'projects/Atlas/Roadmap.md'],
      unresolved: [],
      recorded: false,
      stats: 2,
      entries: 2,
      goalPinnedOnResume: true,
    },
  })
})

test('ChatContext.restore - turn numbering continues', async () => {
  const state: ResumeState = {
    conversation: [],
    universePaths: ['people/Jane-Doe.md'],
    queries: ['q1'],
    lastTurn: 3,
    contextLog: [{ turn: 3, queries: ['q1'] }],
  }
  const { context } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1', 'q2'], changed: true })),
      executeQuery: () => Promise.resolve(ok({ paths: [FIX.roadmap] })),
    },
  })
  await context.restore(state)
  await context.evolveTurn('a new direction', [])

  assert({
    given: 'a session resumed at turn 3',
    should: 'number the next evolve turn 4',
    actual: context.log.at(-1)?.turn,
    expected: 4,
  })
})

test('ChatContext.restore - retrieval evidence survives budget pressure', async () => {
  const meetingRel = 'time/2026/W04/01-20/actions/meetings/11-00_Atlas_Sync.md'
  const state: ResumeState = {
    conversation: [],
    universePaths: ['people/Jane-Doe.md', meetingRel],
    queries: ['q1'],
    lastTurn: 2,
    contextLog: [
      { turn: 1, queries: ['q1'] },
      { turn: 2, queries: ['q1'], diff: [{ path: 'people/Jane-Doe.md', score: 16, tokens: 9 }] },
    ],
  }
  // A budget with room for one doc: without the re-seeded evidence the
  // week-old meeting (6.94) outranks the undated person card (6) and the
  // diff-restored doc would be the one cut.
  const { context } = makeContext({ maxTokens: 12 })
  const report = await context.restore(state)

  assert({
    given: 'a restored universe under budget pressure with a recorded diff doc',
    should: 're-seed retrieval evidence so the diff doc outranks the recenter meeting',
    actual: {
      kept: report.rebuild.stats?.kept,
      cutPaths: report.rebuild.cut.map((r) => r.path),
    },
    expected: { kept: 1, cutPaths: [meetingRel] },
  })
})

// ---------------------------------------------------------------------------
// clear
// ---------------------------------------------------------------------------

test('ChatContext.clear', async () => {
  const { context } = makeContext({
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.firstTurn('who is Jane?')
  context.clear()

  assert({
    given: 'a cleared context',
    should: 'drop the whole universe',
    actual: context.paths,
    expected: [],
  })
})

// ---------------------------------------------------------------------------
// sweep-stratified admission
// ---------------------------------------------------------------------------

test('ChatContext.firstTurn - a stated window switches admission to sweep-stratified', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({
      today: [FIX.day],
      prev: [FIX.journal, FIX.oldDay, FIX.prevDay],
      goals: [FIX.goal],
    }),
    producers: {
      produceInitialQuery: () =>
        Promise.resolve(ok({ paths: [FIX.person], query: '{ people { path } }', since: '14d', until: '2026-01-25' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('everything from mid-January through the 25th')

  const entry = context.log[0]
  const viaOf = (rel: string) => entry.universe?.find((r) => r.path === rel)?.via
  assert({
    given: 'a first turn whose producer reports a stated window (14d, until 2026-01-25)',
    should: 'record the policy and window, and reserve only docs dated inside it',
    actual: {
      policy: entry.stats?.policy,
      sweep: entry.stats?.sweep,
      // 01-20 and 01-22 lie inside [today−14d, 01-25] — their month slice
      // reserves them; 01-26/27 are past the stated end and compete by rank.
      inWindowReserved: [
        viaOf('time/2026/W04/01-20/journal/10_Morning_Reflection.md'),
        viaOf('time/2026/W04/01-22/day.md'),
      ],
      outsideWindow: [viaOf('time/2026/W05/01-26/day.md'), viaOf('time/2026/W05/01-27/day.md')],
    },
    expected: {
      policy: 'sweep-stratified',
      sweep: '14d..2026-01-25',
      inWindowReserved: ['reserve', 'reserve'],
      outsideWindow: [undefined, undefined],
    },
  })
})

test('ChatContext.firstTurn - no stated window keeps plain rank admission', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.person], query: '{ people { path } }' })),
      evolveQueries: () => Promise.resolve(ok({ queries: [] as string[], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [] as string[] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('who is Jane Doe?')

  const entry = context.log[0]
  assert({
    given: 'a first turn with no stated window',
    should: 'record no policy and mark nothing as reserved',
    actual: {
      policy: entry.stats?.policy,
      sweep: entry.stats?.sweep,
      reserved: entry.universe?.filter((r) => r.via === 'reserve').length,
    },
    expected: { policy: undefined, sweep: undefined, reserved: 0 },
  })
})

test('ChatContext - a shipped document stays when the conversation moves on; the newcomer is an addition', async () => {
  let turn = 0
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], prev: [FIX.journal], goals: [FIX.goal] }),
    producers: {
      // Turn one finds nothing; the journal earns its place on evidence alone.
      produceInitialQuery: () => Promise.resolve(ok({ paths: [] as string[], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1', `q${++turn + 1}`], changed: true })),
      executeQuery: () => Promise.resolve(ok({ paths: [FIX.person] })),
    },
  })
  await context.seedBaseline()
  const first = await context.firstTurn('Thinking through the Atlas launch week priorities — what did I write?')
  const second = await context.evolveTurn('Who is Jane Doe?', [])
  const segment = first.rebuilt!.activityMarkdown!
  assert({
    given: 'a journal admitted on evidence at turn one, then a question about a person the query returns',
    should:
      'keep the journal shipped with no evidence left, render the same segment, deliver only the person as an addition, and log her as added',
    actual: {
      journalKeptAtOne: first.rebuilt!.kept.some((r) => r.path.includes('/journal/')),
      firstAdditions: first.rebuilt!.additionsMarkdown,
      journalKeptAtTwo: second.rebuilt!.kept.some((r) => r.path.includes('/journal/') && r.cut === undefined),
      sameSegment: second.rebuilt!.activityMarkdown === segment,
      additionNamesJane: second.rebuilt!.additionsMarkdown?.includes('Jane-Doe.md'),
      additionRepeatsJournal: second.rebuilt!.additionsMarkdown?.includes('Morning Reflection'),
      joined: second.rebuilt!.joined.map((r) => r.path),
      logged: context.log[1].added?.map((r) => r.path),
    },
    expected: {
      journalKeptAtOne: true,
      firstAdditions: null,
      journalKeptAtTwo: true,
      sameSegment: true,
      additionNamesJane: true,
      additionRepeatsJournal: false,
      joined: ['people/Jane-Doe.md'],
      logged: ['people/Jane-Doe.md'],
    },
  })
})

test('ChatContext - a past chat comes in as its card; pinned by hand, it comes in whole once', async () => {
  const { context } = makeContext({
    fetchContext: fetchFake({ today: [FIX.day], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [FIX.pastChat], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1'], changed: false })),
      executeQuery: () => Promise.resolve(ok({ paths: [FIX.pastChat] })),
    },
  })
  await context.seedBaseline()
  const first = await context.firstTurn('When did we decide to launch Atlas?')
  const segment = first.rebuilt!.activityMarkdown!
  const chatPath = 'time/2026/W05/01-26/actions/ai-chats/16-00_Atlas-Launch-Plan.md'
  await context.pin(chatPath)
  const pinned = context.reassemble()
  await context.pin(chatPath)
  const again = context.reassemble()
  assert({
    given: 'a query that returns a saved chat, then the person pinning that chat twice',
    should:
      'ship the card first, then deliver the whole chat once, as an addition, with the card gone from the segment',
    actual: {
      cardSummary: segment.includes('Sky drafted a launch checklist for Atlas.'),
      cardNote: segment.includes('read_chat opens it'),
      cardConversation: segment.includes('escrow timeline'),
      wholeAdded: pinned.additionsMarkdown?.includes('escrow timeline'),
      cardInSegment: pinned.activityMarkdown?.includes('read_chat opens it'),
      pinnedKept: pinned.kept.find((r) => r.path === chatPath)?.pinned,
      addedAgain: again.additionsMarkdown,
    },
    expected: {
      cardSummary: true,
      cardNote: true,
      cardConversation: false,
      wholeAdded: true,
      cardInSegment: false,
      pinnedKept: true,
      addedAgain: null,
    },
  })
})

test('ChatContext.fitForRequest - a refit shrinks the segment and leaves additions alone', async () => {
  const { context } = makeContext({
    maxTokens: 25_000,
    fetchContext: fetchFake({ today: [FIX.day, FIX.journal], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [] as string[], query: 'q1' })),
      evolveQueries: () => Promise.resolve(ok({ queries: ['q1', 'q2'], changed: true })),
      executeQuery: () => Promise.resolve(ok({ paths: [FIX.person] })),
    },
  })
  await context.seedBaseline()
  await context.firstTurn('What is the Atlas rollout checklist?')
  const second = await context.evolveTurn('Who is Jane Doe?', [])
  const fitted = context.fitForRequest(0)
  assert({
    given: 'a segment, an addition delivered on turn two, and a request with room for pins only',
    should: 'drop segment documents, keep the pinned goal, and keep the delivered addition',
    actual: {
      additionDelivered: second.rebuilt!.joined.map((r) => r.path),
      fittedKept: fitted.kept.map((r) => r.path).sort(),
      segmentShrank: (fitted.activityMarkdown ?? '').length < (second.rebuilt!.activityMarkdown ?? '').length,
    },
    expected: {
      additionDelivered: ['people/Jane-Doe.md'],
      fittedKept: ['goals/2026.md', 'people/Jane-Doe.md'],
      segmentShrank: true,
    },
  })
})

test('ChatContext.fitForRequest - the room a refit leaves holds on later turns, until the person chooses another budget', async () => {
  const { context } = makeContext({
    maxTokens: 25_000,
    fetchContext: fetchFake({ today: [FIX.day, FIX.journal], goals: [FIX.goal] }),
    producers: {
      produceInitialQuery: () => Promise.resolve(ok({ paths: [] as string[], query: 'q1' })),
      evolveQueries: (_message: string, queries: string[]) =>
        Promise.resolve(ok({ queries: [...queries, `q${queries.length + 1}`], changed: true })),
      executeQuery: () => Promise.resolve(ok({ paths: [FIX.day, FIX.journal] })),
    },
  })
  await context.seedBaseline()
  const first = await context.firstTurn('What is the Atlas rollout checklist?')
  const fitted = context.fitForRequest(0)
  const second = await context.evolveTurn('What did the journal say about Atlas?', [])
  // A host restates the budget in force when it reopens a chat.
  context.setBudget(25_000)
  const restated = context.reassemble()
  context.setBudget(26_000)
  const third = await context.evolveTurn('And the day file?', [])
  assert({
    given:
      'a refit that dropped the day, a next turn whose search finds it and the journal, the same budget stated again, then another budget',
    should:
      'admit neither while the refit holds, hold through the same budget stated again, and read both once the person chooses another',
    actual: {
      dropped: first.rebuilt!.kept.length - fitted.kept.length,
      readBack: second.rebuilt?.joined.map((r) => r.path),
      additions: second.rebuilt?.additionsMarkdown,
      room: second.rebuilt?.stats?.requestBudget,
      restatedRoom: restated.stats?.requestBudget,
      afterBudget: third.rebuilt?.joined.map((r) => r.path).sort(),
      afterBudgetRoom: third.rebuilt?.stats?.requestBudget,
    },
    expected: {
      dropped: 1,
      readBack: [],
      additions: null,
      room: 0,
      restatedRoom: 0,
      afterBudget: ['time/2026/W04/01-20/journal/10_Morning_Reflection.md', 'time/2026/W05/01-27/day.md'],
      afterBudgetRoom: undefined,
    },
  })
})

test('ChatContext.restore - a resumed session keeps the room its last refit left', async () => {
  const state = (requestBudget?: number): ResumeState => ({
    conversation: [],
    universePaths: ['goals/2026.md', 'time/2026/W05/01-27/day.md'],
    queries: ['q1'],
    lastTurn: 1,
    contextLog: [
      {
        turn: 1,
        queries: ['q1'],
        stats: {
          kept: 1,
          pruned: 1,
          excluded: 0,
          docTokens: 40,
          budget: 25_000,
          ...(requestBudget === undefined ? {} : { requestBudget }),
        },
      },
    ],
  })
  const fitted = makeContext({ maxTokens: 25_000 }).context
  const whole = makeContext({ maxTokens: 25_000 }).context
  const held = await fitted.restore(state(0))
  const free = await whole.restore(state())
  assert({
    given: 'a saved session whose last request left no room beyond its pins, and one that never had to refit',
    should: 'reassemble the first within that room and the second within the person’s budget',
    actual: {
      heldRoom: held.rebuild.stats?.requestBudget,
      heldKept: held.rebuild.kept.map((r) => r.path),
      freeRoom: free.rebuild.stats?.requestBudget,
      freeKept: free.rebuild.kept.map((r) => r.path).sort(),
    },
    expected: {
      heldRoom: 0,
      heldKept: ['goals/2026.md'],
      freeRoom: undefined,
      freeKept: ['goals/2026.md', 'time/2026/W05/01-27/day.md'],
    },
  })
})

test('ChatContext keeps scope and inference boundaries when memory arrives as notebook documents', async () => {
  const { context } = makeContext({
    fetchContext: async (query) =>
      query.includes('ai/memory')
        ? [
            await fixtureDoc(FIX.memory),
            ...['scope: {purposes: [draft]}', 'basis: inferred', 'scope: {unknown: value}', 'through: 2025-01-01'].map(
              (field, index) => ({
                path: abs('ai/memory/restricted-' + index + '.md'),
                doc: Document.fromMarkdown('---\nkind: preference\n' + field + '\n---\n\nScoped instruction.'),
              }),
            ),
          ]
        : [],
  })
  await context.seedBaseline()
  assert({
    given: 'a regular memory together with notes that need scope, date or inference checks',
    should: 'admit only the regular note into the unconditional context',
    actual: context.paths,
    expected: [FIX.memory],
  })
})

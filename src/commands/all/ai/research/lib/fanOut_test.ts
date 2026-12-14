import * as path from 'node:path'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { CommandResult, type CommandService } from '#commands/mod.ts'
import type { DocumentPageFetcher } from '#shared/models/AI/DocumentPages/client.ts'
import { documentPage } from '#shared/models/AI/DocumentPages/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { researchEvidenceTokens } from './budget.ts'
import { type ResearchOutcome, type ResearchRunOptions, runResearch, unreadOf } from './fanOut.ts'
import { queryRoots, RESEARCH_SOURCES, type ResearchSource } from './sources.ts'

// -----------------------------------------------------------------------------
// A synthetic notebook, and one agent script per part
// -----------------------------------------------------------------------------

const BASE = '/mock-notebook'
const PERSON = 'people/j/jane-doe.md'
const MEETING = 'time/2026/W05/01-27/actions/meetings/10-00_Zoom_Jane-Doe_Atlas-Kickoff.md'
const MESSAGE = 'time/2026/W05/01-28/actions/messages/slack_Jane-Doe-to-Atlas-team_Pricing.md'

const DOCS: Record<string, string> = {
  [PERSON]: '---\nname: Jane Doe\ntitle: CFO\norg: Atlas Corp\n---\nJane Doe leads finance at Atlas Corp.\n',
  [MEETING]: '---\nsummary: Atlas kickoff\nwho: Jane Doe\n---\nKickoff with Jane Doe on the Atlas pricing plan.\n',
  // Longer than one agent's share of the evidence allows in a single read.
  [MESSAGE]: `---\nfrom: Jane Doe\nsummary: Pricing\n---\n${'Pricing notes from Jane Doe for the Atlas launch. '.repeat(600)}`,
}
/** What a query on each root matches. */
const MATCHES: Record<string, string[]> = { people: [PERSON], meetings: [MEETING] }

/** Each part's first tool call, if it makes one before reporting. */
const FIRST_CALLS: Record<string, { toolName: string; input: Record<string, unknown> } | undefined> = {
  people: {
    toolName: 'notebook_query',
    input: { graphql: '{ people(where: { nameContains: "Jane Doe" }) { path markdown } }' },
  },
  meetings: {
    toolName: 'notebook_query',
    input: { graphql: '{ meetings(where: { involves: "Jane Doe" }) { path markdown } }' },
  },
  messages: { toolName: 'notebook_read', input: { path: MESSAGE } },
  journal: undefined,
  // Strays into the people part: the query is refused, and the agent reports anyway.
  records: { toolName: 'notebook_query', input: { graphql: '{ people { path markdown } }' } },
}

const REPORTS: Record<string, string> = {
  people: `Jane Doe is Atlas Corp's CFO (${PERSON}).\n\nCoverage: person files.`,
  meetings: `Jane Doe joined the Atlas kickoff (${MEETING}).\n\nCoverage: meetings.`,
  messages: `Jane Doe sent the Atlas pricing notes (${MESSAGE}).\n\nCoverage: messages.`,
  journal: 'The journals do not mention Jane Doe.\n\nCoverage: journals and days.',
  records:
    'No decision, goal or note mentions Jane Doe.\n\nCoverage: decisions, goals, ideas, notes, documents, chats.',
}

const MERGED = `Jane Doe is Atlas Corp's CFO and sent the Atlas pricing notes (${PERSON}).\n\n- Joined the Atlas kickoff (${MEETING}).\n\nCoverage: people, meetings and messages; nothing in journals or records.`

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}

function step(parts: unknown[], unified: 'tool-calls' | 'stop') {
  return {
    // The provider stream is synthetic; the real SDK runs every agent's loop.
    stream: simulateReadableStream<any>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        ...parts,
        { type: 'finish', finishReason: { unified, raw: undefined }, usage: USAGE },
      ],
    }),
  }
}

function written(text: string) {
  return [
    { type: 'text-start', id: 'report' },
    { type: 'text-delta', id: 'report', delta: text },
    { type: 'text-end', id: 'report' },
  ]
}

/** The part an agent's request belongs to, read from its mission. */
function partOf(prompt: unknown[]): ResearchSource {
  const mission = JSON.stringify(prompt.find((message) => (message as { role: string }).role === 'user'))
  const source = RESEARCH_SOURCES.find((s) => mission.includes(`Your part of the notebook: ${s.label}.`))
  if (!source) throw new Error('A request without a part of the notebook')
  return source
}

interface ModelScript {
  /** Agents whose provider call fails. */
  fail?: (source: ResearchSource) => boolean
  /** Agents that search on every step they are given, and report only when the engine closes their turn. */
  busy?: (source: ResearchSource) => boolean
  /** Reports that differ from REPORTS, by part id. */
  reports?: Record<string, string>
  /** The merge call; by default it writes MERGED. */
  merge?: MockLanguageModelV3['doGenerate']
}

/** One model for every agent and the merge, as research runs both on one profile. */
function researchModel({ fail = () => false, busy = () => false, reports = {}, merge }: ModelScript = {}) {
  const turns = new Map<string, number>()
  return new MockLanguageModelV3({
    doStream: async ({ prompt }) => {
      const source = partOf(prompt)
      if (fail(source)) throw new Error(`Synthetic provider outage in ${source.id}`)
      const turn = turns.get(source.id) ?? 0
      turns.set(source.id, turn + 1)
      const report = reports[source.id] ?? REPORTS[source.id]!
      if (busy(source)) {
        if (JSON.stringify(prompt).includes('Do not call any tool now')) return step(written(report), 'stop')
        const graphql = `{ ${source.roots[0]}(where: { recent: "${turn + 1}d" }) { path markdown } }`
        const toolCall = { toolCallId: `${source.id}-${turn + 1}`, toolName: 'notebook_query' }
        return step([{ type: 'tool-call', ...toolCall, input: JSON.stringify({ graphql }) }], 'tool-calls')
      }
      const call = FIRST_CALLS[source.id]
      if (turn === 0 && call) {
        const toolCall = { type: 'tool-call', toolCallId: `${source.id}-1`, ...call, input: JSON.stringify(call.input) }
        return step([toolCall], 'tool-calls')
      }
      return step(written(report), 'stop')
    },
    doGenerate:
      merge ??
      (async () => ({
        content: [{ type: 'text', text: MERGED }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: USAGE,
        warnings: [],
      })),
  })
}

const NULL_STORE = {
  resolveAll: () => [],
  resolve: () => ({ type: 'unresolved', value: null, raw: '' }),
} as unknown as MarkdownStore

/** The run's options over the synthetic notebook, counting what reaches it. */
function fixture(model: MockLanguageModelV3, extra: Partial<ResearchRunOptions> = {}) {
  const executed: string[] = []
  let storeLoads = 0
  const tasks = {
    run: async (_command: string, args: { graphql: string }) => {
      const roots = queryRoots(args.graphql)
      executed.push(...roots)
      return CommandResult.success({
        paths: roots.flatMap((root) => (MATCHES[root] ?? []).map((rel) => path.join(BASE, rel))),
      })
    },
  } as unknown as CommandService
  const fetchPages: DocumentPageFetcher = async (requests) =>
    requests.map(({ path: requested, offset }) => {
      const rel = path.isAbsolute(requested) ? path.relative(BASE, requested) : requested
      const text = DOCS[rel]
      return text === undefined ? { path: rel, error: `No document at ${rel}.` } : documentPage(rel, text, offset)
    })
  const options: ResearchRunOptions = {
    question: 'Who is Jane Doe and how have we worked with her?',
    model: { model, maxRetries: 0 },
    mergeModel: { model, maxRetries: 0 },
    // A fifth each: 1000 tokens of evidence per agent.
    budget: { readingTokens: 5000, inputTokens: 100_000 },
    instructions: ['Standing rule: distinguish facts from inferences.', 'Research rules.'],
    mergeInstructions: 'Merge rules.',
    tools: {
      tasks,
      baseDir: BASE,
      today: new PlainDate('2026-01-27'),
      fetchPages,
      loadStore: async () => {
        storeLoads++
        return NULL_STORE
      },
    },
    ...extra,
  }
  return { options, executed, storeLoads: () => storeLoads }
}

/** The merge's input, as the model received it. */
function mergeInput(model: MockLanguageModelV3): string {
  return JSON.parse(JSON.stringify(model.doGenerateCalls[0]?.prompt ?? []))
    .filter((message: { role: string }) => message.role === 'user')
    .flatMap((message: { content: Array<{ text?: string }> }) => message.content.map((part) => part.text ?? ''))
    .join('')
}

function agentCalls(model: MockLanguageModelV3, id: string) {
  return model.doStreamCalls.filter((call) => partOf(call.prompt).id === id)
}

/** How the merge was told a part's report ended, or null when the merge was not given that part. */
function statusIn(input: string, source: ResearchSource): string | null {
  const statuses = ['complete', 'out of room', 'cut short', 'stopped', 'failed']
  return statuses.find((status) => input.includes(`<report part="${source.label}" status="${status}">\n`)) ?? null
}

function failuresOf(outcome: ResearchOutcome) {
  return 'failures' in outcome ? outcome.failures.map(({ source, message }) => ({ id: source.id, message })) : null
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

test('research searches every part at once into one trace and one store, then merges the reports', async () => {
  const model = researchModel()
  const { options, executed, storeLoads } = fixture(model)
  const outcome = await runResearch(options)
  if (outcome.status !== 'done') throw new Error(`Expected a merged report, got ${JSON.stringify(outcome)}`)
  const input = mergeInput(model)
  const strayed = JSON.stringify(agentCalls(model, 'records')[1]?.prompt)
  assert({
    given: 'five parts, three of which surface documents and one of which strays outside its roots',
    should: 'return the merged report with the union of their sources, loading the notebook store once',
    actual: {
      digest: outcome.digest,
      sources: outcome.sources,
      storeLoads: storeLoads(),
      executed: executed.sort(),
      refused: strayed.includes('people is outside your part of the notebook'),
      failures: outcome.failures,
    },
    expected: {
      digest: MERGED,
      sources: [MEETING, MESSAGE, PERSON].sort(),
      storeLoads: 1,
      executed: ['meetings', 'people'],
      refused: true,
      failures: [],
    },
  })
  assert({
    given: 'the merge call',
    should:
      'read the question and every report under its part and how it ended, with its own system prompt and no tools',
    actual: {
      question: input.startsWith('Research question: Who is Jane Doe and how have we worked with her?'),
      reports: RESEARCH_SOURCES.map((source) => statusIn(input, source)),
      system: model.doGenerateCalls[0]?.prompt[0],
      tools: model.doGenerateCalls[0]?.tools,
    },
    expected: {
      question: true,
      // The messages agent read a document longer than its share.
      reports: ['complete', 'complete', 'out of room', 'complete', 'complete'],
      system: { role: 'system', content: 'Standing rule: distinguish facts from inferences.\n\nMerge rules.' },
      tools: undefined,
    },
  })
  assert({
    given: 'the timing returned with the report',
    should: 'cover every agent request and the merge',
    actual: { calls: outcome.timing.calls, outcome: outcome.timing.outcome },
    expected: { calls: model.doStreamCalls.length + model.doGenerateCalls.length, outcome: 'success' },
  })
})

test('research agents share one prompt prefix, and each reads only its share of the evidence', async () => {
  const model = researchModel()
  const { options } = fixture(model)
  await runResearch(options)
  const firsts = RESEARCH_SOURCES.map((source) => agentCalls(model, source.id)[0]!)
  const prefix = (call: (typeof firsts)[number]) =>
    JSON.stringify({ system: call.prompt.filter((message) => message.role === 'system'), tools: call.tools })
  const read = JSON.stringify(agentCalls(model, 'messages')[1]!.prompt.filter((message) => message.role === 'tool'))
  assert({
    given: "five agents' first requests, and a read of a document longer than one agent's share",
    should: 'send the same instructions and tool definitions, and hold every request to a fifth of the reading budget',
    actual: {
      prefixes: new Set(firsts.map(prefix)).size,
      instructions: firsts[0]!.prompt.filter((message) => message.role === 'system').map((m) => m.content),
      reading: model.doStreamCalls.every((call) => researchEvidenceTokens(call as LanguageModelV4CallOptions) <= 1000),
      shortened: read.includes('Pricing notes from Jane Doe') && read.includes('Research result shortened'),
    },
    expected: {
      prefixes: 1,
      instructions: ['Standing rule: distinguish facts from inferences.', 'Research rules.'],
      reading: true,
      shortened: true,
    },
  })
})

test('one failed agent still yields a merged report that knows the part failed', async () => {
  const model = researchModel({ fail: (source) => source.id === 'messages' })
  const { options } = fixture(model)
  const outcome = await runResearch(options)
  const input = mergeInput(model)
  assert({
    given: "the messages agent's provider fails while the other four report",
    should: 'merge the four reports, mark the failed part for the Coverage line, and name the failure',
    actual: {
      status: outcome.status,
      digest: outcome.status === 'done' ? outcome.digest : null,
      sources: outcome.status === 'done' ? outcome.sources : null,
      failures: failuresOf(outcome),
      marked: input.includes(
        '<report part="messages" status="failed">\nThis part was not searched: its agent failed before it reported (Synthetic provider outage in messages).\n</report>',
      ),
      complete: input.split('status="complete"').length - 1,
    },
    expected: {
      status: 'done',
      digest: MERGED,
      sources: [MEETING, PERSON].sort(),
      failures: [{ id: 'messages', message: 'Synthetic provider outage in messages' }],
      marked: true,
      complete: 4,
    },
  })
})

test('research fails with the first message when every agent fails, without a merge', async () => {
  const model = researchModel({ fail: () => true })
  const { options } = fixture(model)
  const outcome = await runResearch(options)
  assert({
    given: 'every agent failing',
    should: 'fail at the agents with the first part’s message, listing each failure, and never call the merge',
    actual: {
      status: outcome.status,
      stage: 'stage' in outcome ? outcome.stage : null,
      message: 'message' in outcome ? outcome.message : null,
      failures: failuresOf(outcome)?.map((failure) => failure.id),
      merges: model.doGenerateCalls.length,
    },
    expected: {
      status: 'failed',
      stage: 'agents',
      message: 'Synthetic provider outage in people',
      failures: RESEARCH_SOURCES.map((source) => source.id),
      merges: 0,
    },
  })
})

test('the agents search with their model and only the merge writes with its own', async () => {
  const agents = researchModel()
  const merge = researchModel()
  const { options } = fixture(agents, { mergeModel: { model: merge, maxRetries: 0 } })
  const outcome = await runResearch(options)
  assert({
    given: 'one model for the agents and another for the merge, as research runs them at different efforts',
    should: "run every part's agent on the first and send only the merge to the second",
    actual: {
      status: outcome.status,
      partsOnAgents: new Set(agents.doStreamCalls.map((call) => partOf(call.prompt).id)).size,
      mergesOnAgents: agents.doGenerateCalls.length,
      stepsOnMerge: merge.doStreamCalls.length,
      merges: merge.doGenerateCalls.length,
    },
    expected: { status: 'done', partsOnAgents: 5, mergesOnAgents: 0, stepsOnMerge: 0, merges: 1 },
  })
})

test('research fails at the merge when the merge call fails', async () => {
  const model = researchModel({
    merge: async () => {
      throw new Error('Synthetic merge outage')
    },
  })
  const { options } = fixture(model)
  const outcome = await runResearch(options)
  assert({
    given: 'five reports and a merge call that fails',
    should: 'fail at the merge with its message, rather than return any one report as the answer',
    actual: outcome,
    expected: { status: 'failed', stage: 'merge', message: 'Synthetic merge outage', failures: [] },
  })
})

test('research says why when the merge reaches its output limit before writing', async () => {
  const model = researchModel({
    // Thinking is not content: a merge that spends its whole limit on it returns none.
    merge: async () => ({
      content: [],
      finishReason: { unified: 'length', raw: 'MAX_TOKENS' },
      usage: USAGE,
      warnings: [],
    }),
  })
  const { options } = fixture(model)
  const outcome = await runResearch(options)
  assert({
    given: 'five reports and a merge that reaches its output limit with nothing written',
    should: 'fail at the merge, naming the limit and what gets past it',
    actual: outcome,
    expected: {
      status: 'failed',
      stage: 'merge',
      message:
        'The research report was not written: the model reached its output limit before writing any of it, and thinking counts toward that limit. Lower the reasoning effort or raise the model’s output limit, then run the research again.',
      failures: [],
    },
  })
})

test('wrapping up a chat lets the active notebook searches report and merge what they found', async () => {
  const model = researchModel()
  let wrapping = false
  const { options } = fixture(model, {
    shouldWrapUp: () => wrapping,
    onEvent: (event) => {
      if (event.type === 'tool-execution-end') wrapping = true
    },
  })
  const outcome = await runResearch(options)
  const continuations = model.doStreamCalls.filter((call) => call.prompt.some((message) => message.role === 'tool'))
  assert({
    given: 'the parent asks to wrap up while the source readers are working',
    should: 'collect their final reports without more lookups and still merge the results',
    actual: [
      outcome.status,
      continuations.length > 0,
      continuations.every((call) => call.toolChoice?.type === 'none'),
      model.doGenerateCalls.length,
    ],
    expected: ['done', true, true, 1],
  })
})

test('one stop ends every agent and the merge, and returns no report', async () => {
  const controller = new AbortController()
  const signals: AbortSignal[] = []
  const model = new MockLanguageModelV3({
    doStream: async ({ abortSignal }) => {
      signals.push(abortSignal!)
      // Stop once every agent is part-way through its report.
      if (signals.length === RESEARCH_SOURCES.length) setTimeout(() => controller.abort(), 0)
      return {
        stream: new ReadableStream({
          start(stream) {
            stream.enqueue({ type: 'stream-start', warnings: [] })
            stream.enqueue({ type: 'text-start', id: 'report' })
            stream.enqueue({ type: 'text-delta', id: 'report', delta: 'Jane Doe is' })
            abortSignal?.addEventListener('abort', () => stream.error(abortSignal.reason), { once: true })
          },
        }),
      }
    },
  })
  const { options } = fixture(model, { signal: controller.signal })
  const outcome = await runResearch(options)
  assert({
    given: 'a Stop while all five agents are writing',
    should: 'end every provider stream, never start the merge, and pass no stopped turn off as a report',
    actual: {
      outcome,
      agents: signals.length,
      aborted: signals.every((signal) => signal.aborted),
      merges: model.doGenerateCalls.length,
    },
    expected: { outcome: { status: 'stopped' }, agents: RESEARCH_SOURCES.length, aborted: true, merges: 0 },
  })
})

test('a stop during the merge ends the merge and returns no report', async () => {
  const controller = new AbortController()
  let mergeSignal: AbortSignal | undefined
  const model = researchModel({
    merge: ({ abortSignal }) => {
      mergeSignal = abortSignal
      controller.abort()
      return new Promise((_, reject) => {
        if (abortSignal?.aborted) reject(abortSignal.reason)
        abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), { once: true })
      })
    },
  })
  const { options } = fixture(model, { signal: controller.signal })
  const outcome = await runResearch(options)
  assert({
    given: 'five finished reports and a Stop while the merge runs',
    should: 'end the merge call and return stopped',
    actual: { outcome, aborted: mergeSignal?.aborted },
    expected: { outcome: { status: 'stopped' }, aborted: true },
  })
})

test('a part whose reading did not all fit is handed back as unfinished', async () => {
  const model = researchModel()
  const { options } = fixture(model)
  const outcome = await runResearch(options)
  const failed = await runResearch(fixture(researchModel({ fail: (source) => source.id === 'journal' })).options)
  assert({
    given: 'a run whose messages agent read more than its share, and one whose journal agent also failed',
    should: 'name each unfinished part by its id with how it ended, for the caller to ask about again',
    actual: {
      unfinished: outcome.status === 'done' ? outcome.unfinished : null,
      withFailure: failed.status === 'done' ? failed.unfinished : null,
    },
    expected: {
      unfinished: [{ part: 'messages', status: 'out of room' }],
      withFailure: [
        { part: 'messages', status: 'out of room' },
        { part: 'journal', status: 'failed' },
      ],
    },
  })
})

test('research aimed at one part runs that part alone, on the share a part always gets', async () => {
  const model = researchModel()
  const messages = RESEARCH_SOURCES.filter((source) => source.id === 'messages')
  const { options, executed } = fixture(model, { sources: messages })
  const outcome = await runResearch(options)
  const mission = JSON.stringify(agentCalls(model, 'messages')[0]!.prompt.find((message) => message.role === 'user'))
  const input = mergeInput(model)
  assert({
    given: 'a follow-up run that names only the messages part',
    should:
      'run one agent that knows no other part is searched, give it a fifth of the reading as before, and merge its one report',
    actual: {
      status: outcome.status,
      agents: [...new Set(model.doStreamCalls.map((call) => partOf(call.prompt).id))],
      alone: mission.includes('This run searches only your part: no one searches the rest of the notebook'),
      reading: model.doStreamCalls.every((call) => researchEvidenceTokens(call as LanguageModelV4CallOptions) <= 1000),
      reports: RESEARCH_SOURCES.map((source) => statusIn(input, source)),
      sources: outcome.status === 'done' ? outcome.sources : null,
      unfinished: outcome.status === 'done' ? outcome.unfinished : null,
      queries: executed,
    },
    expected: {
      status: 'done',
      agents: ['messages'],
      alone: true,
      reading: true,
      reports: [null, null, 'out of room', null, null],
      sources: [MESSAGE],
      unfinished: [{ part: 'messages', status: 'out of room' }],
      queries: [],
    },
  })
})

test('a report says what its agent was stopped before reading', () => {
  assert({
    given:
      'reports ending with an Unread line that names something, says nothing, is styled, comes twice, or is missing',
    should: 'read the last line, treat nothing as nothing, and tell a missing line from an empty one',
    actual: [
      unreadOf('Answer.\n\nCoverage: meetings.\n\nUnread: the March planning notes with Jane Doe'),
      unreadOf('Answer.\n\nCoverage: meetings.\n\nUnread: nothing'),
      unreadOf('Answer.\n\nCoverage: meetings.\n\n**Unread:** Nothing worth reading was left.'),
      unreadOf('Unread: the first draft\n\nAnswer.\n\n- Unread: `the Atlas pricing thread`'),
      unreadOf('Answer.\n\nCoverage: meetings, nothing left unread.'),
    ],
    expected: ['the March planning notes with Jane Doe', null, null, 'the Atlas pricing thread', undefined],
  })
})

test('an agent that used all its steps is handed back only when it names something left', async () => {
  const model = researchModel({
    busy: (source) => source.id === 'people' || source.id === 'meetings',
    reports: {
      people: `Jane Doe is Atlas Corp's CFO (${PERSON}).\n\nCoverage: person files.\n\nUnread: nothing`,
      meetings: `Jane Doe joined the Atlas kickoff (${MEETING}).\n\nCoverage: January meetings.\n\nUnread: the February meeting notes with Jane Doe`,
    },
  })
  const { options } = fixture(model)
  const outcome = await runResearch(options)
  const input = mergeInput(model)
  assert({
    given: 'two agents that search until the engine closes their turn, one with nothing left and one naming what is',
    should: 'count the first as finished, and hand the second back with its own words for what is left',
    actual: {
      steps: ['people', 'meetings'].map((id) => agentCalls(model, id).length),
      reports: RESEARCH_SOURCES.map((source) => statusIn(input, source)),
      unfinished: outcome.status === 'done' ? outcome.unfinished : null,
    },
    expected: {
      // Six tool steps, then the closing step that writes the report.
      steps: [7, 7],
      reports: ['complete', 'cut short', 'out of room', 'complete', 'complete'],
      unfinished: [
        { part: 'meetings', status: 'cut short', left: 'the February meeting notes with Jane Doe' },
        { part: 'messages', status: 'out of room' },
      ],
    },
  })
})

test('an agent out of reading room is handed back unless it says nothing was left', async () => {
  const report = (unread: string) =>
    `Jane Doe sent the Atlas pricing notes (${MESSAGE}).\n\nCoverage: messages.\n\nUnread: ${unread}`
  const named = await runResearch(
    fixture(researchModel({ reports: { messages: report('the rest of the pricing notes') } })).options,
  )
  const quiet = researchModel({ reports: { messages: report('nothing') } })
  const none = await runResearch(fixture(quiet).options)
  assert({
    given: 'a messages agent whose reading was cut, naming what it could not read and then saying nothing was left',
    should: 'hand the part back with what is left the first time, and count it as finished the second',
    actual: {
      named: named.status === 'done' ? named.unfinished : null,
      none: none.status === 'done' ? none.unfinished : null,
      merged: statusIn(mergeInput(quiet), RESEARCH_SOURCES[2]!),
    },
    expected: {
      named: [{ part: 'messages', status: 'out of room', left: 'the rest of the pricing notes' }],
      none: [],
      merged: 'complete',
    },
  })
})

import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { jsonSchema, simulateReadableStream, wrapLanguageModel } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import { assert, test } from '#test'
import { researchBudget, researchBudgetMiddleware, researchEvidenceTokens, researchInputTokens } from './budget.ts'

test('research fits the parent reading budget to its own model window', () => {
  assert({
    given: 'default, closed, small-parent and small-model budgets',
    should: 'preserve the parent constraint and leave room for instructions and output',
    actual: [
      researchBudget().readingTokens,
      researchBudget(0).readingTokens,
      researchBudget(25_000, 1_000_000).readingTokens,
      researchBudget(300_000, 131_072).readingTokens,
    ],
    expected: [300_000, 0, 25_000, 50_000],
  })
})

test('research refuses an oversized mission or tool schema before calling the provider', async () => {
  const middleware = researchBudgetMiddleware(1000)
  const cases: LanguageModelV4CallOptions[] = [
    {
      prompt: [
        { role: 'system', content: 'Standing rules' },
        { role: 'user', content: [{ type: 'text', text: 'x'.repeat(8000) }] },
      ],
    },
    {
      prompt: [{ role: 'system', content: 'Standing rules' }],
      tools: [{ type: 'function', name: 'probe', description: 'x'.repeat(8000), inputSchema: { type: 'object' } }],
    },
  ]
  let rejected = 0
  for (const params of cases) {
    try {
      await middleware.transformParams!({ type: 'stream', params, model: {} as never })
    } catch (error) {
      if ((error as Error).message.includes('exceed the context budget')) rejected++
    }
  }
  assert({
    given: 'a mission or tool definitions that cannot fit even with no tool results',
    should: 'reject locally without dropping instructions',
    actual: rejected,
    expected: 2,
  })
})

function step(parts: unknown[], unified: 'tool-calls' | 'stop') {
  return {
    // The provider stream is intentionally synthetic; the real SDK runs the loop.
    stream: simulateReadableStream<any>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        ...parts,
        {
          type: 'finish',
          finishReason: { unified, raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ],
    }),
  }
}

/** The tool messages of a request, as the provider would receive them. */
function evidence(call: { prompt: LanguageModelV4CallOptions['prompt'] }) {
  return call.prompt.filter((message) => message.role === 'tool')
}

test('research bounds every accumulated SDK request while preserving the mission and tool exchanges', async () => {
  const model = new MockLanguageModelV3({
    doStream: [
      step(
        [{ type: 'tool-call', toolCallId: 'c1', toolName: 'notebook_read', input: '{"path":"first.md"}' }],
        'tool-calls',
      ),
      step(
        [{ type: 'tool-call', toolCallId: 'c2', toolName: 'notebook_read', input: '{"path":"second.md"}' }],
        'tool-calls',
      ),
      step(
        [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'Found the demo decision.' },
          { type: 'text-end', id: 't' },
        ],
        'stop',
      ),
    ],
  })
  const engine = new ChatEngine({
    model: { model: wrapLanguageModel({ model, middleware: researchBudgetMiddleware(4000, 3500) }) },
    approvalHandler: async () => ({ approved: false, reason: 'Read-only research' }),
  })
  engine.appendUserMessage('Find the Atlas demo decision.')
  const result = await engine.runTurn({
    instructions: ['Standing rule: distinguish facts from inferences.'],
    tools: {
      notebook_read: {
        inputSchema: jsonSchema<{ path: string }>({
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        }),
        execute: async ({ path }: { path: string }) => ({
          path,
          markdown: path === 'first.md' ? 'First evidence. '.repeat(200_000) : 'Recent evidence. '.repeat(750),
        }),
      },
    },
    toolApproval: {},
  })
  const calls = model.doStreamCalls
  const final = JSON.stringify(calls.at(-1)?.prompt)
  assert({
    given: 'one huge result followed by another result in a real SDK tool loop',
    should:
      'bound every request, keep the first evidence, withhold what arrives when the reading is full, preserve call/result pairs and disclose the shortening',
    actual: {
      reply: result.text,
      calls: calls.length,
      bounded: calls.every((call) => researchInputTokens(call as LanguageModelV4CallOptions) <= 4000),
      reading: calls.every((call) => researchEvidenceTokens(call as LanguageModelV4CallOptions) <= 3500),
      instructions: final.includes('Standing rule: distinguish facts from inferences.'),
      mission: final.includes('Find the Atlas demo decision.'),
      first: final.includes('First evidence. First evidence. '),
      recent: final.includes('Recent evidence. '),
      shortened: final.includes('Research result shortened'),
      withheld: final.includes('Research result not shown'),
      ids: calls
        .at(-1)
        ?.prompt.filter((message) => message.role === 'tool')
        .flatMap((message) =>
          message.content.filter((part) => part.type === 'tool-result').map((part) => part.toolCallId),
        ),
      retained: JSON.stringify(engine.snapshotMessages()).includes('First evidence. '.repeat(200_000)),
    },
    expected: {
      reply: 'Found the demo decision.',
      calls: 3,
      bounded: true,
      reading: true,
      instructions: true,
      mission: true,
      first: true,
      recent: false,
      shortened: true,
      withheld: true,
      ids: ['c1', 'c2'],
      retained: true,
    },
  })
})

/** An agent's request after `count` reads: the mission, then one call and its result per read. */
function conversation(
  count: number,
  textOf: (read: number) => string,
  {
    mission = 'Find the Atlas demo decision.',
    inputOf = () => 'x',
  }: { mission?: string; inputOf?: (read: number) => string } = {},
): LanguageModelV4CallOptions {
  const prompt: LanguageModelV4CallOptions['prompt'] = [
    { role: 'system', content: 'Standing rules' },
    { role: 'user', content: [{ type: 'text', text: mission }] },
  ]
  for (let read = 1; read <= count; read++) {
    const call = { toolCallId: `c${read}`, toolName: 'notebook_read' }
    prompt.push(
      { role: 'assistant', content: [{ type: 'tool-call', ...call, input: { path: inputOf(read) } }] },
      { role: 'tool', content: [{ type: 'tool-result', ...call, output: { type: 'text', value: textOf(read) } }] },
    )
  }
  return { prompt }
}

type Middleware = ReturnType<typeof researchBudgetMiddleware>

async function sentBy(middleware: Middleware, params: LanguageModelV4CallOptions) {
  return (await middleware.transformParams!({
    type: 'stream',
    params,
    model: {} as never,
  })) as LanguageModelV4CallOptions
}

/** How each result of a request went out. */
function shapes(request: LanguageModelV4CallOptions): string[] {
  return evidence(request).map((message) => {
    const text = JSON.stringify(message)
    if (text.includes('Research result not shown')) return 'withheld'
    return text.includes('Research result shortened') ? 'shortened' : 'whole'
  })
}

test('research never changes a result it has already sent', async () => {
  const middleware = researchBudgetMiddleware(100_000, 3000)
  // Each read returns about 1,100 tokens of evidence, so the third passes the reading budget.
  const read = (n: number) => `Evidence ${n}. `.repeat(366)
  const requests: LanguageModelV4CallOptions[] = []
  for (let reads = 1; reads <= 5; reads++) requests.push(await sentBy(middleware, conversation(reads, read)))
  assert({
    given: 'five steps of one agent, each adding a read, with room for less than three of them',
    should:
      'send each step as the step before it plus what is new, cutting the read that passes the budget and withholding the ones after it',
    actual: {
      appendOnly: requests.every(
        (request, i) =>
          i === 0 ||
          JSON.stringify(request.prompt.slice(0, requests[i - 1]!.prompt.length)) ===
            JSON.stringify(requests[i - 1]!.prompt),
      ),
      shapes: shapes(requests.at(-1)!),
      reading: requests.every((request) => researchEvidenceTokens(request) <= 3000),
      filled: researchEvidenceTokens(requests.at(-1)!) > 2900,
    },
    expected: {
      appendOnly: true,
      shapes: ['whole', 'whole', 'shortened', 'withheld', 'withheld'],
      reading: true,
      filled: true,
    },
  })
})

test('research agents that share a budget keep their own results under the same call id', async () => {
  const middleware = researchBudgetMiddleware(100_000, 1000)
  const long = (n: number) => `Meeting notes ${n}. `.repeat(400)
  const short = () => 'Journal entry about the Atlas launch.'
  const meetings = { mission: 'Your part of the notebook: meetings.' }
  const journal = { mission: 'Your part of the notebook: journals.' }
  const first = await sentBy(middleware, conversation(1, long, meetings))
  const other = await sentBy(middleware, conversation(1, short, journal))
  const again = await sentBy(middleware, conversation(2, long, meetings))
  assert({
    given: 'two agents on one budget whose first calls carry the same id, one result long and one short',
    should: "cut only the long one, and repeat that cut on the same agent's next step",
    actual: {
      first: shapes(first),
      other: shapes(other),
      otherText: JSON.stringify(evidence(other)).includes(short()),
      again: shapes(again),
      unchanged: JSON.stringify(evidence(again)[0]) === JSON.stringify(evidence(first)[0]),
    },
    expected: {
      first: ['shortened'],
      other: ['whole'],
      otherText: true,
      again: ['shortened', 'withheld'],
      unchanged: true,
    },
  })
})

test('research cuts an earlier result only when the request would not fit the model at all', async () => {
  const middleware = researchBudgetMiddleware(2000, 1500)
  const read = (n: number) => (n === 1 ? 'Evidence one. '.repeat(380) : 'Short.')
  // The second call's own arguments, not its result, take the request past the model's limit.
  const inputOf = (n: number) => (n === 2 ? 'q'.repeat(2400) : 'x')
  const requests: LanguageModelV4CallOptions[] = []
  for (let reads = 1; reads <= 3; reads++)
    requests.push(await sentBy(middleware, conversation(reads, read, { inputOf })))
  assert({
    given: 'a result sent whole, then a call whose arguments alone push the request past the model limit',
    should: 'cut the earlier result once so the request can be sent, and keep that cut on the step after',
    actual: {
      shapes: requests.map(shapes),
      bounded: requests.every((request) => researchInputTokens(request) <= 2000),
      kept: JSON.stringify(evidence(requests[2]!)[0]) === JSON.stringify(evidence(requests[1]!)[0]),
    },
    expected: {
      shapes: [['whole'], ['shortened', 'whole'], ['shortened', 'whole', 'whole']],
      bounded: true,
      kept: true,
    },
  })
})

test('research hears when an agent could not read all it found', async () => {
  const read = (n: number) => `Evidence ${n}. `.repeat(366)
  const heard: number[] = []
  let reads = 0
  const middleware = researchBudgetMiddleware(100_000, 3000, () => heard.push(reads))
  for (reads = 1; reads <= 4; reads++) await sentBy(middleware, conversation(reads, read))
  assert({
    given: 'four steps of one agent, the third of which passes the reading budget',
    should: 'stay quiet while everything fits, and say so on every step from the one that cut a result',
    actual: heard,
    expected: [3, 4],
  })
})

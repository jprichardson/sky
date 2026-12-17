import { APICallError, jsonSchema, simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import { assert, test } from '#test'
import ChatEngine, {
  type ApprovalDecision,
  type ChatEngineEvent,
  type ModelInvocation,
  type ModelInvoker,
  timeStampLine,
  TurnError,
} from './mod.ts'
import { ResearchTracker } from './research.ts'
import { NOTEBOOK_ADDITION } from './workingContext.ts'

// ---------------------------------------------------------------------------
// Scripted fakes
// ---------------------------------------------------------------------------

/**
 * Plays back one ModelInvocation per call and snapshots what each call saw.
 * The cache-tail providerOptions annotation is stripped from the snapshot —
 * it is prompt-cache transport, not conversation content.
 */
function scriptedInvoker(responses: ModelInvocation[]) {
  const calls: Array<{ messages: unknown[] }> = []
  const invokeModel: ModelInvoker = (args) => {
    const snapshot = JSON.parse(JSON.stringify(args.messages)) as Array<Record<string, unknown>>
    calls.push({ messages: snapshot.map(({ providerOptions: _, ...rest }) => rest) })
    const next = responses[calls.length - 1]
    if (!next) throw new Error(`scripted invoker exhausted after ${responses.length} responses`)
    return Promise.resolve(next)
  }
  return { invokeModel, calls }
}

/** Plays back one ApprovalDecision per ask and records what was asked. */
function scriptedApprover(decisions: ApprovalDecision[]) {
  const asked: Array<{ toolName: string; input: unknown }> = []
  const approvalHandler = (toolCall: { toolName: string; input: unknown }) => {
    asked.push(toolCall)
    const next = decisions[asked.length - 1]
    if (!next) throw new Error(`scripted approver exhausted after ${decisions.length} decisions`)
    return Promise.resolve(next)
  }
  return { approvalHandler, asked }
}

const APPROVE: ApprovalDecision = { approved: true, reason: 'User approved' }
const DECLINE: ApprovalDecision = { approved: false, reason: 'User declined. Do not request this tool again.' }

function textResult(text: string, extra: Partial<ModelInvocation> = {}): ModelInvocation {
  return { text, content: [], steps: [], responseMessages: [], ...extra }
}

function approvalRequest(approvalId: string, toolCallId: string, toolName: string, input: unknown) {
  return { type: 'tool-approval-request', approvalId, toolCall: { toolCallId, toolName, input } }
}

function toolResult(toolName: string, toolCallId: string, input: unknown, output: unknown) {
  return { toolName, toolCallId, input, output }
}

const TURN_OPTS = { instructions: ['system prompt', 'context prompt'], tools: {}, toolApproval: {} }

function makeEngine(responses: ModelInvocation[], decisions: ApprovalDecision[] = []) {
  const { invokeModel, calls } = scriptedInvoker(responses)
  const { approvalHandler, asked } = scriptedApprover(decisions)
  const engine = new ChatEngine({
    // The scripted invoker never touches the model config.
    model: {} as ConstructorParameters<typeof ChatEngine>[0]['model'],
    approvalHandler,
    invokeModel,
  })
  return { engine, calls, asked }
}

// ---------------------------------------------------------------------------
// Plain turns
// ---------------------------------------------------------------------------

test('ChatEngine.runTurn', async () => {
  const { engine, calls } = makeEngine([
    textResult('hello there', {
      steps: [
        {
          toolResults: [
            toolResult('web_search', 'tc1', { query: 'atlas news' }, [{ url: 'https://a' }, { url: 'https://b' }]),
          ],
        },
      ],
    }),
  ])
  engine.appendUserMessage('hi')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a turn where the model searched and answered',
    should: 'return the text, the source URLs, and one ok tool record',
    actual: {
      text: result.text,
      sourceUrls: result.sourceUrls,
      toolRecords: result.toolRecords,
      exhausted: result.approvalRoundsExhausted,
      firstCallMessages: calls[0].messages,
    },
    expected: {
      text: 'hello there',
      sourceUrls: ['https://a', 'https://b'],
      toolRecords: [
        {
          tool: 'web_search',
          input: 'atlas news',
          outcome: 'ok',
          tokens: estimateTokens(JSON.stringify([{ url: 'https://a' }, { url: 'https://b' }])),
        },
      ],
      exhausted: false,
      firstCallMessages: [{ role: 'user', content: 'hi' }],
    },
  })
})

test('ChatEngine.appendUserMessage - merge rule', async () => {
  const { engine, calls } = makeEngine([textResult('ok')])
  engine.appendUserMessage('first part')
  engine.appendUserMessage('second part')
  await engine.runTurn(TURN_OPTS)

  assert({
    given: 'two user messages appended with no assistant reply between',
    should: 'merge them into a single alternating-role message',
    actual: calls[0].messages,
    expected: [{ role: 'user', content: 'first part\n\nsecond part' }],
  })
})

test('ChatEngine.seedConversation', async () => {
  const { engine, calls } = makeEngine([textResult('ok')])
  engine.seedConversation([
    { role: 'user', content: 'earlier question' },
    { role: 'assistant', content: 'earlier answer' },
  ])
  engine.appendUserMessage('follow-up')
  await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a resumed conversation seeded before the next turn',
    should: 'replay the history ahead of the new message',
    actual: calls[0].messages.map((m) => (m as { role: string }).role),
    expected: ['user', 'assistant', 'user'],
  })
})

// ---------------------------------------------------------------------------
// Turn stamps
// ---------------------------------------------------------------------------

test('timeStampLine', () => {
  assert({
    given: 'a normal-hours notebook datetime',
    should: 'render a stamp carrying the weekday',
    actual: timeStampLine('2026-08-15 14:32'),
    expected: '[Time: 2026-08-15 Sat 14:32]',
  })
  assert({
    given: 'an extended-hours datetime crossing a month boundary',
    should: 'weekday the notebook date and append the de-extended wall-clock equivalent',
    actual: timeStampLine('2026-08-31 25:30'),
    expected: '[Time: 2026-08-31 Mon 25:30 notebook - wall clock 2026-09-01 01:30]',
  })
  assert({
    given: 'a datetime that does not parse as a date',
    should: 'pass it through without a weekday rather than throw',
    actual: timeStampLine('sometime later'),
    expected: '[Time: sometime later]',
  })
})

test('ChatEngine.appendUserMessage - stamps prefix the model-facing message, per merged chunk', async () => {
  const { engine, calls } = makeEngine([textResult('ok')])
  engine.appendUserMessage('first part', '2026-08-15 14:32')
  engine.appendUserMessage('second part', '2026-08-15 14:40')
  await engine.runTurn(TURN_OPTS)

  assert({
    given: 'two stamped user messages merged into one turn',
    should: 'keep each chunk behind its own time stamp',
    actual: calls[0].messages,
    expected: [
      {
        role: 'user',
        content: '[Time: 2026-08-15 Sat 14:32]\nfirst part\n\n[Time: 2026-08-15 Sat 14:40]\nsecond part',
      },
    ],
  })
})

test('ChatEngine.seedConversation - restamps user messages only', async () => {
  const { engine, calls } = makeEngine([textResult('ok')])
  engine.seedConversation([
    { role: 'user', content: 'earlier question', when: '2026-08-14 09:05' },
    { role: 'assistant', content: 'earlier answer', when: '2026-08-14 09:06' },
    { role: 'user', content: 'pre-stamp question' },
  ])
  engine.appendUserMessage('follow-up', '2026-08-15 14:32')
  await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a resumed conversation with stamped and pre-stamp messages',
    should: 'prefix stamped user messages, never assistant ones',
    actual: calls[0].messages,
    expected: [
      { role: 'user', content: '[Time: 2026-08-14 Fri 09:05]\nearlier question' },
      { role: 'assistant', content: 'earlier answer' },
      { role: 'user', content: 'pre-stamp question\n\n[Time: 2026-08-15 Sat 14:32]\nfollow-up' },
    ],
  })
})

// ---------------------------------------------------------------------------
// Approval rounds
// ---------------------------------------------------------------------------

test('ChatEngine.runTurn - approved tool recorded once', async () => {
  const executed = toolResult('slack_post', 'tc1', { message: 'hello team' }, { success: true })
  const { engine, calls, asked } = makeEngine(
    [
      textResult('', {
        content: [approvalRequest('ap1', 'tc1', 'slack_post', { message: 'hello team' })],
        responseMessages: [{ role: 'assistant', content: 'requesting approval' }],
      }),
      // The approved call executes at the start of the continuation and can
      // surface in steps, content parts, AND tool response messages — the
      // engine must record it exactly once.
      textResult('posted!', {
        steps: [{ toolResults: [executed] }],
        content: [{ type: 'tool-result', ...executed }],
        responseMessages: [{ role: 'tool', content: [{ type: 'tool-result', ...executed }] }],
      }),
    ],
    [APPROVE],
  )
  engine.appendUserMessage('post it')
  const result = await engine.runTurn(TURN_OPTS)

  const approvalMessage = (calls[1].messages as Array<{ role: string; content: unknown }>).find(
    (m) => m.role === 'tool',
  )
  assert({
    given: 'an approved tool call surfacing in all three result shapes',
    should: 'send the approval back and record the execution exactly once',
    actual: {
      asked,
      approvalMessage,
      toolRecords: result.toolRecords,
      text: result.text,
    },
    expected: {
      asked: [{ toolName: 'slack_post', input: { message: 'hello team' } }],
      approvalMessage: {
        role: 'tool',
        content: [{ type: 'tool-approval-response', approvalId: 'ap1', approved: true, reason: 'User approved' }],
      },
      toolRecords: [
        {
          tool: 'slack_post',
          input: 'hello team',
          outcome: 'ok',
          tokens: estimateTokens(JSON.stringify({ success: true })),
        },
      ],
      text: 'posted!',
    },
  })
})

test('ChatEngine.runTurn - denial excludes the echoed result', async () => {
  const { engine, asked } = makeEngine(
    [
      textResult('', {
        content: [approvalRequest('ap1', 'tc1', 'slack_post', { message: 'hello' })],
        responseMessages: [],
      }),
      // The SDK echoes a result part for the denied call id — it must not
      // be double-recorded as an execution.
      textResult('understood, not posting', {
        content: [{ type: 'tool-result', toolName: 'slack_post', toolCallId: 'tc1', output: { success: false } }],
      }),
    ],
    [DECLINE],
  )
  engine.appendUserMessage('post it')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a denied tool whose call id echoes back as a result part',
    should: 'record only the denial',
    actual: { asked: asked.length, toolRecords: result.toolRecords },
    expected: {
      asked: 1,
      toolRecords: [{ tool: 'slack_post', input: 'hello', outcome: 'denied' }],
    },
  })
})

test('ChatEngine.runTurn - repeat requests auto-denied', async () => {
  const { engine, calls, asked } = makeEngine(
    [
      textResult('', {
        content: [
          approvalRequest('ap1', 'tc1', 'slack_post', { message: 'one' }),
          approvalRequest('ap2', 'tc2', 'slack_post', { message: 'two' }),
        ],
        responseMessages: [],
      }),
      textResult('moving on'),
    ],
    [DECLINE],
  )
  engine.appendUserMessage('post twice')
  const result = await engine.runTurn(TURN_OPTS)

  const approvalMessage = (calls[1].messages as Array<{ role: string; content: unknown }>).find(
    (m) => m.role === 'tool',
  )
  assert({
    given: 'a second request for a tool already denied this turn',
    should: 'auto-deny it without consulting the handler again',
    actual: {
      asked: asked.length,
      responses: (approvalMessage?.content as Array<{ approved: boolean; reason?: string }>).map((a) => a.reason),
      toolRecords: result.toolRecords.map((t) => ({ tool: t.tool, input: t.input, outcome: t.outcome })),
    },
    expected: {
      asked: 1,
      responses: [
        'User declined. Do not request this tool again.',
        'User already denied slack_post this turn. Do not request it again this turn.',
      ],
      toolRecords: [
        { tool: 'slack_post', input: 'one', outcome: 'denied' },
        { tool: 'slack_post', input: 'two', outcome: 'denied' },
      ],
    },
  })
})

test('ChatEngine.runTurn - sources survive approval rounds', async () => {
  const { engine } = makeEngine(
    [
      textResult('', {
        content: [approvalRequest('ap1', 'tc2', 'slack_post', { message: 'summary' })],
        steps: [{ toolResults: [toolResult('web_search', 'tc1', { query: 'q' }, [{ url: 'https://round-one' }])] }],
        responseMessages: [],
      }),
      textResult('done', {
        steps: [{ toolResults: [toolResult('web_search', 'tc3', { query: 'q2' }, [{ url: 'https://round-two' }])] }],
      }),
    ],
    [APPROVE],
  )
  engine.appendUserMessage('search then post')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'web searches in the approval round and in the continuation',
    should: 'collect source URLs and tool records from every round',
    actual: {
      sourceUrls: result.sourceUrls,
      searches: result.toolRecords.filter((t) => t.tool === 'web_search').length,
    },
    expected: {
      sourceUrls: ['https://round-one', 'https://round-two'],
      searches: 2,
    },
  })
})

test('ChatEngine.runTurn - approval rounds capped', async () => {
  const requesting = () =>
    textResult('', {
      content: [approvalRequest('ap', 'tc', 'slack_post', { message: 'again' })],
      responseMessages: [],
    })
  const { engine, calls, asked } = makeEngine(
    [requesting(), requesting(), requesting(), requesting()],
    [APPROVE, APPROVE, APPROVE],
  )
  engine.appendUserMessage('loop forever')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a model that requests approval on every continuation',
    should: 'stop after the round cap and report the cutoff',
    actual: { exhausted: result.approvalRoundsExhausted, invocations: calls.length, asked: asked.length },
    expected: { exhausted: true, invocations: 4, asked: 3 },
  })
})

// ---------------------------------------------------------------------------
// Failed turns
// ---------------------------------------------------------------------------

test('ChatEngine.runTurn - stream error throws a clamped TurnError with the tool trail', async () => {
  const { engine } = makeEngine([
    {
      ...textResult(''),
      steps: [
        {
          toolResults: [toolResult('notebook_tool', 'tc1', { query: 'atlas' }, { success: false, error: 'too long' })],
        },
      ],
      error: new Error('x'.repeat(50_000)),
    },
  ])
  engine.appendUserMessage('hi')

  let thrown: unknown
  try {
    await engine.runTurn(TURN_OPTS)
  } catch (err) {
    thrown = err
  }

  const turnError = thrown as TurnError
  assert({
    given: 'an invocation whose stream surfaced a mid-flight error after a tool ran',
    should: "throw a clamped TurnError carrying the failing round's tool records",
    actual: {
      name: turnError.name,
      clamped: turnError.message.length <= 2000,
      records: turnError.toolRecords,
    },
    expected: {
      name: 'TurnError',
      clamped: true,
      records: [
        {
          tool: 'notebook_tool',
          input: 'atlas',
          outcome: 'error',
          tokens: estimateTokens(JSON.stringify({ success: false, error: 'too long' })),
        },
      ],
    },
  })
})

test('ChatEngine.runTurn - an API answer with no body is named, not echoed as its status text', async () => {
  // The edge in front of the API answering 400 and saying nothing: the SDK's message is just "Bad Request".
  const invokeModel: ModelInvoker = () =>
    Promise.reject(
      new APICallError({
        message: 'Bad Request',
        url: 'https://api.anthropic.com/v1/messages',
        requestBodyValues: {},
        statusCode: 400,
        responseBody: '',
      }),
    )
  const engine = new ChatEngine({
    model: {} as ConstructorParameters<typeof ChatEngine>[0]['model'],
    approvalHandler: () => Promise.resolve(APPROVE),
    invokeModel,
  })
  engine.appendUserMessage('hi')
  let thrown: unknown
  try {
    await engine.runTurn(TURN_OPTS)
  } catch (err) {
    thrown = err
  }
  assert({
    given: 'an invocation rejected with a bodiless 400',
    should: 'throw a TurnError that names the provider and the status and says to try again',
    actual: { failed: thrown instanceof TurnError, message: (thrown as Error).message },
    expected: {
      failed: true,
      message: 'Anthropic API error (400): no reason given. Try again.',
    },
  })
})

test('ChatEngine.runTurn - a rejected invocation wraps, keeps its message, rolls back', async () => {
  const calls: Array<{ messages: unknown[] }> = []
  let invocations = 0
  const invokeModel: ModelInvoker = (args) => {
    const snapshot = JSON.parse(JSON.stringify(args.messages)) as Array<Record<string, unknown>>
    calls.push({ messages: snapshot.map(({ providerOptions: _, ...rest }) => rest) })
    invocations++
    if (invocations === 1) return Promise.reject(new Error('overloaded'))
    return Promise.resolve(textResult('recovered'))
  }
  const engine = new ChatEngine({
    model: {} as ConstructorParameters<typeof ChatEngine>[0]['model'],
    approvalHandler: () => Promise.resolve(APPROVE),
    invokeModel,
  })
  engine.appendUserMessage('hi')

  let thrown: unknown
  try {
    await engine.runTurn(TURN_OPTS)
  } catch (err) {
    thrown = err
  }

  engine.appendUserMessage('retry')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'an invocation that rejects outright (zero steps completed)',
    should: 'wrap in TurnError preserving the cause message, and start the next turn clean',
    actual: {
      failed: thrown instanceof TurnError,
      message: (thrown as Error).message,
      recovered: result.text,
      nextTurnMessages: calls[1].messages,
    },
    expected: {
      failed: true,
      message: 'overloaded',
      recovered: 'recovered',
      nextTurnMessages: [{ role: 'user', content: 'hi\n\nretry' }],
    },
  })
})

test('ChatEngine.runTurn - approval-round failure rolls the history back', async () => {
  const { engine, calls } = makeEngine(
    [
      textResult('', {
        content: [approvalRequest('ap1', 'tc1', 'poster', { message: 'hello' })],
        responseMessages: [
          {
            role: 'assistant',
            content: [{ type: 'tool-call', toolCallId: 'tc1', toolName: 'poster', input: { message: 'hello' } }],
          },
        ],
      }),
      { ...textResult(''), error: new Error('validation failed') },
      textResult('recovered'),
    ],
    [APPROVE],
  )
  engine.appendUserMessage('post it')

  let thrown: unknown
  try {
    await engine.runTurn(TURN_OPTS)
  } catch (err) {
    thrown = err
  }

  engine.appendUserMessage('retry')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a continuation that dies after the approval round already pushed tool_use + approvals',
    should: 'roll history back to the user message so the next turn starts clean',
    actual: {
      failed: thrown instanceof TurnError,
      recovered: result.text,
      nextTurnMessages: calls[2].messages,
    },
    expected: {
      failed: true,
      recovered: 'recovered',
      nextTurnMessages: [{ role: 'user', content: 'post it\n\nretry' }],
    },
  })
})

// ---------------------------------------------------------------------------
// The streamed reply
// ---------------------------------------------------------------------------

/**
 * Streams scripted pieces through the engine's sink before resolving,
 * one script per round — the SDK's chunk callbacks, minus the model.
 * This reaches the real accumulation path: the text the engine returns is
 * whatever these pieces became, never the response object's own text.
 */
function streamingInvoker(rounds: Array<{ pieces: string[]; response: ModelInvocation }>) {
  let round = 0
  const invokeModel: ModelInvoker = (args) => {
    const next = rounds[round++]
    if (!next) throw new Error(`streaming invoker exhausted after ${rounds.length} rounds`)
    for (const piece of next.pieces) args.sink.write(piece)
    return Promise.resolve(next.response)
  }
  return invokeModel
}

function engineWithInvoker(invokeModel: ModelInvoker, decisions: ApprovalDecision[] = []) {
  const seen: ChatEngineEvent[] = []
  const { approvalHandler } = scriptedApprover(decisions)
  const engine = new ChatEngine({
    model: {} as ConstructorParameters<typeof ChatEngine>[0]['model'],
    approvalHandler,
    invokeModel,
    onEvent: (event) => seen.push(event),
  })
  return { engine, seen }
}

const deltas = (events: ChatEngineEvent[]) => events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : []))

test('ChatEngine.runTurn - the reply is exactly what streamed', async () => {
  const { engine, seen } = engineWithInvoker(
    streamingInvoker([
      { pieces: ['Focus on ', 'the demo ', 'script.'], response: textResult('not the reply: the sink is') },
    ]),
  )
  engine.appendUserMessage('what should I focus on?')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a turn whose model streamed three pieces',
    should: 'hand each to the host in arrival order',
    actual: deltas(seen),
    expected: ['Focus on ', 'the demo ', 'script.'],
  })

  assert({
    given: 'the same turn',
    should: "return the streamed text as the reply, not the response object's text",
    actual: result.text,
    expected: 'Focus on the demo script.',
  })
})

test('ChatEngine.runTurn - a model path that streams nothing still delivers its text as a delta', async () => {
  const { invokeModel } = scriptedInvoker([textResult('hello there')])
  const { engine, seen } = engineWithInvoker(invokeModel)
  engine.appendUserMessage('hi')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a round whose invoker wrote nothing to the sink',
    should: 'emit the whole text as one delta and return it — hosts never need a fallback',
    actual: { deltas: deltas(seen), text: result.text },
    expected: { deltas: ['hello there'], text: 'hello there' },
  })
})

test('ChatEngine.runTurn - text across approval rounds is one reply, paragraph-separated', async () => {
  const { engine, seen } = engineWithInvoker(
    streamingInvoker([
      {
        pieces: ["I'll post that now."],
        response: textResult('', { content: [approvalRequest('ap1', 'tc1', 'slack_post', { message: 'hello team' })] }),
      },
      { pieces: ['Posted.'], response: textResult('') },
    ]),
    [APPROVE],
  )
  engine.appendUserMessage('post that for me')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'text before the approval prompt and text after it',
    should: 'save both as one reply with a paragraph break — what the host showed',
    actual: result.text,
    expected: "I'll post that now.\n\nPosted.",
  })

  assert({
    given: 'the same turn',
    should: 'have streamed exactly that, separator included',
    actual: deltas(seen).join(''),
    expected: result.text,
  })
})

test('ChatEngine.runTurn - a step boundary breaks the paragraph only when text follows', async () => {
  const invokeModel: ModelInvoker = (args) => {
    args.sink.write('Let me check.')
    args.sink.stepEnd()
    args.sink.write('Nothing new.')
    args.sink.stepEnd()
    return Promise.resolve(textResult(''))
  }
  const { engine } = engineWithInvoker(invokeModel)
  engine.appendUserMessage('anything new?')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'text on both sides of a step boundary, and a trailing boundary with nothing after it',
    should: 'separate the two paragraphs and end cleanly — no dangling separator',
    actual: result.text,
    expected: 'Let me check.\n\nNothing new.',
  })
})

test('ChatEngine.runTurn - turn-complete arrives last', async () => {
  const { engine, seen } = engineWithInvoker(
    streamingInvoker([{ pieces: ['Atlas ', 'ships Friday.'], response: textResult('') }]),
  )
  engine.appendUserMessage('when does atlas ship?')
  await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a turn that streamed text',
    should: 'close the stream with turn-complete so a host can end its rendering on it',
    actual: seen.map((e) => e.type),
    expected: ['text-delta', 'text-delta', 'turn-complete'],
  })
})

test('ChatEngine.runTurn - a failed turn emits no terminal event', async () => {
  const { engine, seen } = engineWithInvoker(() => Promise.reject(new Error('overloaded')))
  engine.appendUserMessage('hi')

  let threw: unknown
  try {
    await engine.runTurn(TURN_OPTS)
  } catch (err) {
    threw = err
  }

  assert({
    given: 'a turn whose model call failed',
    should: 'throw TurnError and emit no turn-complete',
    actual: {
      isTurnError: threw instanceof TurnError,
      complete: seen.filter((e) => e.type === 'turn-complete').length,
    },
    expected: { isTurnError: true, complete: 0 },
  })
})

test('ChatEngine.runTurn - an inline-approved call (request+response pair) starts no approval round', async () => {
  const { engine, calls, asked } = makeEngine([
    textResult('edited it', {
      content: [
        approvalRequest('ap1', 'tc1', 'google_agent', { mission: 'edit', file: 'f1' }),
        { type: 'tool-approval-response', approvalId: 'ap1', approved: true },
      ],
      steps: [
        { toolResults: [toolResult('google_agent', 'tc1', { mission: 'edit', file: 'f1' }, { report: 'done' })] },
      ],
    }),
  ])
  engine.appendUserMessage('edit the doc')
  const result = await engine.runTurn(TURN_OPTS)

  assert({
    given: 'a turn whose only approval request was answered inline by the toolApproval policy',
    should: 'finish in one invocation, ask the handler nothing, and record the executed call',
    actual: {
      text: result.text,
      invocations: calls.length,
      asked: asked.length,
      tools: result.toolRecords.map((r) => ({ tool: r.tool, outcome: r.outcome })),
    },
    expected: {
      text: 'edited it',
      invocations: 1,
      asked: 0,
      tools: [{ tool: 'google_agent', outcome: 'ok' }],
    },
  })
})

// ---------------------------------------------------------------------------
// The real streaming path (SDK loop over a mock model)
// ---------------------------------------------------------------------------

const MOCK_USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}

/** One model step as the SDK's provider stream: the parts, then a finish. */
function mockStep(parts: unknown[], unified: 'tool-calls' | 'stop' | 'error') {
  return {
    // deno-lint-ignore no-explicit-any
    stream: simulateReadableStream<any>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        ...parts,
        { type: 'finish', finishReason: { unified, raw: undefined }, usage: MOCK_USAGE },
      ],
    }),
  }
}

test('queued instructions yield after the current tool and preserve its result', async () => {
  let queued = false
  let writes = 0
  const model = new MockLanguageModelV3({
    doStream: [
      mockStep([{ type: 'tool-call', toolCallId: 'one-write', toolName: 'save_example', input: '{}' }], 'tool-calls'),
      mockStep(
        [
          { type: 'text-start', id: 'closing' },
          { type: 'text-delta', id: 'closing', delta: 'Saved the example. Reading your instruction next.' },
          { type: 'text-end', id: 'closing' },
        ],
        'stop',
      ),
      mockStep([{ type: 'tool-call', toolCallId: 'next-write', toolName: 'save_example', input: '{}' }], 'tool-calls'),
      mockStep(
        [
          { type: 'text-start', id: 'finished' },
          { type: 'text-delta', id: 'finished', delta: 'The next request is saved.' },
          { type: 'text-end', id: 'finished' },
        ],
        'stop',
      ),
    ],
  })
  const engine = new ChatEngine({
    model: { model },
    approvalHandler: async () => ({ approved: true, reason: 'Synthetic task.' }),
  })
  engine.appendUserMessage('Save the example files.')
  const result = await engine.runTurn({
    ...TURN_OPTS,
    shouldYield: () => queued,
    tools: {
      save_example: {
        inputSchema: jsonSchema({ type: 'object', properties: {} }),
        execute: async () => {
          writes++
          queued = true
          return { saved: true }
        },
      },
    },
  })
  assert({
    given: 'an instruction queued during a tool',
    should: 'complete the tool once, disable further calls, and keep its evidence',
    actual: [
      writes,
      model.doStreamCalls[1]?.toolChoice,
      JSON.stringify(model.doStreamCalls[1]?.prompt).includes('Do not make further tool calls'),
      JSON.stringify(engine.snapshotMessages()).includes('one-write'),
      result.stopped ?? false,
    ],
    expected: [1, { type: 'none' }, true, true, false],
  })
  queued = false
  engine.appendUserMessage('Save the next example.')
  await engine.runTurn({
    ...TURN_OPTS,
    shouldYield: () => queued,
    tools: {
      save_example: {
        inputSchema: jsonSchema({ type: 'object', properties: {} }),
        execute: async () => {
          writes++
          return { saved: true }
        },
      },
    },
  })
  assert({
    given: 'the next user request after a yielded response',
    should: 'execute tools again without carrying the previous response’s closing instruction',
    actual: [
      writes,
      model.doStreamCalls[2]?.toolChoice?.type === 'none',
      JSON.stringify(model.doStreamCalls[2]?.prompt).includes('Do not make further tool calls'),
    ],
    expected: [2, false, false],
  })
})

test('the SDK executes the exact host-reviewed input after an edited approval', async () => {
  const executed: unknown[] = []
  const model = new MockLanguageModelV3({
    doStream: [
      mockStep(
        [{ type: 'tool-call', toolCallId: 'calendar-edit', toolName: 'schedule', input: '{"send":"original-draft"}' }],
        'tool-calls',
      ),
      mockStep(
        [
          { type: 'text-start', id: 'done' },
          { type: 'text-delta', id: 'done', delta: 'Created.' },
          { type: 'text-end', id: 'done' },
        ],
        'stop',
      ),
    ],
  })
  const engine = new ChatEngine({
    model: { model },
    approvalHandler: async () => ({
      approved: true,
      reason: 'User reviewed an edit.',
      input: { send: 'reviewed-draft' },
    }),
  })
  engine.appendUserMessage('Schedule the meeting.')
  await engine.runTurn({
    instructions: ['Test'],
    toolApproval: { schedule: 'user-approval' },
    tools: {
      schedule: {
        inputSchema: jsonSchema({ type: 'object', properties: { send: { type: 'string' } }, required: ['send'] }),
        execute: async (input: unknown) => {
          executed.push(input)
          return 'Created.'
        },
      },
    },
  })
  assert({
    given: 'a human edit after the model prepared its tool arguments',
    should: 'execute only the reviewed arguments and retain them in model history',
    actual: [
      executed,
      JSON.stringify(model.doStreamCalls[1].prompt).includes('reviewed-draft'),
      JSON.stringify(model.doStreamCalls[1].prompt).includes('original-draft'),
    ],
    expected: [[{ send: 'reviewed-draft' }], true, false],
  })
})

test('the streaming path re-tails the cache breakpoint on every tool step', async () => {
  const model = new MockLanguageModelV3({
    doStream: [
      mockStep([{ type: 'tool-call', toolCallId: 'c1', toolName: 'probe', input: '{}' }], 'tool-calls'),
      mockStep(
        [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'done' },
          { type: 'text-end', id: 't' },
        ],
        'stop',
      ),
    ],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: () => Promise.resolve(DECLINE) })
  engine.appendUserMessage('call the probe')
  const tools = {
    probe: {
      description: 'Answers ok.',
      inputSchema: jsonSchema<Record<string, never>>({ type: 'object', properties: {} }),
      execute: () => Promise.resolve('ok'),
    },
  }
  const result = await engine.runTurn({ instructions: ['system prompt'], tools, toolApproval: {} })

  // Which non-system messages of a call carried the breakpoint, in order.
  // deno-lint-ignore no-explicit-any
  const marks = (prompt: any[]) =>
    prompt.filter((m) => m.role !== 'system').map((m) => m.providerOptions?.anthropic?.cacheControl !== undefined)
  assert({
    given: 'a turn whose first step called a tool',
    should: "finish with the second step's text",
    actual: result.text,
    expected: 'done',
  })
  assert({
    given: 'the first model call of the turn',
    should: 'mark only the user message',
    actual: marks(model.doStreamCalls[0].prompt),
    expected: [true],
  })
  assert({
    given: 'the second model call, after the tool ran',
    should: 'move the mark to the tool result that closes step one',
    actual: marks(model.doStreamCalls[1].prompt),
    expected: [false, false, true],
  })
})

test('The SDK tool loop emits live lifecycle events for a tool without command output', async () => {
  const events: ChatEngineEvent[] = []
  const model = new MockLanguageModelV3({
    doStream: [
      mockStep(
        [
          { type: 'tool-input-start', id: 'quiet-one', toolName: 'quiet' },
          { type: 'tool-input-delta', id: 'quiet-one', delta: '{"message":"Ready."}' },
          { type: 'tool-input-end', id: 'quiet-one' },
          { type: 'tool-call', toolCallId: 'quiet-one', toolName: 'quiet', input: '{"message":"Ready."}' },
        ],
        'tool-calls',
      ),
      mockStep(
        [
          { type: 'text-start', id: 'text' },
          { type: 'text-delta', id: 'text', delta: 'Done.' },
          { type: 'text-end', id: 'text' },
        ],
        'stop',
      ),
    ],
  })
  const engine = new ChatEngine({
    model: { model },
    onEvent: (event) => events.push(event),
    approvalHandler: async () => DECLINE,
  })
  engine.appendUserMessage('Use the quiet tool.')
  await engine.runTurn({
    instructions: ['system'],
    toolApproval: {},
    tools: {
      quiet: {
        inputSchema: jsonSchema({ type: 'object', properties: { message: { type: 'string' } }, required: ['message'] }),
        execute: async () => {
          assert({
            given: 'the tool is just beginning execution',
            should: 'already have announced its prepared input',
            actual: events.some((event) => event.type === 'tool-execution-start' && event.phase === 'running'),
            expected: true,
          })
          return { success: true, text: 'Ready.' }
        },
      },
    },
  })
  const lifecycle = events.filter(
    (event) => event.type === 'tool-execution-start' || event.type === 'tool-execution-end',
  )
  assert({
    given: 'the actual SDK loop with streaming tool arguments',
    should: 'announce preparation, execution, and completion in order with a stable ID',
    actual: lifecycle.map((event) => [event.type, event.toolCallId, 'phase' in event ? event.phase : event.output]),
    expected: [
      ['tool-execution-start', 'quiet-one', 'preparing'],
      ['tool-execution-start', 'quiet-one', 'running'],
      ['tool-execution-end', 'quiet-one', { success: true, text: 'Ready.' }],
    ],
  })
})

test('Provider-run tools get live progress without a local execute function', async () => {
  const events: ChatEngineEvent[] = []
  const model = new MockLanguageModelV3({
    doStream: mockStep(
      [
        { type: 'tool-input-start', id: 'hosted-one', toolName: 'hosted_lookup', providerExecuted: true },
        {
          type: 'tool-call',
          toolCallId: 'hosted-one',
          toolName: 'hosted_lookup',
          input: '{"query":"sample"}',
          providerExecuted: true,
        },
        { type: 'tool-result', toolCallId: 'hosted-one', toolName: 'hosted_lookup', result: { found: true } },
        { type: 'text-start', id: 'answer' },
        { type: 'text-delta', id: 'answer', delta: 'Found it.' },
        { type: 'text-end', id: 'answer' },
      ],
      'stop',
    ),
  })
  const engine = new ChatEngine({
    model: { model },
    onEvent: (event) => events.push(event),
    approvalHandler: async () => DECLINE,
  })
  engine.appendUserMessage('Look up the sample.')
  await engine.runTurn({
    instructions: ['system'],
    toolApproval: {},
    tools: {
      hosted_lookup: { type: 'provider', id: 'sample.lookup', args: {}, inputSchema: jsonSchema({ type: 'object' }) },
    },
  })
  assert({
    given: 'a tool executed by the provider',
    should: 'show preparation, execution, and the provider result in order',
    actual: events
      .filter((event) => event.type === 'tool-execution-start' || event.type === 'tool-execution-end')
      .map((event) => ('phase' in event ? event.phase : event.output)),
    expected: ['preparing', 'running', { found: true }],
  })
})

test('An interrupted argument stream stops its tool indicator before the turn fails', async () => {
  const events: ChatEngineEvent[] = []
  const model = new MockLanguageModelV3({
    doStream: mockStep(
      [
        { type: 'tool-input-start', id: 'incomplete', toolName: 'future_tool' },
        { type: 'error', error: new Error('Test stream disconnected') },
      ],
      'error',
    ),
  })
  const engine = new ChatEngine({
    model: { model },
    onEvent: (event) => events.push(event),
    approvalHandler: async () => DECLINE,
  })
  engine.appendUserMessage('Read the sample.')
  let failed = false
  try {
    await engine.runTurn({ instructions: ['system'], tools: {}, toolApproval: {} })
  } catch {
    failed = true
  }
  const end = events.find((event) => event.type === 'tool-execution-end')
  assert({
    given: 'a model stream that fails while preparing tool inputs',
    should: 'end the tool activity and propagate the failed turn',
    actual: [failed, end?.toolCallId, Boolean(end?.error)],
    expected: [true, 'incomplete', true],
  })
})

test('a turn sums the usage its invocations report, approval rounds included', async () => {
  const usage = (input: number, cacheRead: number, output: number) => ({
    inputTokens: input + cacheRead,
    inputTokenDetails: { noCacheTokens: input, cacheReadTokens: cacheRead, cacheWriteTokens: 0 },
    outputTokens: output,
    outputTokenDetails: { textTokens: output, reasoningTokens: 0 },
    totalTokens: input + cacheRead + output,
  })
  const { invokeModel } = scriptedInvoker([
    {
      ...textResult(''),
      content: [approvalRequest('a1', 'c1', 'slack_cli_post-self', { text: 'hi' })],
      usage: usage(100, 2000, 40),
    },
    { ...textResult('posted'), usage: usage(2, 2600, 12) },
  ])
  const { engine } = makeEngine([], [APPROVE])
  const scripted = new ChatEngine({
    model: {} as ConstructorParameters<typeof ChatEngine>[0]['model'],
    approvalHandler: () => Promise.resolve(APPROVE),
    invokeModel,
  })
  void engine
  scripted.appendUserMessage('post hi')
  const result = await scripted.runTurn(TURN_OPTS)
  assert({
    given: 'two invocations, one before the approval and one after',
    should: 'add their counts into the turn',
    actual: result.usage,
    expected: { input: 102, cacheRead: 4600, cacheWrite: 0, output: 52 },
  })
})

test('a turn whose invoker reports no usage shows zero, not nothing', async () => {
  const { engine } = makeEngine([textResult('hello')])
  engine.appendUserMessage('hi')
  const result = await engine.runTurn(TURN_OPTS)
  assert({
    given: 'a scripted invoker without usage',
    should: 'report zero counts',
    actual: result.usage,
    expected: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  })
})

// ---------------------------------------------------------------------------
// The closing step — a turn the engine ends says so
// ---------------------------------------------------------------------------

function textStep(text: string) {
  return mockStep(
    [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: text },
      { type: 'text-end', id: 't' },
    ],
    'stop',
  )
}

function probeCall(id: string, input: string) {
  return mockStep([{ type: 'tool-call', toolCallId: id, toolName: 'probe', input }], 'tool-calls')
}

function probeTool(answer = 'ok') {
  let ran = 0
  return {
    ran: () => ran,
    tools: {
      probe: {
        description: 'Probes.',
        inputSchema: jsonSchema<{ n?: number }>({ type: 'object', properties: { n: { type: 'number' } } }),
        execute: () => {
          ran++
          return Promise.resolve(answer)
        },
      },
    },
  }
}

function searchStep(n: number) {
  return mockStep(
    [{ type: 'tool-call', toolCallId: `search-${n}`, toolName: 'web_search', input: JSON.stringify({ n }) }],
    'tool-calls',
  )
}

function searchTool(output: (n: number) => unknown) {
  return {
    web_search: {
      inputSchema: jsonSchema<{ n: number }>({ type: 'object', properties: { n: { type: 'number' } } }),
      execute: async ({ n }: { n: number }) => output(n),
    },
  }
}

test('productive research keeps going across repeated checkpoints past the default cap', async () => {
  const model = new MockLanguageModelV3({
    doStream: [
      ...Array.from({ length: 52 }, (_, index) => searchStep(index)),
      textStep('The evidence supports Atlas.'),
    ],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: async () => DECLINE })
  engine.appendUserMessage('Check the sources for Atlas.')
  const result = await engine.runTurn({ ...TURN_OPTS, tools: searchTool((n) => [{ url: `https://example.com/${n}` }]) })
  const prompt = model.doStreamCalls.at(-1)!.prompt
  assert({
    given: '52 rounds that surface distinct sources',
    should: 'reassess the need for calls every ten rounds and let the model finish on its own',
    actual: {
      text: result.text,
      sources: result.sourceUrls.length,
      cut: result.cutShort,
      checkpoints: prompt.filter((m) => JSON.stringify(m).includes('Reassess the latest research')).length,
      warned: JSON.stringify(prompt).includes('5 more tool rounds'),
      savedInstructions: JSON.stringify(engine.snapshotMessages()).includes('[Sky]'),
    },
    expected: {
      text: 'The evidence supports Atlas.',
      sources: 52,
      cut: undefined,
      checkpoints: 5,
      warned: false,
      savedInstructions: false,
    },
  })
})

test('searches that change the query without surfacing new evidence close with a full answer', async () => {
  const model = new MockLanguageModelV3({
    doStream: [
      ...Array.from({ length: 11 }, (_, index) => searchStep(index)),
      textStep('Only the pilot was verified.'),
    ],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: async () => DECLINE })
  engine.appendUserMessage('Verify the Atlas timeline.')
  const result = await engine.runTurn({
    ...TURN_OPTS,
    tools: searchTool((n) =>
      n % 3 === 1
        ? []
        : n % 3 === 2
          ? { success: false, error: `Failed request ${n}` }
          : [0, 1].map((i) => ({ url: `https://example.com/${(i + n) % 2}`, snippet: `Query ${n}` })),
    ),
  })
  const last = model.doStreamCalls.at(-1)!
  assert({
    given: 'rephrased queries, reordered repeated results, failures and empty searches',
    should: 'recognize a stall independently of input repetition and keep the evidence for synthesis',
    actual: [
      result.text,
      result.cutShort,
      last.toolChoice?.type,
      JSON.stringify(last.prompt.at(-1)).includes('most complete answer'),
      last.prompt.filter((m) => m.role === 'tool').length,
    ],
    expected: ['Only the pilot was verified.', 'stalled', 'none', true, 11],
  })
})

test('wrap up skips new tools even if the provider was already generating the next call', async () => {
  const research = new ResearchTracker()
  let step = 0
  let ran = 0
  const model = new MockLanguageModelV3({
    doStream: async () => {
      if (step === 3) research.wrapUp(research.snapshot!.id)
      return step === 4 ? textStep('Atlas has three confirmed reports.') : searchStep(step++)
    },
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: async () => DECLINE })
  engine.appendUserMessage('Find the Atlas reports.')
  const result = await engine.runTurn({
    ...TURN_OPTS,
    research,
    tools: searchTool(() => [{ url: `https://example.com/${++ran}` }]),
  })
  const last = model.doStreamCalls.at(-1)!
  assert({
    given: 'the person requests an answer during generation of a fourth lookup',
    should: 'skip that lookup and answer with the first three without a stop or limit notice',
    actual: [
      ran,
      result.text,
      result.stopped,
      result.cutShort,
      last.toolChoice?.type,
      JSON.stringify(last.prompt).includes('Skipped because'),
    ],
    expected: [3, 'Atlas has three confirmed reports.', undefined, undefined, 'none', true],
  })
})

test('a long search gets one advance warning and can answer before the cap', async () => {
  const model = new MockLanguageModelV3({
    doStream: [
      ...Array.from({ length: 36 }, (_, n) => probeCall(`probe-${n}`, JSON.stringify({ n }))),
      textStep('Atlas is ready.'),
      textStep('The same evidence applies.'),
    ],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: async () => DECLINE })
  const probe = probeTool()
  const options = { ...TURN_OPTS, tools: probe.tools }
  engine.appendUserMessage('Check the Atlas milestones.')
  const result = await engine.runTurn(options)
  engine.appendUserMessage('Does that cover the demo?')
  await engine.runTurn(options)
  const warnings = model.doStreamCalls.map(
    (call) => call.prompt.filter((message) => JSON.stringify(message).includes('5 more tool rounds')).length,
  )
  assert({
    given: 'a model that needs one more lookup after the advance warning and then answers on its own',
    should: 'warn once with five rounds left, allow that lookup and keep the next turn free of the warning',
    actual: {
      warnings: warnings.slice(34),
      ran: probe.ran(),
      text: result.text,
      cut: result.cutShort,
      persisted: JSON.stringify(engine.snapshotMessages()).includes('5 more tool rounds'),
    },
    expected: { warnings: [0, 1, 1, 0], ran: 36, text: 'Atlas is ready.', cut: undefined, persisted: false },
  })
})

test('a turn cut at the step cap gets a closing step, and its text is the reply', async () => {
  const answer = 'Choose Atlas based on both reports.\n\nThe budget is confirmed. The launch date is still open.'
  const model = new MockLanguageModelV3({
    doStream: [probeCall('c1', '{"n":1}'), probeCall('c2', '{"n":2}'), textStep(answer)],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: () => Promise.resolve(DECLINE), maxSteps: 2 })
  engine.appendUserMessage('Compare the reports and recommend a project.')
  const probe = probeTool()
  const result = await engine.runTurn({ instructions: ['system prompt'], tools: probe.tools, toolApproval: {} })

  const closingCall = model.doStreamCalls[2]
  // deno-lint-ignore no-explicit-any
  const prompt = closingCall.prompt as any[]
  const last = prompt.at(-1)
  const lastText = Array.isArray(last?.content) ? String(last.content[0]?.text ?? '') : String(last?.content ?? '')
  assert({
    given: 'a two-step cap and a model still calling tools after its second step',
    should: 'reserve a text-only step for the full answer, with both results and no status-only instruction',
    expected: {
      text: answer,
      cutShort: 'steps',
      stepLimit: 2,
      calls: 3,
      ran: 2,
      lastRole: 'user',
      lastOpens: '[Sky] This turn has used its 2 tool steps.',
      systems: 1,
      toolsDefined: 1,
      choice: 'none',
      evidence: 2,
      synthesis: true,
      statusOnly: false,
      noticesInHistory: false,
    },
    actual: {
      text: result.text,
      cutShort: result.cutShort,
      stepLimit: result.stepLimit,
      calls: model.doStreamCalls.length,
      ran: probe.ran(),
      lastRole: last?.role,
      lastOpens: lastText.split(' Do not call')[0],
      systems: prompt.filter((m) => m.role === 'system').length,
      toolsDefined: closingCall.tools?.length,
      choice: closingCall.toolChoice?.type,
      evidence: prompt.filter((m) => m.role === 'tool').length,
      synthesis: ['most complete answer', 'each part', 'cite the sources', 'material gaps'].every((s) =>
        lastText.includes(s),
      ),
      statusOnly: lastText.includes('few short lines'),
      noticesInHistory: JSON.stringify(engine.snapshotMessages()).includes('[Sky]'),
    },
  })
})

test('a closing step that calls tools anyway still ends with the engine saying the turn was cut', async () => {
  const model = new MockLanguageModelV3({
    doStream: [probeCall('c1', '{"n":1}'), probeCall('c2', '{"n":2}')],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: () => Promise.resolve(DECLINE), maxSteps: 1 })
  engine.appendUserMessage('probe')
  const probe = probeTool()
  const result = await engine.runTurn({ instructions: ['system prompt'], tools: probe.tools, toolApproval: {} })

  assert({
    given: 'a one-step cap and a model that ignores the closing instruction and calls a tool again',
    should: 'stop after the closing step and write the fixed closing line, so the cut is never silent',
    expected: {
      text: 'This turn stopped at its tool-step limit before finishing. Say "continue" to carry on.',
      cutShort: 'steps',
      calls: 2,
      ran: 1,
    },
    actual: { text: result.text, cutShort: result.cutShort, calls: model.doStreamCalls.length, ran: probe.ran() },
  })
})

test('a model repeating one call is refused, then closed out', async () => {
  const same = '{"n":1}'
  const model = new MockLanguageModelV3({
    doStream: [
      probeCall('c1', same),
      probeCall('c2', same),
      probeCall('c3', same),
      probeCall('c4', same),
      probeCall('c5', same),
      textStep('The probe keeps answering the same; I stopped. Nothing else was done.'),
    ],
  })
  const engine = new ChatEngine({ model: { model }, approvalHandler: () => Promise.resolve(DECLINE), maxSteps: 10 })
  engine.appendUserMessage('keep probing')
  const probe = probeTool()
  const result = await engine.runTurn({ instructions: ['system prompt'], tools: probe.tools, toolApproval: {} })

  const promptOf = (i: number) => JSON.stringify(model.doStreamCalls[i]?.prompt ?? [])
  assert({
    given: 'five identical probe calls in a row, under a cap of ten',
    should:
      'run two, refuse three, then close the turn on the sixth call with tools still defined, flagged as repetition',
    expected: {
      ran: 2,
      calls: 6,
      cutShort: 'repetition',
      text: 'The probe keeps answering the same; I stopped. Nothing else was done.',
      secondSawNote: true,
      thirdSawRefusal: true,
      outcomes: ['ok', 'ok', 'error', 'error', 'error'],
      closingToldWhy: true,
      toolsDefinedAtClosing: 1,
      choice: 'none',
    },
    actual: {
      ran: probe.ran(),
      calls: model.doStreamCalls.length,
      cutShort: result.cutShort,
      text: result.text,
      secondSawNote: promptOf(2).includes('nothing has changed since'),
      thirdSawRefusal: promptOf(3).includes('Error: refused'),
      outcomes: result.toolRecords.map((record) => record.outcome),
      closingToldWhy: promptOf(5).includes('refused three times'),
      toolsDefinedAtClosing: model.doStreamCalls[5]?.tools?.length,
      choice: model.doStreamCalls[5]?.toolChoice?.type,
    },
  })
})

test('a turn the model finishes on its own is not marked as cut', async () => {
  const model = new MockLanguageModelV3({ doStream: [probeCall('c1', '{"n":1}'), textStep('done')] })
  const engine = new ChatEngine({ model: { model }, approvalHandler: () => Promise.resolve(DECLINE) })
  engine.appendUserMessage('probe once')
  const result = await engine.runTurn({ instructions: ['system prompt'], tools: probeTool().tools, toolApproval: {} })
  assert({
    given: 'a turn that ends with the model writing',
    should: 'carry no cut flag and no closing instruction',
    expected: { cutShort: undefined, hasKey: false, systems: 1 },
    actual: {
      cutShort: result.cutShort,
      hasKey: 'cutShort' in result,
      // deno-lint-ignore no-explicit-any
      systems: (model.doStreamCalls[1].prompt as any[]).filter((m) => m.role === 'system').length,
    },
  })
})

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

const DRAFTS_V1 = 'Current drafts: [{"draftId":"atlas-note","draftRevision":1}]'
const noted = (data: string) => `[Reference data]\n\n${data}`
const textOf = (message: unknown) => String((message as { content: unknown }).content)

test('ChatEngine.appendReferenceData - the data goes ahead of the words it arrived with, and stays there', async () => {
  const { engine, calls } = makeEngine([
    textResult('Shorter now.', { responseMessages: [{ role: 'assistant', content: 'Shorter now.' }] }),
    textResult('You are welcome.'),
  ])
  const before = engine.referenceData
  engine.appendUserMessage('Shorten the Atlas note.', '2026-08-15 14:32')
  engine.appendReferenceData(DRAFTS_V1, noted(DRAFTS_V1))
  await engine.runTurn(TURN_OPTS)
  engine.appendUserMessage('Thanks.')
  await engine.runTurn(TURN_OPTS)

  assert({
    given: 'reference data sent with one message, then a message with nothing new to say',
    should:
      'place it ahead of the person’s words once, keep that message as it was sent, and report the copy it carries',
    actual: [
      before,
      calls[0].messages,
      JSON.stringify(calls[1].messages[0]) === JSON.stringify(calls[0].messages[0]),
      textOf(calls[1].messages.at(-1)),
      engine.referenceData,
    ],
    expected: [
      undefined,
      [
        {
          role: 'user',
          content: `${noted(DRAFTS_V1)}\n\n[Time: 2026-08-15 Sat 14:32]\nShorten the Atlas note.`,
        },
      ],
      true,
      'Thanks.',
      DRAFTS_V1,
    ],
  })
})

test('ChatEngine.appendReferenceData - retrieved documents stay first and attached files stay last', async () => {
  const documents = `${NOTEBOOK_ADDITION}\n\n# Atlas roadmap\nThe demo ships in March.\n`
  const withDocuments = makeEngine([textResult('ok')])
  withDocuments.engine.appendContextMessage(documents, ['/notebook/projects/Atlas/Roadmap.md'])
  withDocuments.engine.appendUserMessage('What changed?')
  withDocuments.engine.appendReferenceData(DRAFTS_V1, noted(DRAFTS_V1))
  await withDocuments.engine.runTurn(TURN_OPTS)
  const sent = textOf(withDocuments.calls[0].messages[0])

  const withFile = makeEngine([textResult('ok')])
  withFile.engine.appendUserMessage('See the chart.', undefined, [
    { type: 'image', image: 'aGk=', mediaType: 'image/png' },
  ])
  withFile.engine.appendReferenceData(DRAFTS_V1, noted(DRAFTS_V1))
  await withFile.engine.runTurn(TURN_OPTS)
  const parts = (withFile.calls[0].messages[0] as { content: Array<{ type: string; text?: string }> }).content

  const first = makeEngine([textResult('ok')])
  first.engine.appendReferenceData(DRAFTS_V1, noted(DRAFTS_V1))
  first.engine.appendUserMessage('Start here.')
  await first.engine.runTurn(TURN_OPTS)

  assert({
    given:
      'reference data for a message that also carries retrieved documents, one with a file, and one not yet appended',
    should:
      'keep the documents’ text exactly where the working context finds it, put the data before the words, and leave files after them',
    actual: [
      sent,
      // The working context still recognises the documents by their exact leading text.
      withDocuments.engine.workingContext.snapshot(withDocuments.engine.snapshotMessages()).sources.length,
      parts.map((part) => part.text ?? part.type),
      textOf(first.calls[0].messages[0]),
    ],
    expected: [
      `${documents}\n\n${noted(DRAFTS_V1)}\n\nWhat changed?`,
      1,
      [noted(DRAFTS_V1), 'See the chart.', 'image'],
      `${noted(DRAFTS_V1)}\n\nStart here.`,
    ],
  })
})

test('ChatEngine.referenceData - a restored history answers for the copy it holds', async () => {
  const { engine } = makeEngine([textResult('ok')])
  engine.appendUserMessage('Shorten the Atlas note.')
  engine.appendReferenceData(DRAFTS_V1, noted(DRAFTS_V1))
  await engine.runTurn(TURN_OPTS)
  const restored = makeEngine([]).engine
  restored.seedConversation([], engine.snapshotMessages())
  const fromTranscript = makeEngine([]).engine
  fromTranscript.seedConversation([{ role: 'user', content: 'Shorten the Atlas note.' }])

  assert({
    given: 'a conversation restored from its saved history, and one rebuilt from the transcript alone',
    should: 'know the copy the saved history carries, and know of none where the transcript holds only the words',
    actual: [restored.referenceData, fromTranscript.referenceData],
    expected: [DRAFTS_V1, undefined],
  })
})

/** A reply step; `metadata` is what the provider reports with its finish. */
function reportingStep(text: string, metadata?: Record<string, Record<string, unknown>>) {
  return {
    stream: simulateReadableStream<any>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
        { type: 'text-end', id: 't' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: MOCK_USAGE,
          ...(metadata ? { providerMetadata: metadata } : {}),
        },
      ],
    }),
  }
}

/** One turn on a stand-in model for `provider`: Claude's clearing option and OpenAI's markers, as its request carried them. */
async function firstRequest(provider: string, contextWindow?: number) {
  let call:
    | { providerOptions?: unknown; prompt: Array<{ role: string; providerOptions?: Record<string, unknown> }> }
    | undefined
  const engine = new ChatEngine({
    model: {
      model: new MockLanguageModelV3({
        provider,
        doStream: async (options) => {
          call = options as typeof call
          return reportingStep('Done.')
        },
      }),
      contextWindow,
      maxOutputTokens: 200,
    },
    approvalHandler: async () => ({ approved: false, reason: '' }),
    cacheKey: 'thread-1',
  })
  engine.appendUserMessage('What is on the Atlas roadmap?')
  await engine.runTurn({
    instructions: ['Base prompt.', 'Atlas notes.', 'Standing rule.'],
    tools: {},
    toolApproval: {},
  })
  const systems = call!.prompt.filter((message) => message.role === 'system')
  return {
    clearing: (call!.providerOptions as { anthropic?: { contextManagement?: unknown } } | undefined)?.anthropic
      ?.contextManagement,
    marked: systems.map(
      (message) =>
        (message.providerOptions?.['openai'] as { promptCacheBreakpoint?: unknown } | undefined)
          ?.promptCacheBreakpoint ?? null,
    ),
  }
}

test('OpenAI’s own requests mark the system prompt for its cache, and no other provider’s do', async () => {
  assert({
    given: 'one turn each on OpenAI, on an OpenAI-compatible host, and on Claude',
    should: 'mark OpenAI’s three system segments with its explicit cache marker, and leave the others alone',
    actual: [
      (await firstRequest('openai.responses', 1_050_000)).marked,
      (await firstRequest('cerebras.chat', 131_072)).marked,
      (await firstRequest('anthropic.messages', 1_000_000)).marked,
    ],
    expected: [
      [{ mode: 'explicit' }, { mode: 'explicit' }, { mode: 'explicit' }],
      [null, null, null],
      [null, null, null],
    ],
  })
})

test('Claude is asked to clear old tool results itself, scaled to its window', async () => {
  const clearing = (trigger: number, keep: number, clearAtLeast: number) => ({
    edits: [
      {
        type: 'clear_tool_uses_20250919',
        trigger: { type: 'input_tokens', value: trigger },
        keep: { type: 'tool_uses', value: keep },
        clearAtLeast: { type: 'input_tokens', value: clearAtLeast },
      },
    ],
  })
  assert({
    given: 'one turn on Claude with a 1M window, with 200K, with no window known, and one on OpenAI',
    should:
      'clear at 70% of the window when that frees 15%, keeping the newest 20 or 10, and ask nothing without a window or of another provider',
    actual: [
      (await firstRequest('anthropic.messages', 1_000_000)).clearing,
      (await firstRequest('anthropic.messages', 200_000)).clearing,
      (await firstRequest('anthropic.messages')).clearing,
      (await firstRequest('openai.responses', 1_050_000)).clearing,
    ],
    expected: [clearing(700_000, 20, 150_000), clearing(140_000, 10, 30_000), undefined, undefined],
  })
})

test('when Claude clears old tool results, the conversation says so once, and again only for later clearing', async () => {
  const clearing = (n: number) => ({
    anthropic: {
      contextManagement: {
        appliedEdits: [{ type: 'clear_tool_uses_20250919', clearedToolUses: n, clearedInputTokens: n * 5000 }],
      },
    },
  })
  const steps = [
    reportingStep('One.'),
    reportingStep('Two.', clearing(8)),
    reportingStep('Three.', clearing(8)),
    reportingStep('Four.', clearing(12)),
  ]
  const events: ChatEngineEvent[] = []
  const engine = new ChatEngine({
    model: {
      model: new MockLanguageModelV3({ provider: 'anthropic.messages', doStream: steps }),
      contextWindow: 1_000_000,
    },
    approvalHandler: async () => ({ approved: false, reason: '' }),
    onEvent: (event) => events.push(event),
  })
  const compacted: unknown[] = []
  for (const message of ['First.', 'Second.', 'Third.', 'Fourth.']) {
    const before = events.length
    engine.appendUserMessage(message)
    await engine.runTurn({ instructions: ['Standing rule.'], tools: {}, toolApproval: {} })
    compacted.push(
      events
        .slice(before)
        .flatMap((event) =>
          event.type === 'context-adjusted' && event.adjustment.compacted ? [event.adjustment.compacted] : [],
        ),
    )
  }
  assert({
    given: 'four replies whose requests Claude reports as clearing nothing, 8 tool results, the same 8, then 12',
    should:
      'report a compaction of 8 with the second reply, nothing with the third, 4 more with the fourth, and keep the count',
    actual: { compacted, kept: engine.workingContext.state.providerCleared },
    expected: { compacted: [[], [{ toolResults: 8, notes: 0 }], [], [{ toolResults: 4, notes: 0 }]], kept: 12 },
  })
})

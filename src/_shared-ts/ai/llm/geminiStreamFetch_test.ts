import { assert, test } from '#test'
import { type GeminiReply, thinksFirst, wholeReply, withGeminiStreaming, withoutThoughts } from './geminiStreamFetch.ts'

const MODELS = 'https://example.com/v1beta/models'
const USAGE = { promptTokenCount: 12, candidatesTokenCount: 5, thoughtsTokenCount: 40, totalTokenCount: 57 }

const event = (parts: Array<Record<string, unknown>>, rest: { finishReason?: string } = {}): GeminiReply => ({
  candidates: [
    { content: { role: 'model', parts }, ...(rest.finishReason ? { finishReason: rest.finishReason } : {}) },
  ],
  usageMetadata: USAGE,
  modelVersion: 'gemini-4-neon',
  responseId: 'reply-1',
})

const sse = (events: unknown[]) => events.map((each) => `data: ${JSON.stringify(each)}\r\n\r\n`).join('')

/** A streamed answer, delivered in the given pieces of bytes. */
function eventStream(...pieces: string[]): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece))
        controller.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'atlas-1' } },
  )
}

interface Sent {
  url: string
  body: Record<string, unknown>
}

/** A fetch that records what reached the wire and answers with `respond`. */
function wire(respond: () => Response): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
    return respond()
  }) as typeof fetch
  return { fetch, sent }
}

const ask = (thinkingConfig?: Record<string, unknown>) =>
  JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: 'Who leads Atlas?' }] }],
    ...(thinkingConfig ? { generationConfig: { temperature: 0, thinkingConfig } } : {}),
  })

const post = (body: string): RequestInit => ({ method: 'POST', body })

/** The events a streamed response delivers, parsed. */
async function eventsOf(response: Response): Promise<unknown[]> {
  return (await response.text())
    .split(/\r?\n\r?\n/)
    .filter((block) => block.startsWith('data:'))
    .map((block) => JSON.parse(block.slice(5)))
}

const SUMMARY = { text: 'Weighing who leads Atlas.', thought: true }

test('a plain request that thinks goes out streamed with summaries on and comes back whole', async () => {
  const { fetch, sent } = wire(() =>
    eventStream(
      sse([
        event([SUMMARY]),
        event([{ text: 'Jane ' }]),
        event([{ text: 'Doe leads Atlas.' }]),
        event([{ text: '', thoughtSignature: 'sig-1' }], { finishReason: 'STOP' }),
      ]),
    ),
  )
  const response = await withGeminiStreaming(fetch)(
    `${MODELS}/gemini-4-neon:generateContent`,
    post(ask({ thinkingLevel: 'xhigh' })),
  )
  assert({
    given: 'a plain request to a model at a thinking level',
    should: 'reach the wire as a stream with thought summaries on, keeping its other settings',
    actual: [sent[0]!.url, sent[0]!.body.generationConfig],
    expected: [
      `${MODELS}/gemini-4-neon:streamGenerateContent?alt=sse`,
      { temperature: 0, thinkingConfig: { thinkingLevel: 'xhigh', includeThoughts: true } },
    ],
  })
  assert({
    given: 'the stream of that reply: a summary, the text in pieces, and the signature on an empty last piece',
    should: 'come back as the one reply a plain request gets, without the summary',
    actual: [
      response.status,
      response.headers.get('content-type'),
      response.headers.get('x-request-id'),
      await response.json(),
    ],
    expected: [
      200,
      'application/json',
      'atlas-1',
      {
        candidates: [
          {
            content: { role: 'model', parts: [{ text: 'Jane Doe leads Atlas.', thoughtSignature: 'sig-1' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: USAGE,
        modelVersion: 'gemini-4-neon',
        responseId: 'reply-1',
      },
    ],
  })
})

test('a whole reply keeps tool calls and their signatures as a plain request carries them', () => {
  const lookUp = (city: string) => ({ functionCall: { name: 'look_up', args: { city } } })
  assert({
    given: 'a streamed reply of two tool calls, the first signed, ending on an empty piece of text',
    should: 'keep both calls in order with the signature, and drop the empty piece',
    actual: wholeReply([
      event([{ ...lookUp('Lyon'), thoughtSignature: 'sig-2' }]),
      event([lookUp('Marseille')]),
      event([{ text: '' }], { finishReason: 'STOP' }),
    ]).candidates,
    expected: [
      {
        content: { role: 'model', parts: [{ ...lookUp('Lyon'), thoughtSignature: 'sig-2' }, lookUp('Marseille')] },
        finishReason: 'STOP',
      },
    ],
  })
})

test('a streamed request keeps its stream and loses only the summaries', async () => {
  const events = [
    event([SUMMARY]),
    event([{ text: 'Jane Doe ' }]),
    event([SUMMARY, { text: 'leads Atlas.', thoughtSignature: 'sig-1' }], { finishReason: 'STOP' }),
  ]
  const whole = sse(events)
  // Delivered mid-event, as a network does.
  const { fetch, sent } = wire(() => eventStream(whole.slice(0, 40), whole.slice(40, 300), whole.slice(300)))
  const url = `${MODELS}/gemini-4-neon:streamGenerateContent?alt=sse`
  const response = await withGeminiStreaming(fetch)(url, post(ask({ thinkingLevel: 'high' })))
  assert({
    given: 'a streamed request to a model at a thinking level',
    should: 'keep its address and turn thought summaries on',
    actual: [sent[0]!.url, sent[0]!.body.generationConfig],
    expected: [url, { temperature: 0, thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } }],
  })
  assert({
    given: 'a stream whose events arrive split across deliveries',
    should: 'deliver every event, with only the summaries taken out',
    actual: [response.headers.get('content-type'), await eventsOf(response)],
    expected: [
      'text/event-stream',
      [event([]), events[1], event([{ text: 'leads Atlas.', thoughtSignature: 'sig-1' }], { finishReason: 'STOP' })],
    ],
  })
})

test('a caller that asked for thought summaries gets them', async () => {
  const events = [event([SUMMARY]), event([{ text: 'Jane Doe leads Atlas.' }], { finishReason: 'STOP' })]
  const { fetch, sent } = wire(() => eventStream(sse(events)))
  const asked = ask({ thinkingLevel: 'high', includeThoughts: true })
  const streamed = await withGeminiStreaming(fetch)(
    `${MODELS}/gemini-4-neon:streamGenerateContent?alt=sse`,
    post(asked),
  )
  const plain = await withGeminiStreaming(fetch)(`${MODELS}/gemini-4-neon:generateContent`, post(asked))
  assert({
    given: 'a streamed and a plain request that turn thought summaries on themselves',
    should: 'send each as asked, and return the summaries in both',
    actual: [
      sent.map(({ body }) => JSON.stringify(body) === asked),
      await eventsOf(streamed),
      ((await plain.json()) as { candidates: Array<{ content: unknown }> }).candidates[0]!.content,
    ],
    expected: [[true, true], events, { role: 'model', parts: [SUMMARY, { text: 'Jane Doe leads Atlas.' }] }],
  })
})

test('a signed thought part is kept: the model wants its signature back', () => {
  const signed = { text: 'Weighing who leads Atlas.', thought: true, thoughtSignature: 'sig-3' }
  const reply = event([SUMMARY, signed, { text: 'Jane Doe.' }])
  assert({
    given: 'an event with a summary, a signed thought part and text',
    should: 'drop the summary alone',
    actual: withoutThoughts(reply),
    expected: event([signed, { text: 'Jane Doe.' }]),
  })
})

test('a request that does not think first is sent as it came', async () => {
  const answer = { candidates: [{ content: { role: 'model', parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }] }
  const { fetch, sent } = wire(() => Response.json(answer))
  const guarded = withGeminiStreaming(fetch)
  const requests: Array<[string, string]> = [
    // A model that does not think unless asked, asked nothing.
    [`${MODELS}/gemini-voice-preview:generateContent`, ask()],
    // Thinking turned off.
    [`${MODELS}/gemini-3-quick:generateContent`, ask({ thinkingBudget: 0 })],
    // Not a generation at all.
    [`${MODELS}/gemini-4-neon:countTokens`, ask({ thinkingLevel: 'high' })],
  ]
  const answers: unknown[] = []
  for (const [url, body] of requests) answers.push(await (await guarded(url, post(body))).json())
  assert({
    given: 'a model that does not think by itself, a request with thinking off, and a token count',
    should: 'send each to its own address with its own body, and return the answer untouched',
    actual: [sent.map(({ url }) => url), sent.map(({ body }) => JSON.stringify(body)), answers],
    expected: [requests.map(([url]) => url), requests.map(([, body]) => body), [answer, answer, answer]],
  })
  assert({
    given: 'what a request says about thinking, and what its model does without being asked',
    should: 'count a level, a budget and an always-thinking model as thinking, and a zero budget as not',
    actual: [
      thinksFirst('gemini-3-quick', { thinkingConfig: { thinkingLevel: 'low' } }),
      thinksFirst('gemini-3-quick', { thinkingConfig: { thinkingBudget: 2048 } }),
      thinksFirst('gemini-4-neon', undefined),
      thinksFirst('gemini-4-neon', { thinkingConfig: { thinkingBudget: 0 } }),
      thinksFirst('gemini-3-quick', undefined),
    ],
    expected: [true, true, true, false, false],
  })
})

test('a refusal or a failure reaches a plain request as one from the API', async () => {
  const refusal = { error: { code: 400, message: 'Synthetic: the request is not valid.', status: 'INVALID_ARGUMENT' } }
  const overload = { error: { code: 503, message: 'Synthetic: the model is overloaded.', status: 'UNAVAILABLE' } }
  const url = `${MODELS}/gemini-4-neon:generateContent`
  const body = post(ask({ thinkingLevel: 'high' }))
  const refused = await withGeminiStreaming(wire(() => Response.json(refusal, { status: 400 })).fetch)(url, body)
  const failed = await withGeminiStreaming(
    wire(() => eventStream(sse([event([SUMMARY]), event([{ text: 'Jane ' }]), overload]))).fetch,
  )(url, body)
  const unreadable = await withGeminiStreaming(wire(() => eventStream('data: {"candidates": [')).fetch)(url, body)
  const whole = { candidates: [{ content: { role: 'model', parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }] }
  const cameWhole = await withGeminiStreaming(wire(() => Response.json(whole)).fetch)(url, body)
  assert({
    given: 'a refused request, a stream that fails part-way, one that cannot be read, and a reply that came whole',
    should: 'pass the refusal and the whole reply as they came, and report the other two as failures with a status',
    actual: [
      [refused.status, await refused.json()],
      [failed.status, await failed.json()],
      [unreadable.status, ((await unreadable.json()) as { error: { status: string } }).error.status],
      [cameWhole.status, await cameWhole.json()],
    ],
    expected: [
      [400, refusal],
      [503, overload],
      [502, 'UNAVAILABLE'],
      [200, whole],
    ],
  })
})

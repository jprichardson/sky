import { assert, test } from '#test'
import { type ClaudeEvent, wholeMessage, withAnthropicStreaming } from './anthropicStreamFetch.ts'

const MESSAGES = 'https://example.com/v1/messages'

/** Events as Claude streams them: a named event per block of data. */
const sse = (events: ClaudeEvent[]) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

function eventStream(body: string): Response {
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'request-id': 'req-atlas-1' } })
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

const ask = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    messages: [{ role: 'user', content: 'Who leads Atlas?' }],
    ...extra,
  })

const post = (body: string): RequestInit => ({ method: 'POST', body })

const START: ClaudeEvent = {
  type: 'message_start',
  message: {
    id: 'msg-atlas-1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 12, cache_read_input_tokens: 0, output_tokens: 1, service_tier: 'standard' },
  },
}
const END: ClaudeEvent[] = [
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } },
  { type: 'message_stop' },
]

/** A reply of hidden thinking and then text, as it streams. */
const REPLY: ClaudeEvent[] = [
  START,
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'ping' },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Jane Doe ' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'leads Atlas.' } },
  { type: 'content_block_stop', index: 1 },
  ...END,
]

const WHOLE = {
  id: 'msg-atlas-1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [
    { type: 'thinking', thinking: '', signature: 'sig-1' },
    { type: 'text', text: 'Jane Doe leads Atlas.' },
  ],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 12, cache_read_input_tokens: 0, output_tokens: 30, service_tier: 'standard' },
}

test('a plain Claude request goes out streamed and comes back as one message', async () => {
  const { fetch, sent } = wire(() => eventStream(sse(REPLY)))
  const response = await withAnthropicStreaming(fetch)(MESSAGES, post(ask()))
  assert({
    given: 'a plain request for a reply',
    should: 'reach the wire at the same address with streaming on and its other settings kept',
    actual: [sent[0]!.url, sent[0]!.body],
    expected: [MESSAGES, { ...(JSON.parse(ask()) as Record<string, unknown>), stream: true }],
  })
  assert({
    given: 'the stream of that reply: hidden thinking signed at its end, a ping, and the text in pieces',
    should: 'come back as the one message a plain request gets, with its final usage',
    actual: [
      response.status,
      response.headers.get('content-type'),
      response.headers.get('request-id'),
      await response.json(),
    ],
    expected: [200, 'application/json', 'req-atlas-1', WHOLE],
  })
})

test('a whole message puts tool inputs, citations and the end of the message together', () => {
  const citation = { type: 'char_location', cited_text: 'Jane Doe leads Atlas.', document_index: 0 }
  const message = wholeMessage([
    START,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: [] } },
    { type: 'content_block_delta', index: 0, delta: { type: 'citations_delta', citation } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Jane Doe leads it.' } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'tool-1', name: 'look_up', input: {} },
    },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"person": "Ja' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'ne Doe"}' } },
    { type: 'content_block_stop', index: 1 },
    // A tool that takes nothing sends no input at all.
    {
      type: 'content_block_start',
      index: 2,
      content_block: { type: 'tool_use', id: 'tool-2', name: 'now', input: {} },
    },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '' } },
    { type: 'content_block_stop', index: 2 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null, container: null },
      usage: { input_tokens: 40, output_tokens: 55, cache_read_input_tokens: null },
      context_management: { applied_edits: [] },
    },
    { type: 'message_stop' },
  ])
  assert({
    given: 'a streamed message with a cited text, a tool call sent in pieces, and one with no input',
    should: 'join each block, parse the tool input, and end with the stop, the counted usage and the rest',
    actual: message,
    expected: {
      ...WHOLE,
      content: [
        { type: 'text', text: 'Jane Doe leads it.', citations: [citation] },
        { type: 'tool_use', id: 'tool-1', name: 'look_up', input: { person: 'Jane Doe' } },
        { type: 'tool_use', id: 'tool-2', name: 'now', input: {} },
      ],
      stop_reason: 'tool_use',
      container: null,
      context_management: { applied_edits: [] },
      usage: { input_tokens: 40, cache_read_input_tokens: 0, output_tokens: 55, service_tier: 'standard' },
    },
  })
})

test('a tool input cut off by the output limit keeps the input its block started with', () => {
  const message = wholeMessage([
    START,
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'tool-1', name: 'look_up', input: {} },
    },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"person": "Ja' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'max_tokens', stop_sequence: null }, usage: { output_tokens: 8 } },
    { type: 'message_stop' },
  ])
  assert({
    given: 'a message that reached its output limit part-way through a tool call’s input',
    should: 'return the message with that stop reason and the tool call’s input as it started',
    actual: [message?.stop_reason, message?.content],
    expected: ['max_tokens', [{ type: 'tool_use', id: 'tool-1', name: 'look_up', input: {} }]],
  })
})

test('a request that is already streamed, asks for no reply, or is not for a message is sent as it came', async () => {
  const streamed = sse(REPLY)
  const { fetch, sent } = wire(() => eventStream(streamed))
  const guarded = withAnthropicStreaming(fetch)
  const requests: Array<[string, string]> = [
    [MESSAGES, ask({ stream: true })],
    // A cache refresh: the API answers it at once, and refuses it streamed.
    [MESSAGES, ask({ max_tokens: 0 })],
    [`${MESSAGES}/count_tokens`, ask()],
  ]
  const answers: string[] = []
  for (const [url, body] of requests) answers.push(await (await guarded(url, post(body))).text())
  assert({
    given: 'a streamed request, one with no output asked for, and a token count',
    should: 'send each with its own body and return the answer untouched',
    actual: [sent.map(({ body }) => JSON.stringify(body)), answers],
    expected: [requests.map(([, body]) => body), [streamed, streamed, streamed]],
  })
})

test('a refusal or a failure reaches a plain Claude request as one from the API', async () => {
  const refusal = { type: 'error', error: { type: 'invalid_request_error', message: 'Synthetic: not valid.' } }
  const overload: ClaudeEvent = { type: 'error', error: { type: 'overloaded_error', message: 'Synthetic: busy.' } }
  const body = post(ask())
  const refused = await withAnthropicStreaming(wire(() => Response.json(refusal, { status: 400 })).fetch)(
    MESSAGES,
    body,
  )
  const failed = await withAnthropicStreaming(wire(() => eventStream(sse([...REPLY.slice(0, 6), overload]))).fetch)(
    MESSAGES,
    body,
  )
  // The connection closed cleanly, but before the message ended.
  const cutOff = await withAnthropicStreaming(wire(() => eventStream(sse(REPLY.slice(0, 7)))).fetch)(MESSAGES, body)
  const unreadable = await withAnthropicStreaming(wire(() => eventStream('data: {"type": "mess')).fetch)(MESSAGES, body)
  const kind = async (response: Response) => ((await response.json()) as { error: { type: string } }).error.type
  assert({
    given: 'a refused request, a stream that fails part-way, one that stops early, and one that cannot be read',
    should: 'pass the refusal as it came and report the others as failures with the API’s own status',
    actual: [
      [refused.status, await refused.json()],
      [failed.status, await failed.json()],
      [cutOff.status, await kind(cutOff)],
      [unreadable.status, await kind(unreadable)],
    ],
    expected: [
      [400, refusal],
      [529, overload],
      [502, 'api_error'],
      [502, 'api_error'],
    ],
  })
})

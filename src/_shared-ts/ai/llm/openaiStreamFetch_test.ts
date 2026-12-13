import { assert, test } from '#test'
import { type OpenAIEvent, withOpenAIStreaming } from './openaiStreamFetch.ts'

const RESPONSES = 'https://example.com/v1/responses'

/** Events as OpenAI streams them, with the keep-alive comments it sends while the model reasons. */
const sse = (events: OpenAIEvent[]) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n: keep-alive\n\n`).join('')

function eventStream(body: string): Response {
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req-atlas-1' } })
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
  JSON.stringify({ model: 'gpt-6.1-sol', input: 'Who leads Atlas?', reasoning: { effort: 'high' }, ...extra })

const post = (body: string): RequestInit => ({ method: 'POST', body })

const response = (status: string, extra: Record<string, unknown> = {}) => ({
  id: 'resp-atlas-1',
  object: 'response',
  model: 'gpt-6.1-sol',
  status,
  output: [
    { id: 'rs-1', type: 'reasoning', summary: [] },
    { id: 'msg-1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Jane Doe.' }] },
  ],
  usage: { input_tokens: 12, output_tokens: 30, total_tokens: 42 },
  ...extra,
})

/** A reply as it streams: the response as it starts, the text in pieces, then the whole of it. */
const reply = (last: OpenAIEvent): OpenAIEvent[] => [
  { type: 'response.created', response: { ...response('in_progress'), output: [], usage: null } },
  { type: 'response.output_text.delta', delta: 'Jane ' },
  { type: 'response.output_text.delta', delta: 'Doe.' },
  last,
]

test('a plain OpenAI request goes out streamed and comes back as the response its stream ended on', async () => {
  const whole = response('completed')
  const { fetch, sent } = wire(() => eventStream(sse(reply({ type: 'response.completed', response: whole }))))
  const answer = await withOpenAIStreaming(fetch)(RESPONSES, post(ask()))
  assert({
    given: 'a plain request for a reply',
    should: 'reach the wire at the same address with streaming on and its other settings kept',
    actual: [sent[0]!.url, sent[0]!.body],
    expected: [RESPONSES, { ...(JSON.parse(ask()) as Record<string, unknown>), stream: true }],
  })
  assert({
    given: 'the stream of that reply, with keep-alives between its events',
    should: 'come back as the whole response of the last event, not the one the stream started with',
    actual: [
      answer.status,
      answer.headers.get('content-type'),
      answer.headers.get('x-request-id'),
      await answer.json(),
    ],
    expected: [200, 'application/json', 'req-atlas-1', whole],
  })
})

test('a reply that ends incomplete or failed comes back as a plain request returns it', async () => {
  const incomplete = response('incomplete', { incomplete_details: { reason: 'max_output_tokens' } })
  const failed = response('failed', { output: [], error: { code: 'server_error', message: 'Synthetic: failed.' } })
  const answers: unknown[] = []
  for (const [type, whole] of [
    ['response.incomplete', incomplete],
    ['response.failed', failed],
  ] as const) {
    const { fetch } = wire(() => eventStream(sse(reply({ type, response: whole }))))
    const answer = await withOpenAIStreaming(fetch)(RESPONSES, post(ask()))
    answers.push([answer.status, await answer.json()])
  }
  assert({
    given: 'a stream that ends at its output limit, and one whose response failed',
    should: 'return each response whole, for the caller to read the reason from as it does on a plain request',
    actual: answers,
    expected: [
      [200, incomplete],
      [200, failed],
    ],
  })
})

test('a request that is already streamed, runs in the background, or is not for a reply is sent as it came', async () => {
  const streamed = sse(reply({ type: 'response.completed', response: response('completed') }))
  const { fetch, sent } = wire(() => eventStream(streamed))
  const guarded = withOpenAIStreaming(fetch)
  const requests: Array<[string, string]> = [
    [RESPONSES, ask({ stream: true })],
    [RESPONSES, ask({ background: true })],
    [`${RESPONSES}/input_tokens`, ask()],
  ]
  const answers: string[] = []
  for (const [url, body] of requests) answers.push(await (await guarded(url, post(body))).text())
  assert({
    given: 'a streamed request, a background one, and a token count',
    should: 'send each with its own body and return the answer untouched',
    actual: [sent.map(({ body }) => JSON.stringify(body)), answers],
    expected: [requests.map(([, body]) => body), [streamed, streamed, streamed]],
  })
})

test('a refusal or a failure reaches a plain OpenAI request as one from the API', async () => {
  const refusal = { error: { type: 'invalid_request_error', message: 'Synthetic: not valid.' } }
  const body = post(ask())
  const start = reply({ type: 'response.output_text.delta', delta: '' }).slice(0, 2)
  const answer = (respond: () => Response) => withOpenAIStreaming(wire(respond).fetch)(RESPONSES, body)
  const refused = await answer(() => Response.json(refusal, { status: 400 }))
  // OpenAI reports a failure two ways: details at the top of the event, or nested under `error`.
  const limited = await answer(() =>
    eventStream(sse([...start, { type: 'error', code: 'rate_limit_exceeded', message: 'Synthetic: slow down.' }])),
  )
  const broke = await answer(() =>
    eventStream(sse([...start, { type: 'error', error: { type: 'server_error', message: 'Synthetic: broke.' } }])),
  )
  const cutOff = await answer(() => eventStream(sse(start)))
  const unreadable = await answer(() => eventStream('data: {"type": "resp'))
  const reason = async (response: Response) => ((await response.json()) as { error: Record<string, unknown> }).error
  assert({
    given: 'a refused request, two kinds of failure event, a stream that stops early, and one that cannot be read',
    should: 'pass the refusal as it came and report the others as failures with a status the caller can act on',
    actual: [
      [refused.status, await refused.json()],
      [limited.status, (await reason(limited)).code],
      [broke.status, (await reason(broke)).type],
      [cutOff.status, (await reason(cutOff)).type],
      [unreadable.status, (await reason(unreadable)).type],
    ],
    expected: [
      [400, refusal],
      [429, 'rate_limit_exceeded'],
      [500, 'server_error'],
      [502, 'server_error'],
      [502, 'server_error'],
    ],
  })
})

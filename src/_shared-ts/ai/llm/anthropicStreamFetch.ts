/**
 * Keep a plain Claude request's connection busy.
 *
 * A plain request to Claude is silent until the whole reply is ready, and at a
 * high effort that takes minutes. A network that drops a connection after a
 * quiet minute cuts it at that minute, and each retry with it. A streamed
 * request is not silent: Claude sends a ping while it thinks.
 *
 * So a plain request goes out streamed, and its events are put back together
 * into the one message a plain request returns. The caller sees no difference.
 * See ../docs/2026-12-12-neon-goes-quiet-while-it-thinks.md.
 */

import { asJson, eventsOf } from './serverSentEvents.ts'

type Block = Record<string, unknown>

/** A message as the Messages API returns it. */
export interface ClaudeMessage {
  content?: Block[]
  usage?: Record<string, unknown>
  [field: string]: unknown
}

/** One event of a streamed message. */
export interface ClaudeEvent {
  type?: string
  index?: number
  message?: ClaudeMessage
  content_block?: Block
  delta?: Record<string, unknown>
  usage?: Record<string, unknown>
  error?: Record<string, unknown>
  [field: string]: unknown
}

/** The status the API answers each kind of failure with, for a failure that arrives inside a stream instead. */
const STATUS: Record<string, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529,
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * The events of a streamed message as the one message a plain request would have got, or null when
 * the stream ended before the message did.
 */
export function wholeMessage(events: ClaudeEvent[]): ClaudeMessage | null {
  let message: ClaudeMessage | null = null
  let ended = false
  // A tool call's input arrives as pieces of JSON text, whole only once its block ends.
  const inputs = new Map<number, string>()
  for (const event of events) {
    if (event.type === 'message_start') {
      message = { ...event.message, content: [...(event.message?.content ?? [])] }
      continue
    }
    if (!message) continue
    const content = message.content!
    const block = typeof event.index === 'number' ? content[event.index] : undefined
    switch (event.type) {
      case 'content_block_start':
        if (typeof event.index === 'number') content[event.index] = { ...event.content_block }
        break
      case 'content_block_delta': {
        const delta = event.delta
        if (!block || !delta) break
        if (delta.type === 'text_delta') block.text = text(block.text) + text(delta.text)
        else if (delta.type === 'thinking_delta') block.thinking = text(block.thinking) + text(delta.thinking)
        else if (delta.type === 'signature_delta') block.signature = delta.signature
        else if (delta.type === 'compaction_delta') block.content = delta.content
        else if (delta.type === 'citations_delta')
          block.citations = [...(Array.isArray(block.citations) ? block.citations : []), delta.citation]
        else if (delta.type === 'input_json_delta')
          inputs.set(event.index!, (inputs.get(event.index!) ?? '') + text(delta.partial_json))
        break
      }
      case 'content_block_stop': {
        const json = inputs.get(event.index!)
        if (!block || !json) break
        try {
          block.input = JSON.parse(json)
        } catch {
          // Cut off mid-input by the output limit: the block keeps the input it started with.
        }
        break
      }
      case 'message_delta': {
        // What the message ends with: why it stopped, its final usage, and whatever else the API says of it.
        const { type: _type, delta, usage, ...rest } = event
        Object.assign(message, rest, delta)
        const counted = Object.entries(usage ?? {}).filter(([, value]) => value !== null && value !== undefined)
        message.usage = { ...message.usage, ...Object.fromEntries(counted) }
        break
      }
      case 'message_stop':
        ended = true
        break
    }
  }
  return ended ? message : null
}

/** An answer in the API's own error shape, so the caller's handling and retries treat it as one from the API. */
function failure(status: number, error: unknown): Response {
  return Response.json({ type: 'error', error }, { status })
}

/** A streamed message, read to its end, as the response a plain request expects. */
function wholeResponse(body: string, streamed: Response): Response {
  let events: ClaudeEvent[]
  try {
    events = eventsOf<ClaudeEvent>(body)
  } catch {
    events = []
  }
  // A stream can fail after it has started; the plain request it stands in for would have failed whole.
  const failed = events.find((event) => event.type === 'error')
  if (failed) return failure(STATUS[String(failed.error?.type)] ?? 500, failed.error)
  const message = wholeMessage(events)
  if (!message)
    return failure(502, { type: 'api_error', message: 'Claude’s reply ended before it was finished. Try again.' })
  return asJson(message, streamed)
}

/** Send every plain request for a reply as a stream. Wraps the provider's fetch. */
export function withAnthropicStreaming(fetcher: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!url.pathname.endsWith('/messages') || typeof init?.body !== 'string') return fetcher(input, init)
    const request = JSON.parse(init.body) as Record<string, unknown>
    // A streamed request already keeps its connection busy. One that asks for no reply (a cache refresh)
    // answers at once, and the API refuses it streamed.
    if (request.stream === true || request.max_tokens === 0) return fetcher(input, init)
    const response = await fetcher(input, { ...init, body: JSON.stringify({ ...request, stream: true }) })
    // An error answer goes back as it came.
    const events = response.ok && (response.headers.get('content-type') ?? '').includes('text/event-stream')
    if (!events || !response.body) return response
    return wholeResponse(await response.text(), response)
  }) as typeof fetch
}

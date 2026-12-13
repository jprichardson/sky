/**
 * Keep a plain OpenAI request's connection busy.
 *
 * A plain request to the Responses API is silent until the whole reply is
 * ready, and a model that reasons can take minutes. A network that drops a
 * connection after a quiet minute cuts it at that minute, and each retry with
 * it. A streamed request is not silent: OpenAI sends a keep-alive every few
 * seconds while the model reasons.
 *
 * So a plain request goes out streamed, and the response its last event
 * carries is returned as the plain reply. The caller sees no difference.
 * See ../docs/2026-12-12-neon-goes-quiet-while-it-thinks.md.
 */

import { asJson, eventsOf } from './serverSentEvents.ts'

/** One event of a streamed response. */
export interface OpenAIEvent {
  type?: string
  /** The response so far; on a stream's last event, the whole of it. */
  response?: Record<string, unknown>
  /** A failure's details: nested on some error events, at the top of others. */
  error?: Record<string, unknown>
  code?: unknown
  message?: unknown
  param?: unknown
  [field: string]: unknown
}

/** The events a stream ends on. Each carries the response as a plain request returns it. */
const LAST = new Set(['response.completed', 'response.incomplete', 'response.failed'])

/** The response a streamed reply ended on, or null when the stream stopped before its last event. */
export function wholeResponse(events: OpenAIEvent[]): Record<string, unknown> | null {
  return events.findLast((event) => LAST.has(event.type ?? '') && event.response)?.response ?? null
}

/** An answer in the API's own error shape, so the caller's handling and retries treat it as one from the API. */
function failure(status: number, error: unknown): Response {
  return Response.json({ error }, { status })
}

/** The status the API answers a failure with, for one that arrives inside a stream instead. */
function statusOf(error: Record<string, unknown>): number {
  const kind = `${String(error.type ?? '')} ${String(error.code ?? '')}`
  if (/rate_limit|quota/.test(kind)) return 429
  if (/invalid_request|invalid_prompt|context_length/.test(kind)) return 400
  return 500
}

/** A streamed response, read to its end, as the response a plain request expects. */
function plainResponse(body: string, streamed: Response): Response {
  let events: OpenAIEvent[]
  try {
    events = eventsOf<OpenAIEvent>(body)
  } catch {
    events = []
  }
  const response = wholeResponse(events)
  if (response) return asJson(response, streamed)
  // A stream can fail without a last event; the plain request it stands in for would have failed whole.
  const failed = events.find((event) => event.type === 'error')
  if (failed) {
    const error = failed.error ?? { message: failed.message, code: failed.code, param: failed.param }
    return failure(statusOf(error), error)
  }
  return failure(502, {
    type: 'server_error',
    message: 'OpenAI’s reply ended before it was finished. Try again.',
  })
}

/** Send every plain request for a reply as a stream. Wraps the provider's fetch. */
export function withOpenAIStreaming(fetcher: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!url.pathname.endsWith('/responses') || typeof init?.body !== 'string') return fetcher(input, init)
    const request = JSON.parse(init.body) as Record<string, unknown>
    // A streamed request already keeps its connection busy, and one left to run in the background answers at once.
    if (request.stream === true || request.background === true) return fetcher(input, init)
    const response = await fetcher(input, { ...init, body: JSON.stringify({ ...request, stream: true }) })
    // An error answer goes back as it came.
    const events = response.ok && (response.headers.get('content-type') ?? '').includes('text/event-stream')
    if (!events || !response.body) return response
    return plainResponse(await response.text(), response)
  }) as typeof fetch
}

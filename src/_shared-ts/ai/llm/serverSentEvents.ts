/**
 * Reading a provider's server-sent events, for the fetch wrappers that put a
 * streamed reply back together (see docs/2026-12-12-neon-goes-quiet-while-it-thinks.md).
 */

/** An event ends at a blank line. */
export const EVENT_END = /\r?\n\r?\n/

/** The data of one event, or null when the block carries none, as a comment or a keep-alive does. */
export function dataOf(block: string): string | null {
  const lines = block.split(/\r?\n/).filter((line) => line.startsWith('data:'))
  return lines.length === 0 ? null : lines.map((line) => line.slice(5).replace(/^ /, '')).join('\n')
}

/** The events of a stream read to its end, parsed. Throws when an event's data is not JSON. */
export function eventsOf<Event>(text: string): Event[] {
  return text
    .split(EVENT_END)
    .map(dataOf)
    .filter((data) => data !== null && data !== '[DONE]')
    .map((data) => JSON.parse(data as string) as Event)
}

/**
 * What a streamed reply's response carried, for the whole reply built from it: the same status and
 * headers, as JSON.
 */
export function asJson(body: unknown, streamed: Response): Response {
  const headers = new Headers(streamed.headers)
  for (const name of ['content-length', 'content-encoding', 'transfer-encoding']) headers.delete(name)
  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { status: streamed.status, statusText: streamed.statusText, headers })
}

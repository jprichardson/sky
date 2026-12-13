/**
 * Keep a Gemini request's connection busy while the model thinks.
 *
 * Gemini sends nothing while it thinks: a plain request stays silent until the
 * whole reply is ready, and a streamed one until the reply's first word. A
 * network that drops a connection after a minute without data (some VPNs and
 * firewalls do) then cuts every long request at that minute, and each retry
 * with it.
 *
 * So a request that will think goes out streamed, with thought summaries on.
 * The summaries arrive every few seconds and are all the traffic the
 * connection needs. The caller still gets what it asked for: a plain request
 * gets one whole reply, a streamed request its stream, and neither sees a
 * summary it did not ask for.
 * See ../docs/2026-12-12-neon-goes-quiet-while-it-thinks.md.
 */

import { requiresGeminiReasoning } from '#universal/ai/effort.ts'

type Part = Record<string, unknown>

interface Candidate {
  index?: number
  content?: { role?: string; parts?: Part[] }
  [field: string]: unknown
}

/** One event of a streamed reply, or a whole plain reply: the two share a shape. */
export interface GeminiReply {
  candidates?: Candidate[]
  error?: { code?: unknown }
  [field: string]: unknown
}

interface GeminiRequest {
  generationConfig?: { thinkingConfig?: Record<string, unknown> } & Record<string, unknown>
  [field: string]: unknown
}

const CALL = /^(.*\/models\/([^/:]+)):(generateContent|streamGenerateContent)$/
const EVENT_END = /\r?\n\r?\n/

/** Whether a request thinks before it answers: it asks to, or its model always does. */
export function thinksFirst(model: string, generationConfig: GeminiRequest['generationConfig']): boolean {
  const thinking = generationConfig?.thinkingConfig
  if (typeof thinking?.thinkingBudget === 'number') return thinking.thinkingBudget !== 0
  if (thinking?.thinkingLevel !== undefined) return true
  return requiresGeminiReasoning({ provider: 'gemini', model })
}

/** A thought summary is only for reading. A signed part is not one: the model wants its signature back. */
const isSummary = (part: Part) => part.thought === true && !part.thoughtSignature

/** A reply, or one event of one, without its thought summaries. */
export function withoutThoughts(reply: GeminiReply): GeminiReply {
  if (!reply.candidates?.some((candidate) => candidate.content?.parts?.some(isSummary))) return reply
  return {
    ...reply,
    candidates: reply.candidates.map((candidate) =>
      candidate.content?.parts
        ? {
            ...candidate,
            content: { ...candidate.content, parts: candidate.content.parts.filter((part) => !isSummary(part)) },
          }
        : candidate,
    ),
  }
}

const TEXT_FIELDS = new Set(['text', 'thought', 'thoughtSignature'])
const isText = (part: Part) => typeof part.text === 'string' && Object.keys(part).every((key) => TEXT_FIELDS.has(key))

/**
 * A reply's parts as a plain request carries them: text that arrived in pieces is one part, under the last
 * signature it came with, and the empty piece a stream ends on is gone.
 */
function joined(parts: Part[]): Part[] {
  const out: Part[] = []
  for (const part of parts) {
    const last = out.at(-1)
    if (last && isText(last) && isText(part) && (last.thought === true) === (part.thought === true)) {
      out[out.length - 1] = {
        ...last,
        text: `${last.text as string}${part.text as string}`,
        ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
      }
    } else out.push(part)
  }
  return out.filter((part) => !(isText(part) && part.text === '' && !part.thoughtSignature))
}

/** The events of a streamed reply as the one reply a plain request would have got. */
export function wholeReply(events: GeminiReply[]): GeminiReply {
  const reply: GeminiReply = {}
  const candidates = new Map<number, Candidate>()
  for (const { candidates: latest, ...rest } of events) {
    // What a later event says of the reply (its usage, its end) replaces what an earlier one said.
    Object.assign(reply, rest)
    for (const [position, candidate] of (latest ?? []).entries()) {
      const index = typeof candidate.index === 'number' ? candidate.index : position
      const earlier = candidates.get(index)
      const parts = [...(earlier?.content?.parts ?? []), ...(candidate.content?.parts ?? [])]
      const content =
        earlier?.content || candidate.content ? { ...earlier?.content, ...candidate.content, parts } : null
      candidates.set(index, { ...earlier, ...candidate, ...(content ? { content } : {}) })
    }
  }
  if (candidates.size > 0)
    reply.candidates = [...candidates.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, candidate]) =>
        candidate.content
          ? { ...candidate, content: { ...candidate.content, parts: joined(candidate.content.parts ?? []) } }
          : candidate,
      )
  return reply
}

/** The data of one server-sent event, or null when the block carries none. */
function dataOf(block: string): string | null {
  const lines = block.split(/\r?\n/).filter((line) => line.startsWith('data:'))
  return lines.length === 0 ? null : lines.map((line) => line.slice(5).replace(/^ /, '')).join('\n')
}

/** A streamed reply with the thought summaries taken out of each event. Whatever is not an event passes as it came. */
function streamWithoutThoughts(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ''
  const rewritten = (block: string): string => {
    const data = dataOf(block)
    if (data === null) return block
    try {
      const event = JSON.parse(data) as GeminiReply
      const kept = withoutThoughts(event)
      return kept === event ? block : `data: ${JSON.stringify(kept)}`
    } catch {
      return block
    }
  }
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true })
        // An event ends at a blank line; what follows the last one waits for the rest of its event.
        for (let end = EVENT_END.exec(pending); end; end = EVENT_END.exec(pending)) {
          const block = pending.slice(0, end.index)
          pending = pending.slice(end.index + end[0].length)
          controller.enqueue(encoder.encode(`${rewritten(block)}\n\n`))
        }
      },
      flush(controller) {
        pending += decoder.decode()
        if (pending !== '') controller.enqueue(encoder.encode(rewritten(pending)))
      },
    }),
  )
}

/** An answer in Gemini's own error shape, so the caller's handling and retries treat it as one from the API. */
function failure(status: number, error: unknown): Response {
  return Response.json({ error }, { status })
}

/** A streamed reply, read to its end, as the response a plain request expects. */
function wholeResponse(text: string, keepThoughts: boolean, streamed: Response): Response {
  let events: GeminiReply[]
  try {
    events = text
      .split(EVENT_END)
      .map(dataOf)
      .filter((data) => data !== null)
      .map((data) => JSON.parse(data) as GeminiReply)
  } catch {
    events = []
  }
  if (events.length === 0)
    return failure(502, { code: 502, message: 'Gemini’s reply could not be read. Try again.', status: 'UNAVAILABLE' })
  // A stream can fail after it has started; the plain request it stands in for would have failed whole.
  const failed = events.find((event) => event.error !== undefined)
  if (failed) {
    const code = Number(failed.error?.code)
    return failure(code >= 400 && code <= 599 ? code : 502, failed.error)
  }
  const headers = new Headers(streamed.headers)
  for (const name of ['content-length', 'content-encoding', 'transfer-encoding']) headers.delete(name)
  headers.set('content-type', 'application/json')
  const reply = wholeReply(keepThoughts ? events : events.map(withoutThoughts))
  return new Response(JSON.stringify(reply), { status: streamed.status, statusText: streamed.statusText, headers })
}

/** Send every request that thinks as a stream with thought summaries on. Wraps the provider's fetch. */
export function withGeminiStreaming(fetcher: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const call = CALL.exec(url.pathname)
    if (!call || typeof init?.body !== 'string') return fetcher(input, init)
    const request = JSON.parse(init.body) as GeminiRequest
    if (!thinksFirst(call[2]!, request.generationConfig)) return fetcher(input, init)

    // A caller that asked for the summaries gets them; any other never sees them.
    const asked = request.generationConfig?.thinkingConfig?.includeThoughts === true
    const body = asked
      ? init.body
      : JSON.stringify({
          ...request,
          generationConfig: {
            ...request.generationConfig,
            thinkingConfig: { ...request.generationConfig?.thinkingConfig, includeThoughts: true },
          },
        })
    const plain = call[3] === 'generateContent'
    if (plain) {
      url.pathname = `${call[1]}:streamGenerateContent`
      url.searchParams.set('alt', 'sse')
    }
    const response = await fetcher(plain ? url.href : input, { ...init, body })
    // An error answer, or a reply that came whole after all, goes back as it came.
    const events = response.ok && (response.headers.get('content-type') ?? '').includes('text/event-stream')
    if (!events || !response.body) return response
    if (plain) return wholeResponse(await response.text(), asked, response)
    if (asked) return response
    return new Response(streamWithoutThoughts(response.body), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }) as typeof fetch
}

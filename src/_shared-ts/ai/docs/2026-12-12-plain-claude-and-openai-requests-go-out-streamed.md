---
created: 2026-12-12
updated: 2026-12-12
---

# Plain Claude and OpenAI requests go out streamed

2026-12-12. The ask: make Claude and OpenAI requests survive the network that had cut Gemini's, one that resets any
connection after 60 quiet seconds ([Neon goes quiet while it thinks](2026-12-12-neon-goes-quiet-while-it-thinks.md)).
The Slack recap, a plain request to Claude, had failed on it every time for a day.

## What each provider sends while its model thinks

Measured against the live APIs, on requests that think for a long time:

| Request                                                  | On the wire                                                          |
| -------------------------------------------------------- | -------------------------------------------------------------------- |
| Claude, plain                                            | Nothing until the whole reply is ready                               |
| Claude, streamed, thinking hidden (Opus 5.5, max effort) | A ping every 30 seconds: 18 of them over 514 s, none later than 30.1 s |
| Claude, streamed, thinking summarized                    | Thinking text all the way: never quiet for more than 3.6 s in 503 s  |
| OpenAI Responses, plain                                  | Nothing until the whole reply is ready                               |
| OpenAI Responses, streamed (GPT 6.1 Sol, x-high)         | An event or a keep-alive comment every few seconds: 5.1 s at most    |

So, unlike Gemini, a streamed request to either needs nothing added.
Only their plain requests wait in silence, and Sky makes many: recaps, summaries, extraction, research's merge.

## The fix

`llm/anthropicStreamFetch.ts` and `llm/openaiStreamFetch.ts` wrap each provider's fetch.
A plain request for a reply goes out with `stream: true`, and the wrapper returns the reply a plain request returns.
Nothing above the fetch changes.

**Claude.** The message is put together from its events the way Anthropic's documentation describes:

- `message_start` gives the message, with the usage counted so far.
- Each `content_block_start` gives a block; its deltas add text, thinking, a signature, citations, or a compaction.
- A tool call's input arrives as pieces of JSON text and is parsed when its block ends.
- `message_delta` ends the message: why it stopped, the final usage, and whatever else the API says of it.

A request with `max_tokens: 0` is left as it is.
It asks for no reply, so it answers at once, and the API refuses it streamed.
That is the request `keepWarm.ts` refreshes a cache with.

The wrapper sits inside the token count and outside the cache refresh and the stall guard.
A refresh is therefore sent as before, and the stall guard, which watches streamed requests, now watches these too.

**OpenAI.** A stream ends on `response.completed`, `response.incomplete` or `response.failed`, and each carries the
whole response.
The wrapper returns that response.
A request already streamed, or left to run in the background, is sent as it came.

**Failures.** A stream can fail after it has started, where a plain request would have failed whole.
The wrapper answers with the API's own error shape and a status, so the SDK's handling and retries still apply:
Claude's by the error's type (an overload is a 529), OpenAI's as a 429, a 400 or a 500.
A stream that stops before its end is a 502, which the SDK tries again.

## What was checked against the live APIs

The same request, sent plain and sent through the wrapper, compared field by field for names and types:

- Claude: the same in all six cases. Hidden thinking, summarized thinking, two tool calls, a structured output, and
  one request each to Fable 5.2 and Haiku 5.5.
- OpenAI: the same in four cases (text, two tool calls, a structured output, a stateless request with encrypted
  reasoning) but for one field. A plain reply carries `billing.payer`; a stream's last event does not.
  Neither the AI SDK nor Sky reads it.

## What was rejected

- **A model middleware that answers a plain call from the SDK's stream.** Two call sites use the OpenAI provider
  directly and would be missed, and it needs its own way of putting the SDK's stream parts together.
- **Asking Claude to summarize its thinking, for more traffic.** A thinking block has to go back to the model as it
  came, and a ping every 30 seconds is enough for a 60 second cut.
- **Leaving streamed requests to a keep-alive of Sky's own.** A client cannot put traffic on a connection it is
  waiting on; TCP keepalive did not help ([Neon](2026-12-12-neon-goes-quiet-while-it-thinks.md)).

## Verified

2026-12-12, against the live APIs, through a local proxy that resets any connection quiet for 45 seconds:

- A plain request without the wrapper failed at 45 s on both, with `ECONNRESET`.
- The same request to Claude with the wrapper ran 496 s on the wire, never quiet for more than 30.2 s, and came
  back whole.
  It had reached its output limit while thinking, and the reply said so, as a plain one does.
- The same request to OpenAI with the wrapper ran 460 s, never quiet for more than 7.3 s, and came back whole with
  its usage (25,796 reasoning tokens).
- A tool loop of two steps finished on both with the wrapper, with no warning from the SDK.
- Through Sky's own providers, as the registry resolves them, a plain and a streamed request to Claude Opus 5.5 at
  x-high and to GPT 6.1 Sol at x-high all finished.
  The streamed Claude request thought for more than ten minutes before its first word.

Not covered: OpenAI's image generation and transcription, which go through OpenAI's own client, and the
OpenAI-compatible hosts (Cerebras, SubQ, local models).
A stricter network, one that cuts after less than 30 quiet seconds, would still cut a streamed Claude request between
two pings.

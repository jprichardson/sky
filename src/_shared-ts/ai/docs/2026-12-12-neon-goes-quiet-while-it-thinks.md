---
created: 2026-12-12
updated: 2026-12-12
---

# Neon goes quiet while it thinks

2026-12-12. The ask: notebook research kept failing in a Gemini 4 Neon chat at x-high effort, after minutes of
searching.
The same research worked at a lower effort and on other models.

## What was wrong

Every failure read `Cannot connect to API: ECONNRESET: The socket connection was closed unexpectedly`.
No answer from the API ever arrived, and no retry helped.

The cause was outside Sky.
On the network path the Mac was using, a VPN, any connection that carried no data for 60 seconds was reset.
The same request sent by `curl` was reset at the same second.

Gemini makes that fatal, because it sends nothing while it thinks:

- A plain request (`generateContent`) is silent until the whole reply is ready.
- A streamed request (`streamGenerateContent`) is silent until the reply's first word.
- A streamed request with thought summaries on (`thinkingConfig.includeThoughts`) sends a summary every few seconds.

One long-thinking request to Neon at x-high, sent five ways at once on that network:

| Sent as                                        | What happened                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| Plain, from Bun                                | Reset at 60.4 s                                                            |
| Plain, from curl                               | Reset at 61.3 s                                                            |
| Plain, from curl with TCP keepalive every 15 s | Reset at 60.4 s                                                            |
| Streamed                                       | Reset at 60.4 s, before any event                                          |
| Streamed, thought summaries on                 | Finished at 389.5 s: 148 events, the first at 4.3 s, none over 6.7 s apart |

Research was hit hardest, because its merge is one plain request that thinks for minutes at a high effort.
Its searches are streamed, and one of them was cut the same way while it thought.

In the logs this reads as a command that fails after about 188 seconds: three attempts of 60 seconds, plus the SDK's
waits of 2 and 4 seconds between them.

## What was rejected

- **Retrying.** Each attempt is cut at the same minute, and the SDK already tries three times.
- **TCP keepalive.** It did not help from curl, and Bun's fetch has no setting for it.
- **Streaming alone.** A stream is as silent as a plain request until the thinking ends.
- **Turning thought summaries on in the Neon preset.** A person's own preset replaces the shipped options, plain
  requests would still be plain, and every chat would start keeping summaries in its history and sending them back.
- **Streaming only research's merge.** Chat turns and every other Neon request would stay exposed.

## The fix

`llm/geminiStreamFetch.ts` wraps the Gemini provider's fetch.
A request that will think goes out streamed with thought summaries on.
That is a request that sets a thinking level or a budget, or whose model always thinks.
The caller still gets what it asked for:

- A plain request gets one whole reply, put together from the stream's events.
- A streamed request gets its stream.
- Neither sees a summary unless it asked for summaries itself.

So nothing above the fetch changes: no call site, no stored history, no usage figure.

Taking the summaries out is safe because the model does not need them back.
What it needs back is the signature on a tool call, or on the last piece of a reply's text, and a summary carries none.
A thought part that does carry a signature is kept.

The whole reply is put together as a plain request returns it.
Text that arrived in pieces becomes one part, under the last signature it came with.
The empty piece a stream ends on is dropped.
What a later event says of the reply (its usage, how it ended) replaces what an earlier one said.
A stream that fails part-way goes back as that failure with its status, so the SDK's handling and retries still apply.

The wrapper sits innermost in the provider's fetch, inside the token count and the cache refresh.
Both still see the request the caller sent, and a refresh goes out the way the request it refreshes did.

## Verified

2026-12-12, against the live API, through a local proxy that resets any connection quiet for 30 seconds:

- A plain request without the wrapper failed at 30.4 s with the same `ECONNRESET`.
- The same request with the wrapper finished after 298 s on the wire: 127 events, none more than 6.0 s apart.
  One whole reply came back with its usage (48,713 thinking tokens) and no summary.
- A streamed request finished after 231 s, and no reasoning part reached the caller.
- A tool loop over two steps finished with no signature warning from the SDK.
- A whole research run on Neon at x-high finished in 453 s with its report: 35 requests, none retried.
  Its merge alone thought for 53,834 output tokens in one request.

Not covered: Claude and OpenAI requests on such a network.
A plain Claude request that runs past the cut-off fails the same way; the Slack recap did.

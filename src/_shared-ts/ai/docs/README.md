---
created: 2026-09-01
updated: 2026-12-17
---

# Model registry — roles, profiles, providers

`models.ts` is the one place a call site picks a model. Three tiers:

- **role** — `aiModel('reasoning')`. Semantic and stable; the six roles
  (`chat`, `frontier`, `reasoning`, `fast`, `balanced`, `vision`) have shipped defaults in
  `ROLES`; `ai.roles` assigns them to presets in the user's configuration.
  `chat` names only what a new chat opens on; a thread's picker overrides it.
  `frontier` is the top-tier lane for the hardest problems (`summary:week`,
  `week:checkin`) and ships on `default-fable-5.2`.
- **profile** — `default-opus-5.5`. A named provider + model + options tuple; an optional `label` names it
  in pickers and Settings (else the model's name). The shipped set is `defaultProfiles.ts`; a person's own come from
  `ai.profiles` in `~/.sky/config.jsonc` (config wins on a name clash).
- **provider** — the AI-SDK provider the profile resolves through
  (`anthropic`, `openai`, `gemini`, `ollama`, `lm-studio`, `cerebras`, `subq`).

The UI calls profiles **presets**. A preset owns its model, default effort,
and provider options. Roles point to presets; they do not own another copy
of those settings. Editing a shared preset affects every role using it.
New chats can start with a per-call effort override on top of the Chat preset
([chat defaults](../../../service/handler/chat/docs/README.md#text-chat-and-thread-controls)).
The registry reads assignments and presets fresh for each resolution,
so the service needs no restart. Existing profile names remain valid.

[Shared model access for agents](../../lib/agents/docs/README.md#sharing-model-access) replaces only the final
provider transport inside a managed VM. Keep token counting, caching and stream handling above that transport.
A new provider operation also needs a host-side permission check before a shared credential can sign it.

The summary commands use `taskProfile` to resolve `ai.taskAssignments` for each run.
An absent entry follows the shipped role (Reasoning for daily and meeting summaries, Frontier for weekly).
A role assignment follows later role edits. A preset assignment follows changes to that named preset.
An explicit command-line model or effort applies to that run.
Meeting imports pass the resolved preset only to the write-up. Transcription, name checks and extraction keep
their own settings.

Chat tools use `toolModel` to resolve `ai.toolAssignments` by callable ID.
Ghostwriter (`me_voice`) defaults to `{ "kind": "parent" }`.
Use chat model passes through the calling chat’s resolved model, including its effort and any per-chat profile edits.
Looking up the Chat role instead would silently use the defaults for a new conversation.
Follow a role tracks changes to the role’s preset and effort.
Read Image (`read_image`) defaults to `{ "kind": "role", "value": "vision" }`.
Custom stores a preset name and optional effort, for example `{ "kind": "preset", "value": "atlas", "effort": "low" }`.
The override applies only to this tool. If an edited preset no longer supports that effort, its own default applies.

`aiModel(role, { effort })`, `aiModelByProfile(name, { effort })`, and
`resolveProfile(profile, { effort })` override effort for that call only.
Omitting effort or passing `default` inherits the preset. The shared
`universal/ai/effort.ts` validates supported levels and maps to Anthropic's
`effort` or other providers' `reasoningEffort`, preserving unrelated options.
Unknown models keep their existing options without advertising unverified levels.
CLI tuning flags use `--ai-*` names; old long names and short flags remain aliases.
For `ai:chat`, `--ai-effort` affects the answering model; `--ai-fast` only
selects the preset used to label pasted text in the terminal input.

`resolveProfile` demuxes a profile's options: generic call settings hoist
to the top level, provider-specific ones (effort, thinking) namespace under
the key the provider's model reads (`PROVIDER_OPTIONS_KEY`). Cerebras models using the OpenAI chat adapter file
under `openai`, and Inkling 2 Small uses the dedicated adapter's `cerebras` key. Sampling
overrides are dropped on thinking profiles because those models reject them
with a 400.
For Fable 5.2 and Mythos 5.2 it also asks the API to drop reasoning that no longer matches the request,
instead of refusing the turn ([2026-11-09](2026-11-09-fable-5-2-refuses-a-reopened-chat.md)).
The other Claude models refuse the same way only on accounts created on or after 2026-08-31.
Asking them up front would opt an older account into the check and drop reasoning that reaches the model today,
so every Claude model is asked only after the API has refused a turn, and that turn is sent once more
(`staleReasoning.ts`).

A profile may declare `contextWindow` — the tokens its host serves in one
request, when that is less than a chat may ask to read. A chat's reading
budget is counted in the model's own tokens and fitted to the window
(`universal/ai/readingBudget.ts`): the budget stays when it fits, else drops
to the highest stop that leaves room for the prompt, the tools and the
reply. A 1M window reaches the 750k stop. Cerebras serves Qwen 3.8 at
131,072 tokens on the paid tier, so a chat there reads 50k at most; a
profile with no window declared is not capped.

The notebook is measured before any model sees it, at four characters a
token, and each model counts the same text differently. A session converts
by a ratio learned per model (`tokenRatio.ts`): every resolved model carries
a meter that compares a request's serialized size with the input the
provider reported — requests without tool results only, since tool JSON
counts leaner than prose — seeded per family (1.75 on the Opus 4.7 tokenizer line,
Haiku 5.5 included; 1.25 on Haiku 4.5; 1.15 on GPT-6) and kept in `<userData>/state/ai/token-ratios.json`.
The context assembles within the budget's estimate; every count a person
sees — the Context panel, the terminal — is in the model's
tokens. The saved log stays in estimates, converted as it is shown
([2026-10-11](2026-10-11-reading-budget-in-model-tokens.md)).
Each chat turn also records the real size of its first request
(`requestTokens` on the turn log), shown in the Context panel beside what
the notebook took.

## Prompt caching

`promptCache.ts` is the plumbing: a breakpoint on each instruction segment
(`cachedInstructions`) and a breakpoint that moves to the last message on
every step (`withCacheTail`, `cacheTailStep` — the
[2026-09-03](2026-09-03-cache-tail-every-step.md) note). Anthropic keys its
cache by the byte prefix up to a breakpoint; OpenAI caches a prefix
automatically but routes by `prompt_cache_key`, which `ChatEngine` sends
from `ChatEngineOptions.cacheKey` on OpenAI's own endpoints only (an
OpenAI-compatible host files its options under the same key and would
refuse the field). What a chat keeps byte-stable, how later documents are
delivered so the request only grows at its end, and the measured effect on
both providers are ruled in
[ChatContext](../../models/Chat/ChatContext/docs/README.md#delivery-is-append-only)
and its [2026-10-04](../../models/Chat/ChatContext/docs/2026-10-04-admission-by-evidence-and-append-only-delivery.md) note.

On OpenAI's own endpoints, `withOpenAIBreakpoints` also marks the first three instruction segments with OpenAI's
explicit cache marker (`prompt_cache_breakpoint`).
A change in a later segment then no longer costs the segments before it: two GPT-6.1 Sol requests whose standing
instructions changed in between read 100% from the cache with the markers, and 0% without.

`keepWarm.ts` keeps an idle chat's cache: Claude's by sending its last request again with `max_tokens: 0` every 4½
minutes for 30 minutes, Gemini's (an automatic cache kept for only a few minutes) every minute with the request's own
settings and one output token for 15 minutes. Each refresh is logged as usage with `:keep-warm` on its source. A chat
brought back after a restart sends the prompts it sent before (`ChatStore/autosave.ts`). All of it is in the
[2026-11-28](2026-11-28-follow-up-messages-and-the-cache.md) note.

## Providers and their keys

- `anthropic`, `openai` and `gemini` read their keys from the OS keychain entries
  `anthropic/main`, `openai/main` and `gemini/main`, saved under Settings → Connections →
  Services, and fall back to `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GOOGLE_GEMINI_API_KEY` from
  `src/.env` (loaded by both launchers) when the keychain holds none. The
  keychain is asked only when the secrets index lists the entry, so a Mac
  whose keys live in `src/.env` never waits on it. Every reader goes through
  `keychainAuthFetch.ts`: the AI SDK providers, the `openai` package's
  clients for voice, transcription and images (`openaiKey()`), and the
  presence checks (`hasKey`). A reader that skips it disagrees with the
  Settings page about which key Sky uses. Gemini stays under `gemini` rather
  than `google` so its keychain category and Connections page remain separate
  from Google Workspace OAuth.
- `cerebras` (`llm/cerebrasProvider.ts`) reads its key from the OS keychain
  entry `cerebras/main` on the first request and holds it for the process
  (`keychainAuthFetch.ts`, the fetch that signs with a keychain key).
  Store it under Settings → Connections → Cerebras or with
  `sky secrets:set cerebras main`. Without a keychain entry, Sky checks `CEREBRAS_API_KEY`.
  Saving or removing any of these keys in
  Settings calls `forgetKey`, so the running service signs its next request
  with the change; no restart needed. Inkling 2 Small uses `@ai-sdk/cerebras` to preserve and replay reasoning between
  tool calls in Cerebras's expected message format. Other Cerebras models use the OpenAI chat adapter.
  Both adapters call `api.cerebras.ai` and wrap their models in
  `llm/singleSystemMessage.ts`: the host takes one system message, first,
  and the cache helpers split instructions into several.
  Concurrent research calls can exhaust the minute token budget even when each request fits the context window.
  When Cerebras returns that throttle without a retry delay, its fetch supplies the reset time or gives the quota
  nearly a minute to refill so the SDK can retry the rejected request.
- `subq` (`llm/subqProvider.ts`) reads its key from the OS keychain entry
  `subq/main` (Settings → Connections → SubQ, or `sky secrets:set subq main`)
  and falls back to `SUBQ_API_KEY` from `src/.env`. One key serves both
  SubQ Savant (`default-subq-savant-1.4`, 4M-token context window, always-on
  reasoning at `low`/`high`/`max`) and SubQ Snap (`default-subq-snap`).
  Language calls use Chat Completions (`.chat()`) at `api.subq.ai/v1`, where
  prompt caching and inline files/images are supported; key validation calls
  `GET /v1/files?limit=1` because `/v1/models` answers 200 without auth.
- `lm-studio` and `ollama` are local and need no key.

The authenticated fetch observes cancellation while waiting for credentials and again before starting HTTP.
It cancels only the caller's wait, leaving the secrets provider's shared read available to other callers.
Late completion of a cancelled read cannot start that caller's request.

All seven language-model adapters use `llm/modelFetch.ts` so Bun's five-minute socket idle default cannot cut a quiet
generation short before the transcript pipeline's 20-minute deadline.
The shared fetch forwards caller cancellation and uses a 20-minute idle backstop.
Anthropic disables Bun's timer and keeps its own SSE stall guard and retry policy because Claude sends heartbeat pings.

A network that drops a quiet connection cuts a long request at the same minute on every retry, so no request to
Claude, OpenAI or Gemini waits in silence.
A plain request goes out streamed, and its provider's fetch puts the stream back together into the one reply a plain
request returns (`llm/anthropicStreamFetch.ts`, `llm/openaiStreamFetch.ts`, `llm/geminiStreamFetch.ts`).
Claude and OpenAI keep a stream busy themselves: Claude pings every 30 seconds, OpenAI sends a keep-alive every few.
Gemini sends nothing while it thinks, so its requests also turn thought summaries on, and a caller that did not ask
for them never sees them.
The two notes of 2026-12-12 have the measurements:
[Neon goes quiet while it thinks](2026-12-12-neon-goes-quiet-while-it-thinks.md) and
[plain Claude and OpenAI requests go out streamed](2026-12-12-plain-claude-and-openai-requests-go-out-streamed.md).

Chat request capacity uses the serialized provider input, including native
images and files. OpenAI's registry provider (`llm/openaiProvider.ts`) supplies
the scoped counting fetch; the contract and fallback behavior live in
[Chat request fitting](../../models/Chat/docs/README.md#fitting-a-conversation-to-its-model).

## Decisions: profiles and roles

`decisions.ts` is the sibling registry for decision models — the same three-tier
swap model as `models.ts` (`role -> profile -> provider`), kept separate from
language models because decision models answer typed questions (`choice`,
`score`, `noul`) about a state with calibrated probabilities and never write
text. Call sites resolve through `decisionModel('default')`, shipping built-in
presets `default-typesafe-jev` (TypeSafe's pinned `JEV_MODEL` via
`typesafe/client.ts`) and `default-subq-snap` (SubQ's pinned `SUBQ_SNAP_MODEL`
via `llm/subqProvider.ts`, reusing `TypeSafeClient` against `api.subq.ai` and
metering usage under provider `subq`). Config keys `ai.decisionProfiles` and
`ai.decisionRoles` mirror `ai.profiles` and `ai.roles` and are read fresh per
resolution.

TypeSafe's key lives in the keychain entry `typesafe/main`, stored from
Settings → Connections once TypeSafe has accepted it, or blind with
`sky secrets:set typesafe main`, and read on the first request through the same
keychain fetch as Cerebras. Every request records usage under provider
`typesafe`. Every built-in profile pins an explicit release rather than a
moving vendor alias (`jev-latest`, `jev-preview`), because Sky's gates were
measured on the pinned release; move the pin on purpose after replaying
recorded verdicts. See the [2026-09-17](2026-09-17-typesafe-jev.md) note and
[Outbox conversation screen](../../../lib/outbox/docs/README.md#finding-responses-and-decisions).

## Catalog policy

- A profile ships only for a model that is live on its provider's API
  (`sky ai:claude:models` lists Anthropic's). The provider builds the model
  object from the id without checking it, so an invented id fails on the
  first call, not at startup.
- Adding a profile makes it addressable (`--ai-reasoning default-x`,
  `sky ai:profiles`, the settings pane). Repointing a role through Settings
  (`ai.roles`) changes its default; `ROLES` remains the shipped fallback.
- `chat` is the preset a new chat opens on, and only that. It ships as
  `default-gpt-6.1-sol-ultrafast`; the `reasoning` role keeps the one-shot
  analyses (chat summaries included) on Opus's depth without the Ultrafast
  tier's 6x price. A thread's picker overrides the chat preset for that thread,
  and the CLI's `--ai-reasoning` starts from the same role
  ([2026-10-24](2026-10-24-chat-opens-on-sol-ultrafast.md)).
- `SOL_ULTRAFAST_LOW`, Sol's Ultrafast tier at low effort, is chosen only inside
  a voice call. The voice route runs a call's tools in `duringVoiceCall`
  (`voiceCall.ts`), and a step someone on the line is waiting for asks
  `inVoiceCall()`; the notebook query `ai:context:sel` writes is the one that
  does. What a save or an import files runs on `OPUS`, the Opus 5.5 profile,
  named by profile so repointing the reasoning role does not move it.
- Superseded profiles stay in the catalog unless explicitly retired: a
  person's config or a command flag may still name them. The retired
  built-ins are GPT-6 Astra and GPT-6.2 Astra (2026-12-11), Fable 5.1 (2026-11-09),
  Haiku 4.5 (2026-10-08), Sonnet 5 (2026-09-28),
  Opus 5 (2026-09-22), Opus 4.6/4.8,
  Sonnet 4.6, GPT-4o, and GPT-5.5. A chat saved under a retired profile, without a saved
  configuration of its own, opens on the chat default model (`chat/modelSettings.ts`).
- Removing a built-in strands every saved choice that names it.
  Add the old name and its replacement to `RETIRED_PROFILES` in `defaultProfiles.ts` in the same change.
  Roles, pinned summary tasks and Writing Voice follow the replacement through `currentProfileName`.
  A custom preset under the old name still takes precedence.
- [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) has a standard preset
  (`default-gpt-6.3-astra`) and a Fast preset (`default-gpt-6.3-astra-fast`).
  Both default to high effort. Changing effort preserves the selected service tier.
- Changing the shipped `ROLES.reasoning` also changes the VS Code command-palette titles.
  Run `node scripts/syncTitles.ts` in `extensions/vscode`; `dev:check`
  fails until they are in sync.

## Prompt caching

`promptCache.ts` owns the Anthropic cache breakpoints: `cachedInstructions`
marks the stable instruction segments, `withCacheTail` marks the last
message of a conversation, and `cacheTailStep` moves that marker before
every step of a tool loop. Rule: every `streamText` / `generateText` loop
with `stopWhen` passes `prepareStep: cacheTailStep`, or each step re-bills
the whole replayed history.

## Usage

Execution timing is shared across commands, agents, model requests, and tools;
see [timing](../../timing/docs/README.md). Both CLI and web service record it automatically.

Every resolved model is wrapped in `usageMeter` (`usageLog.ts`): each call
appends its token counts — full-rate input, cache reads, cache writes,
output — with the model and the command making the call to
`<userDataDir>/logs/ai-usage.jsonl`. `runWithUsageSource` names the
command; the command service and the CLI runner set it for every run, the
chat routes for a turn. `sky ai:usage` rolls a day up by model and command.
Tokens only; the invoice prices them.

## Notes

- [2026-12-12](2026-12-12-plain-claude-and-openai-requests-go-out-streamed.md) — a plain Claude or OpenAI request is
  silent until its reply is whole, and the same network cut it. Plain requests to both now go out streamed and come
  back as the reply a plain request returns.
- [2026-12-12](2026-12-12-neon-goes-quiet-while-it-thinks.md) — Gemini is silent while it thinks, and a network that
  resets a connection after a quiet minute cut every long Neon request. Requests that think now go out streamed with
  thought summaries on, and callers get the reply they asked for.
- [2026-11-28](2026-11-28-follow-up-messages-and-the-cache.md) — why follow-up messages missed the cache, and the
  fixes: Claude's and Gemini's caches kept warm between messages, and a restart that sends what the chat sent before.
- [2026-11-09](2026-11-09-fable-5-2-refuses-a-reopened-chat.md) — Fable 5.2 refuses a reply's reasoning
  once anything sent before it changed, on every account.
  A chat reopened after a restart failed for good; `resolveProfile` now asks the API to drop that reasoning and answer.
- [2026-10-11](2026-10-11-reading-budget-in-model-tokens.md) — the reading
  budget counts the model's tokens: the 10-05 learned ratio had made a 1M
  window end at 500k of four-character estimates, which read as a cap.
- [2026-10-07](2026-10-07-haiku-5-5-fast-role.md) — Haiku 5.5 takes the `fast`
  role with thinking off at low effort: with thinking on, a 64-token tool
  summary came back empty. Haiku 4.5 is retired (2026-10-08).
- [2026-09-22](2026-09-22-opus-5-5-default.md) — Opus 5.5 replaces Opus 5 in
  the catalog and takes the `reasoning` role; the AI SDK moves to the release
  that knows the model's always-on thinking and no forced tool choice.
- [2026-09-17](2026-09-17-typesafe-jev.md) — TypeSafe's Jev joins, key
  first: a keychain-keyed client, the key checked with TypeSafe and stored
  from Settings → Connections; the keychain fetch leaves the Cerebras
  provider for both hosts to share.
- [2026-09-05](2026-09-05-usage-meter.md) — every model call records its
  token counts; every chat turn shows its own; `sky ai:usage` rolls up.
- [2026-09-03](2026-09-03-cache-tail-every-step.md) — the cache tail moves
  on every loop step; a mission's history is read from cache, not re-sent.
- [2026-09-03](2026-09-03-cerebras-provider.md) — Cerebras joins the
  providers with Qwen 3.8 27B; the key lives in the keychain, and
  `google:agent --reasoning` picks the profile a mission runs on.
- [2026-09-01](2026-09-01-fable-5-1-profile.md) — Fable 5.1 joins the
  catalog; there is no Opus 5.1, so `reasoning` stays on Opus 5. A
  `-high` variant followed on 2026-09-02.

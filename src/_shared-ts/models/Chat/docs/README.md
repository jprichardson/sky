---
created: 2026-09-01
updated: 2026-12-18
---

# Chat model — the pieces under every chat host

- **ChatEngine** — one model turn: streaming, tool exchanges, the approval
  protocol. Host-blind; scripted invokers replace the model in tests.
- **ChatSession** — a whole conversation: context pipeline, turns, crash
  snapshots, save. Hosts (the ai:chat CLI, the web service) supply prompts,
  tools, and approval UI through its options.
- **ChatStore** — transcripts on disk: save, autosave (crash insurance),
  resume. `document/` is the ChatDocument markdown format itself.
- **ChatContext** — what a turn gets to see; has its own docs
  ([ChatContext/docs](../ChatContext/docs/README.md)).

Save-time person curation uses full dated turns; its evidence and write rules
live in [Person profiles](../../Person/docs/README.md).

Reply-thread ownership, inherited tool history, filing, and per-file statistics
are defined in the [chat host's design](../../../../service/handler/chat/docs/README.md#reply-threads).

Agreement-review context and continuation links follow the [legal review design](../../../../commands/all/legal/docs/README.md).

Draft continuation links and version ownership follow the [writing voice design](../../../../lib/writingVoice/docs/README.md#shared-drafts-in-chat-and-outbox).

## The transcript file

A saved chat keeps its messages under `## Conversation`, the last section of
the file: everything after that heading is conversation, and anything a save
adds beside it, such as the summary, goes above it. Each message is an H3
speaker heading, `### 2026-02-08 14:32 - **Jane**`, or `### **Jane**` for a
message saved without a stamp. This is the shape saved Slack conversations
use. The bold name is what tells a speaker from a reply's own `### Sky`
section. `document/shape.ts` owns these rules for the reader, the writer and
the migration.

Nothing follows the conversation.
What the machine needs to continue a chat is not in the notebook: the per-turn context log, the statistics and the
session's recovery state live in a JSON file under Sky's state, at the transcript's own notebook-relative path
(`ChatStore/logFile.ts`).
A chat saved before 2026-11-21 carries that record as a trailing comment; it is read as before and moves out the
next time the chat is saved, or all at once with `sky ai:chat:migrate --execute`.
Crash snapshots keep the comment.
See [the chat log leaves the notebook](2026-11-21-the-chat-log-leaves-the-notebook.md).

The summary is `## Summary`, between the title and the conversation.
Two to five short bullets from the Reasoning role's model follow the conversation as it moved (`summarySection.ts`).
A chat changes direction as it goes, and
the title and first message already say what was asked, so the bullets never
restate the request.
Past chats enter a session's context as that summary, on a card
([ChatContext](../ChatContext/docs/README.md)).
Both hosts ask for it at a chat's end, and the call runs alongside tags and
rel. It runs at High where the model offers it, enough for a few bullets
without X-high's wait. It reads the whole conversation under the speakers'
names, not the classifier's packed transcript, whose per-turn clip cuts
exactly where a long reply concludes; a branch's inherited opening goes in
as context only. A save writes a new one only when it adds turns. A light
save, or a call that fails (logged as stage `summary`) or declines, keeps the
file's summary. The chat, day-summary and research prompts treat it as model
output, like Sky's turns: never the person's words, never evidence.

Message text stays exactly as the person or the model wrote it, headings of
any level included. Reply-thread keys and the resume history key hash each
message's role, stamp and text, so demoting a reply's headings would detach
its threads and drop its tool history. New replies keep a clean outline
because the chat prompt asks for H4 and below. For the same reason the
context pipeline skips its transcript-section filter on chats: a reply's
`## Transcript notes` would otherwise drop every later message.

Nothing reads the earlier shape, where messages were `##` headings under the
title. Such a file reads as no conversation and reports `legacyShape`, and
resuming it fails with a pointer to `sky ai:chat:migrate --execute` instead
of saving new turns over the old ones. The migration rewrites speaker headings and adds the Conversation heading.
It also removes legacy model fields from the YAML and attribution from the Summary heading.
Message text and the context log are preserved. Transcripts the earlier reader cut short, where
a reply carried a top-level heading of its own, read back whole now.

## Relationships to records discussed in the chat

An explicit `read_file` of existing notebook Markdown links the original record in `rel`, using a canonical reference.
It does not import an attachment copy or depend on auto-rel being enabled.
Ownership follows real paths, so symlinks cannot turn an external file into a notebook record.
External Markdown, binary files and the attachment store retain the usual copy-and-attach behavior.
The first read's turn is kept in the session's recovery metadata; forks inherit only sources read through their prefix.
Background retrieval remains a lookup hint for the conversational resolver below.

Saving with auto-rel enabled also resolves conversational references to dated
notebook records. "My meeting with Jane on Friday" is enough when the record
can be identified; an exact date, time, filename, or link is unnecessary.
The resolver (`lib/notebook/enrich/documentRel.ts`) grounds quoted references
from the conversation against existing files and writes canonical
`YYYY-MM-DD/subpath` time refs, without the `.md` extension. Loaded context
paths are lookup hints, never evidence that a document was discussed.

These refs append on every save, including resumes with an existing `rel`.
Existing spellings survive, equivalent refs deduplicate, and ambiguous or
incomplete searches add nothing. `--no-auto-rel` skips this lookup along with
entity suggestions. External artifact relationships retain their own path.

Three sources feed rel besides the matcher's judgment, each added on
2026-10-07 after a saved chat missed the organization, the video and the note
it was about ([narrative](2026-10-07-rel-missed-what-the-clipped-transcript-hid.md)):

- **Entity suggestions read the whole conversation.** The rel chooser gets the
  full transcript with timestamps, not the classifier's 8k packing with its
  1,200-character clip per reply, and extraction runs over overlapping windows
  whose subjects are unioned. Since 2026-12-02 the selector reads the whole
  conversation too, not only the passages naming each subject.
- **Explicit phrases are read without a model.** "today's memo", "this
  evening's Loom", "Jane's deck from yesterday" become dated mentions by rule;
  the matcher still decides what they refer to, and a dated mention also
  offers the context documents from that day as candidates. The model's own
  extraction runs on Opus 5.5, as the match does.
- **The chat's own products are facts.** Notebook documents a writing tool
  created during the session arrive through the session's created-documents
  hook and join rel directly, without a chooser, even with auto-rel off.

A chat, like every capture, links as many entities as it is really about, with no count limit (`autoRel.ts`,
2026-12-02).
Extraction lists every name the text discusses, projects of any status resolve, and the picker reads the whole text
and links what its owner would later look it up under.
A name that only comes up along the way is not linked.
Asking which records a person would use to find the entry limits incidental links while allowing several main subjects.
The alternatives are described in the [design note](2026-12-02-as-many-links-as-the-entry-is-about.md).

A bare first name resolves among the people on the records the chat read
before interaction scores decide. When exactly one namesake appears by full
name in the `who:`/`from:`/`to:` of a document the context shipped, rel
names that person; otherwise the score rule applies as before. Profiles the
chat read do not count: a lookup by first name reads several namesakes'
profiles. Neither does a bare first name on a record. Added 2026-10-11,
after a chat about yesterday's meeting with Sam linked the user's top-scored
Sam instead of the Sam who was there. Profile facts read the same list
([Person docs](../../Person/docs/README.md#who-rides-the-prompt)).

Tag choice runs on a stronger model than the fast role: run twice over the
same fifty chats, the fast role picked the same tag set for 42% of them, the
balanced role for 61%
([narrative](2026-10-10-enrichment-stability-before-accuracy.md)). Since
2026-11-30 it runs on Opus 5.5, as every capture's tags and rel do since
2026-12-15 (`OPUS` in `ai/models.ts`): of seven models run over the same chats it tied for the most
accurate tag pick and repeated its rel pick on every chat
([narrative](2026-11-30-nobody-waits-on-filing.md)).
The choice names the Opus profile, not the reasoning role, so repointing that
role does not move filing.
Subject extraction runs on it too. Opus listed fewer names while the prompt
asked for one to three subjects; asked for every name, it offered more of the
links the owner had filed by hand than the fast role did.
The owner and their own company are never linked (`lib/notebook/enrich/owner.ts`).
None of the current models accept a sampling temperature, so consistency has to
come from the model and from what it is allowed to answer.

Place subjects and country creation follow the shared
[place relationship rules](../../../../lib/places/docs/README.md#automatic-relationships-and-country-selection).
New turns in a resumed chat can append place links even when other entity
relationships are already present.

## Fitting a conversation to its model

A chat's reading budget is what its model's window leaves once the prompt, the
tools and the reply have room. Nobody chooses it. It is a retrieval allowance
in the model's tokens, not the size of the whole request.
`ChatEngine/requestBudget.ts` checks each SDK model call,
including tool steps and approval continuations. Instructions, the conversation,
tool definitions and results must fit together with room for output. Declared
profile windows travel with the resolved model; an undeclared window can also
be learned from a provider's context-length rejection.

Claude requests are [counted](https://platform.claude.com/docs/en/build-with-claude/token-counting)
after the SDK has serialized their actual payload,
through `ai/inputTokenLimit.ts` and the provider's fetch adapter. This avoids
maintaining a second serializer for tools, thinking and native attachments.
The same boundary checks the complete UTF-8 body against Anthropic's separate
[32 MB request limit](https://platform.claude.com/docs/en/api/errors), before
either counting or generation. A token allowance cannot bound base64 bytes.
The guard is scoped to one provider call so it cannot affect other chats or
tools' nested agents. The actual output allowance and a small margin are
reserved. The working target is 85% of the model window, leaving room for
further tool steps. Irreducible input that fits the hard limit can still run.
OpenAI Responses uses its
[input token counting endpoint](https://developers.openai.com/api/docs/guides/token-counting)
at the same SDK serialization boundary. Native image and PDF encodings are
transport bytes, not prose tokens: estimating the base64 string can reject
a small image edit as a million-token conversation. The count receives the
original native inputs and tool schemas with the model's options; generation
keeps the original payload. Gemini uses Google's
[token counter](https://ai.google.dev/api/tokens) the same way, with the whole
request under `generateContentRequest`: `contents` alone would leave out the
system instruction and the tools. Compatible local providers retain a separate
identity and use a conservative estimate of two characters a token. That is
about double the real count, so a chat on such a host is compacted at about
half its window. A cloud provider with a counting endpoint needs a wrapper of
its own and its name in `countsOwnRequests` (`ai/inputTokenLimit.ts`), or it is
measured by that estimate
([2026-11-24](2026-11-24-gemini-was-measured-by-estimate.md)). If a counting
endpoint is unavailable or cannot count a supported generation input, a
context-length rejection still triggers the same bounded retry.

A request that does not fit is compacted: it frees a quarter of what the request may hold, in one step, so the next
compaction is many replies away.
Every compaction changes text a provider had cached, and that text is billed again with everything after it.
Tool results older than the newest ones give way first and become explicitly labelled excerpts.
Identified retrieval prefixes in earlier user messages follow and become source references.
The first reading is cut last, by relevance, and only when the request still does not fit, because it sits in the
system prompt and a change there bills the whole request again.
The newest tool results stay whole, up to twenty and as many as fit in half the freed room.
A single result larger than that room is shortened as it arrives.
What a compaction clears stays cleared: `ChatContext` holds the first reading to the room a refit left, so a dropped
document is not read back on the next turn.
Document pins are kept.
User prose, instructions, native attachment originals, and tool call/result pairs are preserved. `workingContext.ts`
records source boundaries by user turn, length, and hash, alongside their paths.
Read the [2026-11-22 note](2026-11-22-a-full-chat-is-compacted-once.md).
On Claude, old tool results are cleared before that, by Claude itself: at 70% of the window, keeping the newest, and
only when that frees 15% of the window.
Claude clears one batch and keeps it cleared, its clearing keeps the model's earlier reasoning valid, Sky measures the
request as Claude will read it, and the conversation shows the clearing as a compaction.
Read the [2026-11-28 note](2026-11-28-claude-clears-old-tool-results.md).
Legacy snapshots require both the exact original user suffix and the retrieval
log before adopting a source boundary. A quoted marker alone is never enough.

`attachmentContext.ts` replaces earlier binary input parts with reopenable file references after a later assistant step.
Small images from the current turn can stay together while the model calls other tools.
On byte or token pressure these optional replays go first, before shortening text or deferring new files.
The [image reader](../../../../commands/lib/chat/docs/README.md#reading-images) returns transcriptions as text.
Source headers, recorded findings, tool receipts and original history remain. A reference never asserts
inspection. New reads carry the archived copy's path so a subsequent file move
does not break rereading. Legacy source headers are supported; bytes without a
reopenable source are retained. A fresh batch that exceeds the body limit defers
older members explicitly and keeps the newest file for inspection. Deferred
members remain pending through recovery and branches until an individual read
of the same source and contents has a subsequent model step. Prompts require
recording relevant findings and inspecting deferred files separately. Both
local byte-limit errors and provider 413s retry only the rejected model request;
irreducible input reports the file/request limit rather than suggesting a larger
token window. No attachment is uploaded to separate provider file storage.

The SDK's and engine's original history is never shortened: reductions exist
only in the outgoing request. Their checkpoint survives recovery and filing;
branches inherit only the state relevant to their history. Omitted text must
be reread before relying on its details. A retry repeats only a rejected model
request, never a tool that already executed. Irreducible oversize input receives
a useful capacity error rather than silent message deletion.

The final kept set replaces the current turn's context statistics and cut
records. `stats.requestBudget` distinguishes the effective retrieval cap from
the selected `budget`; `adjustment` records the reduction for the reply and
Context timeline, including after recovery. This is distinct from `usage`,
which sums billed tokens over every model step and is not a window measurement.

A failed turn is also durable. `ChatSession` records an assistant entry with
its partial text and error, including when no text was produced. Recovery
metadata restores the error on that entry. The engine waits for running tools
to settle and retains completed call/result pairs before dropping unfinished
calls. Retrying can therefore inspect completed effects. Host polling and
reloads read the same failure as the live stream; a failed reply is not a
successful branch point.

Provider-marked transient stream failures retry the current model request up to twice by default, with backoff.
`ChatEngine/streamRetry.ts` holds only its metadata and reasoning until text or tool activity starts.
Failed attempts discard that prefix; completed earlier steps and their tool results remain intact.
Once text, tool arguments, or provider tool activity has appeared, the failure surfaces without replaying the step.
The SDK's broader `streamRetries` option can replay partial text and provider tools, so it is not enabled here.
Stop cancels the backoff, and an explicit model `maxRetries` also bounds these retries.

## What a request may change

Both providers cache a request as a prefix, in the order tools, system prompt, messages, and the newest models tie a
reply's reasoning to everything sent before it.
So a request only grows at its end.
The system prompt has three parts: the base prompt, the notebook documents and the host's standing instructions.
Each stays as it was first sent.

Whatever changes while a conversation runs rides with a message instead.
Documents a later turn admits arrive at the head of the person's message.
Data a host keeps current, such as the drafts list, the live plan or a linked legal review, is the tool factory's
`referenceData`: the session sends it with the message that follows a change, ahead of the person's words, and leaves
every copy where it was sent.
A host keeps `instructions` the same from turn to turn and puts anything that can change into `referenceData`.
Read the [2026-11-21 note](2026-11-21-data-that-changes-rides-the-message.md).

## When the engine ends a turn

A tool round can contain several parallel calls.
The normal budget is 40 rounds per model invocation, with a warning when five remain.
When at least eight of the last ten rounds were searches or reads, the engine lets research continue while it
finds fresh evidence.
Every ten rounds it asks the model to reassess whether another lookup could change the answer.
Ten recent rounds without new findings trigger synthesis even if the queries keep changing.
`ChatEngine/research.ts` compares successful results by source or content, ignoring the order of search hits.
Explicit budgets, including those of the individual notebook search agents, remain binding.

The progress estimate counts completed rounds and allows for reading new leads, checking them and writing the answer.
It can change as sources turn up and never determines when to stop.
**Wrap it up** targets the specific live reply, including its nested notebook searches.
Calls already running can finish, but calls still being generated must be skipped even if the model request
started before the button was pressed.
**Stop** still aborts the turn.

For a wrap request, a stalled search, a step limit or a repetition, the engine reserves one step for the full answer.
Tool schemas stay available for earlier calls, with `toolChoice: 'none'` to prevent new ones.
Warnings, research checks and closing instructions follow tool results and stay out of the next turn's history.

The closing step asks for conclusions, supporting evidence and any unresolved questions.
Asking for a short progress report here can waste the entire research effort.
The engine records automatic stops separately from the prose in `cutShort` (`steps`, `repetition` or `stalled`).
The live report and recovery metadata carry the reason and applicable step limit so the page can explain the stop
after a reload.
**Continue research** sends a follow-up in the same chat using the completed work.

The **repetition guard** (`ChatEngine/repetitionGuard.ts`) wraps every
tool for the turn. The same tool, the same input, the same result is a
call that taught the model nothing: the second identical result carries a
note, the third identical call is refused unrun with the reason in the
model's terms, and three refusals end the loop through the closing step.
Successful image transcriptions can be reopened from cache after compaction.
Identical readings still count as a lack of progress for the research tracker.
Inputs alone never count — a re-read after a write is normal — and a
result that carries a clock never looks identical, so the guard fails
quiet. The Google agent's mission tools sit behind the same guard
(`google/agent/lib/tools.ts`), notes and refusals only; its own step cap
ends a mission. Read the [2026-09-06 note](2026-09-06-a-turn-that-stops-says-so.md).

A **Stop** from the host is the turn's abort signal. The SDK hands it to
every tool call, and the chat wrapper (`commands/lib/chat/notebookTools.ts`)
runs the command on a scope forked with it, so the command sees the Stop as
`context.signal` — and so does every command that one composes. The engine
still waits for a running tool to settle before the turn ends, because a
tool that writes may be mid-write. So a command that never reads its signal
holds the Stop until it finishes on its own. That is the command's defect,
not the engine's: a loop that makes one call per item checks the signal per
item, as `slack:unread` does per conversation. Read the
[2026-09-23 note](2026-09-23-stop-reaches-the-command.md).

## Notes

- [2026-12-02 — as many links as the entry is about](2026-12-02-as-many-links-as-the-entry-is-about.md): every capture links each entity its owner would look it up under, with no limit of two; the wording, not a number, keeps the count down.

- [2026-11-30 — nobody waits on filing](2026-11-30-nobody-waits-on-filing.md): a chat's tag pick and every capture's rel pick run on Opus 5.5, named by profile; a speed tier at low effort was the wrong trade for work that is read later.

- [2026-11-28 — Claude clears old tool results itself](2026-11-28-claude-clears-old-tool-results.md): at 70% of the window, before Sky's own compaction, keeping the model's reasoning valid.

- [2026-11-24 — Gemini was measured by estimate](2026-11-24-gemini-was-measured-by-estimate.md): a provider without a counter of its own is measured at two characters a token, so Gemini chats were compacted at under half the model's window; Gemini now counts with Google's counter.

- [2026-11-22 — a full chat is compacted once](2026-11-22-a-full-chat-is-compacted-once.md): a request that does not fit frees a quarter of its room in one step, older tool results first and the first reading last; what it clears stays cleared; the conversation shows a line where it happened.

- [2026-11-21 — data that changes rides with the message](2026-11-21-data-that-changes-rides-the-message.md): a host's standing instructions stay the same for the whole conversation; the drafts list left the system prompt and is sent with the message after a change, so an edit no longer re-bills the conversation.

- [2026-11-21 — the chat log leaves the notebook](2026-11-21-the-chat-log-leaves-the-notebook.md): a saved chat is two files, the transcript in the notebook and its log under Sky's state, keyed by the transcript's path; chats saved before are read as they are and move on their next save.

- [2026-10-08 — one go stands for every chat](../../../../service/handler/chat/docs/2026-10-08-one-go-stands-for-every-chat.md): file grants left the chat file's `approvals:` key for a notebook-wide ledger; a chat file no longer carries grants, and nothing reads the key old files still have.

- [2026-10-05 — working context and durable failures](2026-10-05-working-context-and-durable-failures.md): retrieved source prefixes must be compactable independently of user prose, and failures must survive the same recovery path as replies.

- [2026-10-04 — admission by evidence, and context that only grows](../ChatContext/docs/2026-10-04-admission-by-evidence-and-append-only-delivery.md): a document ships on evidence, not budget room; the first assembly is a byte-stable segment and later documents arrive as additions with the person's message; a shipped document is held for the session; OpenAI reads the prefix back only with the conversation's prompt cache key.

- [2026-09-23 — Stop reaches the command](2026-09-23-stop-reaches-the-command.md): the turn's abort signal rides into the command's context; a long loop checks it per item; the page names the tool a Stop waits on.

- [2026-09-07 — files clipped into web chat](../../../../service/handler/chat/docs/2026-09-07-files-clipped-into-chat.md): a session can accept native document parts with a user message and retain their attachment metadata through recovery.

- [2026-09-07 — voice inside Chat](../../../../service/handler/chat/docs/2026-09-07-voice-inside-chat.md): externally delivered speech appends to model history and recovery without rerunning the text model; later context turn numbers include those exchanges.

- [2026-09-07 — recovery is independent of filing](../../../../service/handler/chat/docs/2026-09-07-recovery-is-independent-of-filing.md): active web chats keep snapshots under either filing preference; recovery includes full model history and host settings.

- [2026-09-07 — A blank is no value](2026-09-07-a-blank-is-no-value.md): a model's empty optional field is dropped before the approval policy and the command see it.
- [2026-09-06 — A turn that stops says so](2026-09-06-a-turn-that-stops-says-so.md): the closing step and the repetition guard.
- [2026-09-06 — nested chat files and the day's shared branch hierarchy](../../../../service/handler/day/docs/2026-09-06-videos-and-chat-branches.md)
- [2026-09-06 — conversational references become document relationships](2026-09-06-conversational-document-rel.md)
- [2026-09-06 — one Sources list under a reply, its own and the searched pages merged](2026-09-06-one-sources-list.md)
- [2026-09-05 — the chats folder is named once, in nbfs](../../../nbfs/docs/2026-09-05-the-chats-folder-is-named-once.md)
- [2026-09-05 — per-turn timing is saved before autosave, with millisecond timestamps](../../../timing/docs/README.md)

- [2026-09-05 — shared timings cover complete replies and nested research](../../../timing/docs/README.md)

- [2026-09-05 — a reason the SDK did not read is quoted, not dropped](2026-09-05-a-reason-the-sdk-did-not-read.md)
- [2026-09-04 — an answer with no body is named, not echoed](2026-09-04-an-answer-with-no-body.md)
- 2026-09-06 — `ChatSession.snapshotOnSend`: a host can have the crash snapshot written as each turn begins too, so a restart mid-turn leaves a thread that knows what it was asked ([the message a restart took](../../../../service/handler/chat/docs/2026-09-06-the-message-a-restart-took.md))
- [2026-09-03 — the cache tail moves on every tool step](../../../ai/docs/2026-09-03-cache-tail-every-step.md)
- [2026-09-01 — blessed files skip the approval round](2026-09-01-dynamic-tool-approval.md)

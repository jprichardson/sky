---
created: 2026-08-29
updated: 2026-12-18
---

# The memory store — what the assistant carries between chats

This page describes the current implementation.
The [proactive learning proposal](2026-12-17-proactive-learning.md) covers how Sky could learn from patterns across
chats and apply those lessons in other features.

`ai/memory/` in the notebook is the assistant's own cross-session memory:
one markdown file per fact, written and pruned by the assistant under a
standing license, read by every chat. It sits between two other records
and must duplicate neither:

- the **notebook** (long-term, human-curated) — always wins on conflict;
- the saved **chats** (episodic) — already hold every answer given.

Writing in the owner's name has its own [writing voice](../../../../lib/writingVoice/docs/README.md)
rules and revision examples. Memory retains preferences about how the assistant
answers the user; it does not duplicate the writing agent's lessons.

Memory is the residue: what no capture flow would take and no chat would
be re-read for. The law that keeps it small:

> Memory holds what the **user** taught, corrected, asked to remember, or
> relied on. Never what the assistant concluded — that is saved with the
> chat.

## Kinds — one meaning each

| kind        | holds                                                          | half-life                                   |
| ----------- | -------------------------------------------------------------- | ------------------------------------------- |
| preference  | how the user wants answers or behavior                         | until contradicted                          |
| glossary    | what shorthand, an abbreviation, or a nickname means           | until contradicted                          |
| thread      | an informal open loop no task or document tracks               | 14 days                                     |
| observation | a stable fact about the user's own setup no document records   | 45 days; confirmed 3× → proposed for capture |
| lesson      | what answering/retrieval strategy works or fails for this user | until contradicted                          |

"Lesson" is about *serving this user*, not domain insight. "Observation"
is about the user's own life and setup, not a fact learned from a
document. The first live week misread both — see the
[2026-08-29 narrative](2026-08-29-distiller-harvested-its-own-answers.md).

## Exclusions from automatic capture

- Figures from a document under discussion — the document holds them and
  a copy goes stale first.
- The conversation's own analysis or takeaways — that is the answer, and
  the saved chat keeps it.
- Assessments of other people — the person distiller owns those.
- Designs, plans, decisions, ideas worked out in one chat — capture flows
  own those.
- Events, meetings, tasks, anything else the notebook records.

An explicit request to remember a commitment or time-bound fact can save it as a thread, with its concrete date and context.
That request does not authorize invented details or changes to the authoritative notebook record.

## File shape and identity

Active claims are ordinary Markdown files under the active notebook's `DIR_AI_MEMORY`.
The basename without `.md` is the exact, case-sensitive ID used by the index, search, corrections and usage logs.
New notes take a `YYYY-MM-DD_HHMMSS_Case-Preserved-Summary` name from the teaching turn or filing time.
A minute-resolution notebook stamp supplies `00` seconds.
A collision gets a numeric suffix starting at `-2`.
Neither a correction nor a read renames a file, including legacy names such as `atlas-glossary.md`.

```markdown
---
created: 2031-03-10
updated: 2031-03-10
kind: preference
summary: Lead Atlas release updates with risks
source: time/2031/W11/03-10/actions/ai-chats/09-30_Atlas-Update.md
lastConfirmed: 2031-03-12
uses: 2
basis: stated
scope:
  purposes: [draft, weekly-summary]
  project: Atlas
  task: release-update
delivery: relevant
through: 2031-03-31
---

Lead Atlas release updates with documented risks to the release date.
```

- `source` identifies the teaching chat by notebook path, `/chat/source/<id>` or `chat:terminal:<start-time>`.
  A confirmation keeps it and an update points to the correction.
- `basis` may be `stated`, `inferred` or `unknown`.
  Legacy notes default to `unknown` on read, even if the old `uses` confirmation counter is high.
  Explicit saves and corrections set `stated`.
  The existing save-time distiller creates notes of unknown basis.
- `scope` lists alternative purposes and any required project, task or recipient.
  [The schema](../note.ts) defines the vocabulary.
  Unknown conditions and malformed metadata cause the reader to skip the note and the writer to refuse edits.
  An optional `through` date includes the entire last notebook day.
- `delivery` defaults to `relevant` and may be `core`.
  An optional owner `pinned` flag is independent of `locked`.
  Delivery and pinning are stored for the future selector.
  Neither reserves prompt space today.
- `locked: true` protects against every writer operation, including confirmations.
  Comments and additional YAML properties survive edits.
  A confirmation changes only the counter and confirmation date and preserves the exact body.
- Bodies are 1–3 self-contained sentences that still read months later.

## Private evidence and snapshots

[MemoryState](../state.ts) takes the active notebook's `DIR_STATE` as its root.
Opening it or reading an empty store creates nothing.
The storage API is ready for offline evaluation.
Live chat does not populate it yet.

- `ai/memory/evidence/` under that state root holds immutable, versioned JSON grouped by claim.
  Each record identifies the owning chat, zero-based turn, notebook time, original text span, content digests,
  signal, relationship to the claim, model and policy version.
  A proposal can hold tentative guidance or a contrary interpretation alongside an existing revision.
  Replaying the same span for the same claim returns the first record, including across concurrent processes.
- A citation stores offsets and digests.
  Resolving the original words requires the correct chat and unchanged dated user turn.
  The storage layer checks the speaker.
  Distinguishing pasted text from the owner's words belongs to the future learner.
- `ai/memory/history/` under that state root can keep exact private revisions keyed by ID and content digest.
  Preserving a snapshot leaves the active file alone.
  Neither private directory participates in notebook memory scans or prompt construction.

## Read side (`mod.ts`)

- `loadMemories` reads the dir straight from disk, freshest first — the
  prompt must assemble with the service down.
- Preferences render into the **Standing Memory** block of the chat
  system prompt (`renderPreferenceBlock`, 2k-token cap, frozen at session
  start for prompt-cache stability). The block stops at the first preference
  that exceeds the remaining budget. A lock protects the file from edits,
  but does not reserve space in the prompt.
- Glossary + lesson render into the query producers
  (`renderVocabularyBlock` → `ai:context:sel` / `ai:context:evolve`), so
  first-turn retrieval already searches canonical terms.
- Chat can also receive memory through ordinary notebook documents.
  Until shared selection is enabled, chat context, voice, standing prompts and query generation withhold scoped,
  time-limited and inferred notes.
  Explicit search can inspect these notes and their constraints.

## Write side

- `commands/lib/chat/memoryTools.ts` exposes `search_memories` and `remember` in both full chat hosts.
  An explicit instruction to remember is saved in the current turn, without another confirmation or waiting for chat close.
  The host supplies the memory directory, conversation source, and current message time; the model supplies only the fact.
  The result reads the saved file back and returns its text and explorer link before the assistant confirms success.
  It persists even if the conversation is later discarded.
  The standing prompt stays frozen in the current session; the tool result carries the new fact until future chats load it.
- Search returns the note with its SHA-256 revision from the same read.
  Creation checks for duplicate claims under the writer lock.
  Repeated kind, body, scope and end date return the existing note.
  A matching title or suggested slug cannot authorize a replacement.
  Corrections supply the exact ID and revision.
- `lib/notebook/enrich/distillMemories.ts` runs at chat save
  (`Chat/ChatStore/save.ts`) on Opus 5.5: the packed transcript
  against the store's index → ops `create` / `confirm` / `update` /
  `delete`. No `propose` from the distiller — a proposal printed at chat
  exit had no consumer.
- `write.ts` applies them. `MAX_OPS_PER_SAVE` (8) bounds runaway output;
  `MAX_CREATES_PER_SAVE` (3) bounds growth and counts only new files.
  Locked, missing or stale targets skip with a reason.
  Save-time outcomes render as a 🧠 line at chat exit and land in the `memory` field of the saved chat's sidecar log
  JSON under Sky's state (`ChatStore/logFile.ts`; see
  [the transcript file](../../Chat/docs/README.md#the-transcript-file)).
- Every writer shares a machine-local lock outside the synced notebook.
  Writes publish complete files atomically, new files reserve their names exclusively, and linked targets are rejected.
  Corrections, chat filing and consolidation all recheck the revision observed before planning.
  The writer also takes the Markdown editor lock before changing an existing note.
  Removed files go to Trash.
- The chat system prompt tells the model memories are notes, not the
  record.

## Consolidation (`consolidate.ts` → `sky ai:memory:consolidate`)

Consolidation runs by hand.
`--dry-run` prints the plan without applying it.
An explicit end date overrides the thread and observation age windows.
Observations with at least three legacy confirmations can still be proposed for notebook capture.
Legacy durable notes can expire after 180 days without use when ship telemetry is available.
Stated durable instructions, locks, pins and core delivery are protected from that rule.
The 15k-token store budget is diagnostic only.

The duplicate finder handles only plain, unlocked notes of unknown basis.
Accepted groups are disjoint and excluded from expiry in the same pass.
A dependent removal requires a successful survivor write whose exact revision is still present.
If that check fails, both files stay available.

## Narratives

- [2026-08-29 — the distiller harvested its own answers](2026-08-29-distiller-harvested-its-own-answers.md)

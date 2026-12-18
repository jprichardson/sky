---
created: 2026-09-08
updated: 2026-12-17
---

# Writing voice

`WritingVoice` is the shared writer for the notebook owner's personal
communications in their own voice: emails, messages, letters, personal posts,
and scripts they will deliver. UI and product copy, mockups, specifications,
documentation, sample dialogue, and other general writing stay in ordinary
chat, outside personal draft storage and voice learning. This scope also
applies when a previous turn mistakenly put that material in a draft frame.
The caller supplies grounded meaning, recipient, medium, context, and direction.
For a direct recipient who resolves to one notebook profile, each draft reads the current
[person priorities](../../../_shared-ts/models/Person/docs/README.md#the-shape-of-a-profile) as private context for emphasis.
The lookup runs again on revision. These priorities belong to the recipient and stay out of the owner's voice rules.
The writer owns expression and preserves facts, uncertainty, links, and intended
commitments. Its model has no tools or delivery authority. Chat exposes it as
`me_voice`; Outbox triage, composition, follow-ups, and Sky-authored workstream
communications call the same writer. Chat's shared system prompt routes personal
drafting and accepted revisions to this tool, including when a built-in prompt is customized.

Settings → AI → Models → By tool selects the [chat tool model](../../../_shared-ts/ai/docs/README.md) for Ghostwriter.
The draft store serves many conversations and Outbox at once.
`runGhostwriter` scopes the calling model to a single tool invocation or retry so simultaneous chats can inherit
different models without changing the shared writer.
The writer reports the resolved model and effort to the running tool call and returns them alongside the text.
Chat keeps that identity on each generated version so a later assignment change leaves earlier drafts accurate.
Restoring a version preserves its writer. A manual edit or an older draft without a recorded model has no model label.

Settings → Me → Writing style selects `ai.writingVoiceProfile` for other calls, including Outbox and writing practice.
It defaults to `default-fable-5.2-high`.
`model.ts` reads the selection and custom profile definition on every call.
An unavailable selection reports the setting to repair.
A selection saved on a built-in that was since retired is not unavailable: it runs on the built-in
that replaced it (`RETIRED_PROFILES` in the registry), and Settings shows that replacement as selected.
Settings prevents deleting
a selected custom configuration without choosing another one first.

## Notebook records

```
me/voice/
  rules.md
  drafts/<id>.md
```

Drafts are the only thing Sky learns from. A draft holds the owner's words, every
version, and what Sky learned from each change. The rules receive those lessons
when they are folded in. See
[Sky learns from drafts alone](2026-09-20-sky-learns-from-drafts-alone.md).

The rules body is the editable guide. The first draft initializes it
from existing Outbox preferences, or the default guide. Preference seeding and
linked draft checks support the [Outbox storage migration](../../outbox/docs/README.md#files-and-concurrency).
Production Outbox preference reads and writes use this same file. Reads do not cache its contents;
a change applies to the next draft in an existing session.

### Reviewed sending

[Replies from Today](../../needsResponse/docs/README.md#replies-from-today) share the Ghostwriter editor,
draft history and provider delivery checks.
Today owns the request context and delegation rules.

Sending starts off independently for each Gmail address, Slack workspace and user, and Beeper account and user.
Settings → Connections records that choice in local state through `SendPermissions`.
Reading and saving provider drafts need no send permission.
With Slack sending off, the owner can still approve a message to their own verified DM.
The Slack CLI uses the same exception when no channel is supplied.
Sky verifies the signed-in user and the DM recipient before posting.
Explicit CLI channels and workstream reports still require the switch and any separate report authorization.

For a new email, Ghostwriter preselects the sole connected mailbox with Mail access.
With several, the configured decision model chooses among them from the draft, nearby conversation and account labels.
An uncertain or unavailable decision leaves the choice open. A manual choice takes precedence across revisions.
Sending permission stays out of the decision because every mailbox can hold a private draft.

For chat, the connection switch and approval of a specific message are separate.
The Send to picker and `send_message` prepare one review of the resolved sender, target, subject and exact draft version.
Only the host can approve that review. Confirmation takes no replacement message or destination.
Terminal chat reviews the supplied text directly.
Both transports recheck the sender and permission before dispatch.
A new message goes straight to the selected provider without creating or sending an editable provider draft.

For Gmail replies, `gmailReplyTo` identifies the original mailbox, thread and message.
Older drafts can recover these from the request and Gmail read that produced the draft.
The visible card resolves the sender and subject from Gmail headers before the picker opens.
Saving a draft and sending both verify the original message and attach the same thread ID and reply headers.
Choose New email to change the primary recipient or subject and leave the thread.

For new emails, the owner can edit To, Cc, Bcc and the subject before choosing Create draft or Review email.
A leading Subject line supplies the initial subject and is omitted from the email body.
The picker checks every address in its reviewed field before consuming an approval.
For Slack, choosing a destination under Create draft authorizes a private copy in the selected account.
For a pasted link or changed name, the owner picks the resolved recipient first.
Messages with personal Slack mentions also stop for review, including private copies.
Only a unique match in a complete participant list or a verified user ID can preselect a person.
Directory results are suggestions. The owner can choose a person or explicitly keep a name as plain text.
Changing a mention invalidates the previous approval. Dispatch uses the reviewed IDs without looking up names again.
The approval binds the provider, destination and text to a draft write and cannot authorize a send.
Slack checks for another draft before saving. Gmail creates an addressed draft with an optional subject.
Both keep their draft links separate from delivery receipts.

A Slack reply carries the original message link in `slackReplyTo` across edits.
The picker can also recover an older draft's source. The link identifies the conversation and thread together.
Slack identifies group DMs through conversation metadata. A channel ID prefix alone cannot distinguish them.
Reviews bind the destination, group DM membership and any thread root. A missing root stops a thread reply.
The browser remembers the preferred reply location per account and conversation type. A fresh DM uses the main composer.
Slack has a separate draft composer for each thread, so the check for existing words includes the root timestamp.
Send deduplication covers the same person, group DM or channel across both locations.

Beeper's capture rules and its sending permission are independent.
The picker and chat tool use existing chats on the selected account.
A merged conversation can route to a different network after review, so Sky addresses only individual member chats.
The host rechecks the account, recipient and any quoted message before sending.
Beeper first returns a pending ID. Sky looks that ID up to confirm the send, keeping the reservation if the result is
uncertain. Receipts open the conversation through Beeper Desktop.
Private drafts go into an empty main composer. Outbox keeps its separate handoff.

`delivery.ts` reserves a chat draft version and target under the draft lock before dispatch.
A receipt links to the sent message. A definite refusal releases the reservation.
After a lost response or interruption the reservation remains, so a reload or another tab cannot repeat that send.
Outbox replies retain their source-specific review and handoff.

### Shared drafts in chat and Outbox

Chat and Outbox use the same draft record, mutations, editor, and learning path.
`drafts/` owns the current wording and append-only text history. Outbox items link
to the record through `draftId`; their own files retain source snapshots, review,
dismissal, and native handoff state. Draft acceptance or editing never establishes
that a message was sent. A new request after dismissal gets a separate draft,
preserving the old history.

A record exists only for a draft the owner has used: edited, asked Sky to revise,
accepted or restored a version of, approved into its app, or recorded as sent.
Until then the words stay where Sky wrote them, a chat turn's recorded `me_voice`
result or the Outbox item's own state file, and both surfaces show them in the
shared editor as an unsaved draft under a provisional id. In chat, `me_voice`
returns the draft ID and version. A revision loads the current words by ID and applies the editing instruction.
A new message needs `meaning`. Pasted words can supply `original` instead.
Sky presents a successful version unless it identifies a specific unmet instruction for another pass in that turn.
That correction keeps a new draft unsaved until the owner uses it. See
[Sky revises its own draft in the same turn](2026-10-09-sky-revises-its-own-draft-in-the-same-turn.md).
If generation fails, the chat keeps the previous words. The editor can retry the recorded edit against its draft
version and context, including after reload. Retrying runs only the writer and requires the owner's choice.
The first use saves the record with the history shown,
including an older item's original, approved pairs,
and current text, without duplicating past learning. A deleted draft file never
breaks its item or chat; they fall back to the words they hold. See
[A draft is saved when it is used](2026-09-20-a-draft-is-saved-when-it-is-used.md).

Saved drafts and branches use a UTC date/time prefix and a short Haiku-generated
summary, slugified without changing capitalization, for example
`2025-03-15_12-34-56Z_Atlas-API-Update.md`. Allocation checks filenames under a
shared lock, including case-insensitive collisions, adding a numeric suffix only
when necessary. Naming failure falls back to words from the completed draft;
it cannot discard successful writing. Existing IDs remain valid in records and
saved chat links.

The shared `WritingDraftEditor` supplies editing, revision discussions, copying,
version comparisons, restoration, and learning questions in both surfaces. The
transcript retains the wording originally shown. Each main-chat response that
quotes a writer-owned draft displays it in full: earlier appearances show their
original wording with Copy, and the latest response that shows or revises the
draft owns the current editor.
Reply-thread revisions update that current frame in place without adding a main
response. Ordinary quotations remain read-only. A recorded `me_voice` output
acquires its record when the owner first edits or discusses it, or asks for a
revision of it.

Chat continuation metadata carries draft IDs and the turn where each appeared.
Reply threads share those IDs, so a revision in a draft discussion updates its
parent frame. A separate branch copies the records instead. Each new model turn
receives the current text, including direct edits; model revisions check the
version again after generation, refusing to overwrite intervening edits.
The drafts list reaches the model with the owner's message, and only when it
has changed since the conversation last carried it. It is never part of the
system prompt, where every edit would bill the whole conversation again; see
[data that changes rides with the message](../../../_shared-ts/models/Chat/docs/2026-11-21-data-that-changes-rides-the-message.md).
Outbox's Ask Sky action opens a persistent draft discussion referencing this same
record. Linked source and workstream context is checked before and after an AI
revision, using the same follow directories as Outbox. A context-only update also
invalidates an in-flight proposal, even when its text revision has not changed.

Outbox's content revision includes the shared draft's text revision, so a chat
edit invalidates obsolete approval and save requests. Outbox writes acquire its
metadata lock before the draft lock and hold the draft lock through metadata
replacement. Direct draft mutations inspect linked Outbox state while holding
the draft lock; an in-progress or unconfirmed native handoff freezes its wording.
Later edits preserve the approved snapshot and require review before updating the
native draft. Learning metadata does not create spurious text conflicts.

Saving an owner edit captures its original, revised text and optional explanation.
An explicit explanation goes straight to learning without generating a redundant
question. Otherwise the existing optional learning question applies. AI revisions
remain proposals until the owner accepts them, using the actual conversation
direction as evidence. Restoring a version appends a new version without creating
a writing preference. Draft history retains the edits, reasons and lessons after
they are folded into the rules, and draft records survive closing or discarding
their conversation.

The browser keeps unsaved editor text independently of polling and restores it
after navigation. A newer saved version requires an explicit choice before that
edit can replace it. Read-only draft text uses `RenderedHtml` to preserve selection.

An edit is one version the owner wrote or accepted, read with the version it
replaced (`learnFrom`). That version keeps the whole learning conversation: one
question, exactly two suggested answers, the owner's actual answer, and a scoped
lesson. The draft's readable history shows the reason and the lesson under their
version. `draftEdits.ts` reads an edit from a draft; nothing stores one separately.
Its ID is `<draft id>:<version>`. Names and other source data belong only in the
personal notebook; repository fixtures must stay synthetic.

Chat learns from an owner-supplied edit or an explicitly accepted revision. Outbox
learns from saved edits and accepted revisions, preserving the owner's direction.
Sky's own wording is never evidence: a version only Sky wrote teaches nothing, and
an untouched draft has no record at all. An edit from a place that kept no draft,
the Settings page or a terminal chat, becomes a draft at that moment; saving the
same change from the same place again returns that draft. The words are saved
before any question is generated; model work does not hold up native draft
placement. Pending questions resume the next time the draft is read; failed work
waits for Retry.

The question names exact excerpts from the two versions. Its choices are
hypotheses. The user chooses one or writes their own answer; no choice is accepted
by default. The exact answer is saved before extracting a lesson, so a failed
model call can resume without asking again. Drafting uses only answered, learned
edits whose lessons the rules do not hold yet. Scope and the owner's explanation travel with each lesson; a one-off
content correction cannot silently become a universal writing rule.

Model-facing answer choices use a homogeneous array constrained to exactly two
strings. A tuple emits positional JSON Schema items that Anthropic's structured
output API rejects before generation. Keep the array shape compatible at the
provider boundary and retain the exact count in local validation; saved questions
remain ordinary two-element arrays.

## Compaction and concurrency

After eight confirmed lessons, a background pass considers up to twelve edits.
Settings and the tool also offer it explicitly. The model merges lessons
from the batch into scoped additions, or cites exact existing rules that already
cover them. Every processed edit must be accounted for. Existing rules remain
intact; only supported additions are appended. The owner can edit and consolidate
the full guide in Settings. Unanswered or failed edits remain open.

The writer must not open every draft the owner has kept. One empty file per draft
under the machine state's `drafts/learning/` marks the drafts that still hold an
open edit; every draft write keeps its own mark current, and a missing folder is
rebuilt from the drafts. A mark whose draft the owner deleted is dropped when read.

The rules revision and each edit's learning state are checked after model work. A
concurrent edit refuses the obsolete plan. One atomic rules write commits both the
additions and a `folding` receipt naming the edits it took. Their versions are then
marked `folded`, and the receipt is dropped. A crash in between leaves the receipt:
the writer skips those lessons, and the next pass finishes marking. Learning state
is saved under the rules lock first, then the draft's lock, so a fold-in never
meets a half-saved answer. Nothing is deleted; the draft keeps the lesson as
history. A second process uses the same per-notebook machine-state locks.

Settings → Writing Voice edits rules, exercises the writer, shows open edits and
their answers, and offers the fold-in. Chat and Outbox share the same question
component. Text stays selectable across refreshes, and a question remains separate
from permission to place or send a draft. The ordinary cross-origin and revision
checks apply to these local writes.

The assistant's general cross-session memory continues to own preferences about
how Sky answers the user. Writing in the user's name is owned here, so its rules
are not independently distilled into a second memory store.

## Notes

- [2026-10-09 — Sky revises its own draft in the same turn](2026-10-09-sky-revises-its-own-draft-in-the-same-turn.md).
- [2026-09-20 — Sky learns from drafts alone](2026-09-20-sky-learns-from-drafts-alone.md).
- [2026-09-20 — A draft is saved when it is used](2026-09-20-a-draft-is-saved-when-it-is-used.md).

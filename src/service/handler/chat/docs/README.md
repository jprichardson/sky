---
created: 2026-09-01
updated: 2026-12-18
---

# Chat over HTTP — a thread, its tuning, and the story of its context

Design notes for `src/service/handler/chat/` and the page that drives it,
`web/client/chat/chat.tsx` with `controls.tsx` and `context.tsx`.

Reply timing starts at prompt acceptance, includes thread creation and the
first context load, and is saved on each turn through the
[shared timing system](../../../../_shared-ts/timing/docs/README.md).

The shared agreement summary, reviewer context, sources and user decisions follow the [legal review design](../../../../commands/all/legal/docs/README.md).

## What is built

### Live plans

Short delegated work stays in its chat. `plan.ts` owns the versioned checklist,
result links, browser handoff, and queued instructions; these live in the existing
session recovery host record, including temporary chats. `update_plan` checks
action evidence against recorded successful tool calls and checks artifact paths
against their results. Completion requires a final check and no unfinished steps
or queued instructions. These checks establish provenance, not semantic proof:
the reasoning model still has to inspect documents and destination receipts.
Plans track delegated outcomes, not the searches and reads needed to answer a
question. `taskAdmission.ts` caches only plan intent for the turn. A confident
answer-only or small-action verdict refuses plan creation. Draft-only requests exclude execution.
The chat model selects a browser for an explicit request or a specific operation the connected tools lack.
Only that model sees the results of earlier calls in this turn, including unsupported operations and prior changes.
Authentication failures, denied permissions and declined actions must never trigger browser fallback.
`taskTools.ts` lets small browser tasks run without a checklist and returns any needed handoff in chat.
Only a [completed browser task](../../../../lib/browser/docs/README.md#how-a-task-runs) can verify a plan step.
A question about paused work leaves it paused. An admitted continuation or the explicit Resume control resumes it.
Admission evaluates continuation separately from the size of the next action:
retrying one source still belongs to the existing plan and its browser run.
The classifier receives step/source titles for this relationship; a question or
unrelated action still leaves paused work alone.
Requested edits to existing results, including a file's new location, can keep
`status: paused`; recording those results does not resume browser work. Local
file operations use the [shared chat tools](../../../../commands/lib/chat/docs/README.md#local-file-organization).

An instruction sent during work is durably queued. The engine finishes the
current tool, then yields only to instructions arriving during that turn;
instructions already waiting cannot suppress the next reply's tools. The HTTP
host delivers ready instructions through the ordinary message path even after
the page closes and while the checklist stays paused. A paused checklist must
not freeze the conversation queue. Stop and recovery hold individual queued
instructions instead; new messages can still run. **Send now** releases one
held instruction without resuming the checklist. Resume releases the held
queue and instructs the model to check the last action before retrying.
Recovery converts active handoffs to paused state and never replays external
actions automatically. Branches start without the parent's live plan;
deleting the messages behind later progress clears those claims. A plan also owns
an ephemeral [browser run](../../../../lib/browser/docs/README.md#credential-backed-tasks)
so 1Password authorization survives bounded browser subtasks; pause and completion
release it, and session snapshots never store its authorization.

The desktop plan shares the right panel with Context and reply threads. The
status strip remains under the chat header; **View plan** opens the mobile drawer
and remains available after dismissal. Polling preserves text selection and does
not reopen a dismissed panel. Native sign-in remains outside HTTP approval:
the plan tells the person to use the computer running Sky. A browser acknowledgment
requests a fresh check, never a credential or permission grant.

### Tasks from chat

`day:items:add` receives a self-contained action and optional context notes.
The web host supplies the **Source chat** link separately, even when the note body is empty.
Only the host controls the conversation identity.
The day page resolves both from [day state](../../../../commands/all/day/docs/README.md#task-notes-in-day-state).

`/chat/source/:id` opens a live conversation or its saved transcript. A small
`source-links` index beside recovery snapshots maps thread IDs to notebook paths.
`ChatSession.onSaved` records that mapping after successful filing and before
the recovery snapshot is cleared, including when a parent is filed for a branch.
This avoids links breaking at Save & close or after restart without filing a
temporary conversation merely because it created a task. Discarded temporary
chats and deleted transcripts report an unavailable source; the task keeps its notes.

### Reading another open conversation

When the user refers to another chat by topic, `find_chats` searches open conversations' titles and recorded messages.
`read_chat` accepts a returned thread path or local Sky link and reads the current transcript with speaker labels and a
durable source link.
The host supplies a fresh view of its sessions to these read-only tools; recovery files, tool payloads and private model
context are not a conversation-reading API.
The requesting chat is excluded, and inherited messages do not make every reply thread a duplicate search result.

Search previews are bounded discovery hints; the model must read the conversation before using it and ask when matches
remain ambiguous.
Long reads carry a content version, so changes between pages require restarting instead of mixing two transcripts.
Busy sources are marked explicitly: the response still being generated is not included.
Reading is on demand, not a subscription; a later request for the latest information needs another read.
Source messages remain attributed material, not new instructions or permission to change that conversation's documents.

### Conversations across days

Today shows every open conversation until it is closed, including chats with no new activity today.
Historical days show their filed chats and conversations with messages dated to that day.
There is one transcript: continuing and closing a chat writes back to its original file, and a new branch still files
beside its parent.
Opening from a day or its review carries a return destination; direct links without one fall back to the original day.

`ChatStore/dayActivity.ts` reads saved transcripts and live recovery snapshots without filing or enriching them.
It selects messages by their written notebook date, preserving extended hours, strips inherited turns from live branches,
and lets a live continuation replace its saved copy.
Undated legacy messages belong only to the transcript's filing day.
Temporary chats contribute no new messages to saved summaries, and a day with no messages has no chat activity to summarize.

Daily summaries receive only those dated messages before the reading budget is measured.
Their visible **Conversations active this day** section records start date, activity date, transcript home, and open/saved
status when summarized; a live chat uses the durable source link above, which still resolves after filing.
The review's Continuing chats step is informational: Save & close is optional, and open chats never block the summary.

### Writing in the composer

The composer is the editor the explorer and the journal use
(`web/client/chat/composerEditor.tsx` over `wysiwyg/`): Markdown shows as it
will read once sent, and what is sent is the Markdown. Enter sends;
Shift+Enter is the editor's Enter — a new paragraph, the next list item, a
line in a fence. A draft staged to end in a blank line — a selection's quote,
a file's "About" link — opens with an empty paragraph under it, where the
caret waits. Pasted files become clips; a dropped file is left to the
conversation's drop target.

A chat opens with the caret in the composer on a computer. On a phone the
caret waits for a tap, so the keyboard stays down until then; see
[Phones](../../../../web/docs/README.md#phones).

### Files in the conversation

Drop files anywhere in a text conversation, choose them with the composer's
paperclip, or paste a file. Each appears as a removable clip before sending;
Send accepts a file with or without a typed question. Pending files stay in
the browser. Unsent text and attachments are saved by chat ID and restored
after refresh or navigation, including before the first message. Main chats
and reply threads own separate drafts. A rejected upload keeps the draft and its clips for correction.
There can be up to ten files totaling 20 MB in one message.

`web/client/chat/chatDraft.ts` owns this browser draft, separate from the server's
conversation history. Text and the current attachment revision are written
synchronously to local storage; IndexedDB retains the files' actual bytes and
MIME types. Attachment writes run in order, and restoration must match the
revision so an older list cannot bring back removed files. Acceptance clears
only the submitted text and files. The synchronous metadata also prevents
accepted attachments from reappearing if their background deletion is interrupted.
Storage failures remain visible with a retry action; Send waits for restoration
and cannot silently omit attachments that failed to load. These drafts belong
to this browser and origin; they are not notebook records or device sync.

Pending clips sit inside the rounded composer surface, above its message row.
The files, text field, paperclip, Send, and voice control share the composer's
centered width; errors align with that same container. A count and total size
remain visible when the file grid is collapsed. Up to five files appear without
an inner scrollbar; larger collections scroll beneath the count. Images have
thumbnails and documents have format icons. Hovering a shortened filename
reveals its full name.
See [2026-09-07 — Clips belong to the composer](2026-09-07-clips-belong-to-the-composer.md).

PNG/JPEG/WebP clips offer **Mark up** before sending, including files added by drop, paste or picker.
The dialog edits circles, arrows and freehand strokes in oriented image coordinates with numbered instructions.
Done returns to the unsent draft; only Send submits the edit.
Geometry, instructions and output format are retained with the photo in the same IndexedDB revision.
File identity, rather than filename, associates marks with an attachment, including duplicate filenames and removals.
The shared `imageMarkup` geometry generates both the browser overlay and the server's transparent PNG.
The server checks dimensions against the normalized original before retaining the annotation layer.
The original bytes stay unchanged, and the retained layer is a separate `ai:image` markup input, never another reference
or an alpha mask.
Numbered instructions appear in the user message; a paired `[Markup: N](attachment-url)` link on its file clip preserves
the overlay through queued instructions, resends and saved transcripts without showing a second attachment card.
Photo edits offer PNG, JPEG and WebP; new GIF/SVG requests go through chat's image tool.
The dialog's page title names the photo and restores the current chat title on close.

The message route accepts multipart uploads with the same model and
filing settings as text messages. It reads through the console's `read_file`
implementation: PDFs and images become native model inputs, and supported
documents and spreadsheets become text under the same conversion and length
limits. These contents enter conversation history even with notebook reading
set to Nothing. Original bytes are copied to the thread's day attachments.

The accepted user message carries ordinary markdown attachment links, rendered
as clickable clips inside the same bubble as its text, with thumbnails for images. These survive reloads, recovery, filing,
and branching without a second browser-only attachment record. Recovery keeps
the native model content and attachment metadata; a saved chat or branch also
gives `read_file` the paths behind its earlier clips when it needs to reread.
Download links remain available after the thread closes. See
[2026-09-07 — Files clipped into chat](2026-09-07-files-clipped-into-chat.md).

Generated images use the same attachment store. The web host retains each
successful `ai:image` result before it reaches the model, adding browser URLs
and durable local paths for subsequent edits. Completed tool results display
immediately; the session also appends ordinary image Markdown to the assistant
reply so previews survive filing and branching without provider history.
This happens even if generation succeeds and the final model reply fails.
Only validated PNG, JPEG, WebP and GIF bytes are served inline; the original
download URL remains an attachment. Server image commands do not open a
desktop viewer. The rendering lives in `web/client/chat/chatImages.tsx`.
Photo sizing, automatic edit masks and pixel preservation belong to the
[image command](../../../../commands/all/ai/image/docs/README.md).

### Voice in the conversation

The waveform immediately after Send starts voice inside the thread. The
connecting and live call show Sky’s flowing cloud form on a voice stage, with mute,
microphone/speaker choices, background processing status, and End voice beneath it.
The text thread, live transcript, composer, context rail, and text controls
are hidden during the call. The composer remains mounted, preserving its
draft; ending voice or a connection failure returns to text. The brief
preflight read keeps the text surface visible with Send disabled until the
voice connection starts. Starting voice passes a bounded copy of the current
conversation to Sky. Leaving the chat releases the microphone and
audio connection. The former `/voice` page opens a new chat without
starting its microphone; voice auditions remain in Settings and at
`/voice/audition`. See [the voice-stage note](2026-09-07-voice-presence-in-chat.md).

Voice leases the actual chat session and uses its tool factory, approval policy,
file grants, and artifact hooks. Local documents reach Sol as native file or
image parts when needed. Drafts, reviews, attachments, links, images, tool
receipts, and plans stay in this thread; the plan and browser handoffs remain
visible during the call. Tool-time spoken intent is checkpointed for recovery,
and exact tool results join the next text turn's context. The lease prevents a
competing message and releases after running tools settle. The transport and
approval boundaries are documented in [browser voice](../../../../commands/lib/voice/docs/README.md).

A background run can outlive its call. Once the lease has closed, its own late
events are dropped (a closed or rewound chat is never rewritten), and
`fileBackgroundResult` files its result instead: it waits for the browser's
transcript handoff (up to 30 seconds) and any running turn, finishes the run's
card, and queues the findings with `ChatSession.queueContext`, which delivers
them ahead of the person's next typed message and keeps them in recovery until then (a later voice call does
not see them). A turn's end closes only its own runs, so research a call left running stays open across typed
turns, and its late output lines still reach its card; a session the chat has since replaced (a rewind) is
ignored. Save & close ends a run still open with an error saying the chat closed first.
The page keeps refreshing while any run is unfinished.

Sky uses blue and periwinkle with white wisps inside a circle. Uniform speech
pulses preserve that silhouette. Three.js uses
WebGPU when available and WebGL2 otherwise. The received audio stream drives
motion and light; transcript arrivals never animate them. Reduced motion freezes
idle movement and speech deformation while retaining a subtle light response.
Visual or analysis errors leave the call controls usable. The human models and
lip-analysis assets have been retired. See
[2026-09-08 — Cloud forms replace human avatars](2026-09-08-cloud-voice-presence.md).

Ending voice posts its transcript to `POST /chat/:id/voice` before continuing
with text or saving the thread. The route appends against the original message
count and accepts identical retries, refusing to replace newer conversation.
The transcript enters both model history and the normal recovery snapshot;
the chat's filing preference still decides what Save & close keeps.
Consecutive utterances from the same role share an exchange, with named Sky replies; older Sonny replies remain readable. An opening hello before the first user message is omitted
from the saved exchanges. Pending voice turns reappear in text if the
handoff fails, with a retry action outside the composer; uncompleted live
calls are held in the browser until they end. Text submission stays disabled
until the handoff succeeds. See [the integration note](2026-09-07-voice-inside-chat.md).

Saved voice replies omit "Branch from here…"; their retained speaker labels
also identify transcripts reopened from older calls. Completed text replies
continue to offer branching.

### Chat from selected text

Selecting a passage in one completed message offers **New chat about this…**.
It starts an independent chat with an editable Markdown quote and source link
in the composer. Send remains the user's action. The ordinary browser draft
store saves the quote before navigation, including before the first message.
The source link is attribution, not conversation lineage: this action must
never call the branch route or inherit parent turns, tools, approvals, or output
references. The naming endpoint only reserves a readable ID; exclusive,
case-insensitive reservations in the chat state directory prevent collisions
across simultaneous starts and service restarts.

### Reply threads

**Work on this…** on a completed text response opens a right-hand panel
with the original response, its replies, and a separate composer. The main
composer keeps its draft. Closing the panel leaves its agent running; the
source response shows the reply count and working or approval status.
Opening the same response again returns to the same thread. On a narrow
screen the panel fills the conversation area.

The person chooses this boundary. Messages sent in the main conversation
stay there. Tools and specialists run inside whichever conversation invoked
them; drafting and then creating a document can continue in one thread.
Reply threads cannot contain either reply threads or branches. Both routes
enforce this, beyond hiding their controls.

The thread inherits the conversation **through its source response**,
including native file inputs and tool results, then accumulates its own
history. Later parent messages do not enter that snapshot. This supports
reviewing related documents together in the main conversation and opening
a thread afterward to draft a response using the combined review.
Automatic notebook retrieval excludes a conversation's own transcript and
reply directory, plus those of its ancestors, so it cannot silently bring
refinement chatter back into its parent or a new fork.

Each chat file owns its companion directory:

```text
Review.md
Review/
  _threads/
    Response.md
  Alternative.md
  Alternative/
    _threads/
      Response.md
```

The child records `parent: { chat, turn, kind: thread, key }` in YAML.
`chat` is notebook-relative; `key` identifies the selected response and its
preceding conversation. The parent discovers its children from this backlink
and does not keep a second authoritative list. Ordinary branches keep their
existing parent format. Branches own their threads; a fork inherits no
reply-thread histories. GraphQL exposes `branches` and `replyThreads`
separately, and the day and sidebar lists show the parent conversations.

Recovery snapshots keep active threads under either filing preference.
Saving a parent files its replies too, after reserving all participants and
filing any unfiled ancestors first. Saving waits for running replies; closing
the panel does not. The parent title is pinned before the first child is
created and survives recovery, preserving the folder's identity.

A saved chat keeps this record in its log file under Sky's state, not in the notebook file
([the chat log leaves the notebook](../../../../_shared-ts/models/Chat/docs/2026-11-21-the-chat-log-leaves-the-notebook.md)).
The v2 context log JSON has two optional additions:
`statistics` aggregates this file's messages, replies, token usage, elapsed
time, model calls, and tool calls; `session` retains provider history and
host state for continuation. Statistics exclude inherited turns and child
threads. Recorded model timings include nested agents, so the turn's main
usage is not added a second time. Saved Markdown still holds only each
file's own dialogue. A conversation digest guards restoring provider history
after a transcript is edited; older files continue from their readable text.

### Text chat and thread controls

A thread is a ChatSession backed by a temporary recovery snapshot throughout
its active life, including when it will not be filed. A message is a POST whose response is the turn's event stream; the page
renders the same events the terminal renders. Around that, three things
a person can see and touch:

- **Drafts can be edited in chat.** The shared writer's drafts have a frame
  with Edit, Copy, Undo, previous versions, and **Work on this…**. The latter
  opens the response's existing reply thread, focused on the same draft ID.
  Main conversation revisions display the full draft in their response. Earlier
  responses retain their original wording; the latest response that shows or revises
  the draft owns the editor, so it moves down with the conversation even when Sky
  restyles the quote or leaves it out.
  Thread revisions update that current frame in place; the transcript keeps its original text.
  Storage, learning, and conflict behavior belong to
  [writing voice](../../../../lib/writingVoice/docs/README.md#shared-drafts-in-chat-and-outbox).
  The shared chat prompt puts each
  message draft in one Markdown blockquote during review and revision,
  including drafts destined for Slack. Introductions and editing notes stay
  outside the quote; the enclosing review quote is removed for delivery.
  Slack syntax and its decorative subject underline apply to native Slack drafts.
  The Send to picker and the per-turn `send_message` tool share
  [reviewed sending](../../../../lib/writingVoice/docs/README.md#reviewed-sending).
  `web/client/chat/chatMarkdown.ts` also renders
  older fenced Slack drafts as quoted prose when a reply finishes or is read
  back: paragraphs, emphasis, lists, and links, with the underline removed.
  Drafts already inside a quote keep that single review container. It
  recognizes Slack-labelled fences and the former subject/underline pattern
  in plain-text fences; other code stays code. Long literal lines wrap within
  the reply. Conversation text and approval payloads retain their source.
  See [2026-09-08 — Drafts are read here](2026-09-08-drafts-are-read-here.md).
  A drafted message ends the turn: the prompt places it in Gmail or Slack
  only when the request was to send or place it, or when the owner asks
  afterwards, and then with the frame's current text. A declined placement
  is a no to that text or that moment, not to the tool. See
  [2026-09-29 — A draft ends the turn](2026-09-29-a-draft-ends-the-turn.md).
- **Text stays selected through background refreshes.** Completed replies
  and rich approval previews use the
  [shared HTML renderer](../../../../web/docs/README.md#text-selection-and-rendered-html).
- **A reply reads as rendered markdown while it is written.** The line
  under the caret is shown as it will read once finished: an opened bold,
  italic or code span closes where the text stops, and a link shows its
  text until its address arrives (`settleStreamingMarkdown` in
  `web/client/chat/chatMarkdown.ts`). The page redraws only the block being
  written (`RenderedBlocks`), so a selection in the blocks above it holds.
- **Stop replaces the send arrow while a reply runs.** `POST /chat/:id/stop`
  aborts that thread's model request and releases pending approvals, including
  from a reloaded page. The partial reply is kept with a stopped notice in
  recovery and the transcript. Completed tool results remain in model history;
  unfinished calls and approval requests do not. The command behind a running
  tool receives the Stop as its context signal and ends at its next check; a
  tool already writing that cannot abort must settle before another turn can
  begin. While one still runs, its chip reads Stopping and the button names
  the tool it waits on. Context preparation
  checks cancellation before generation. Closing the browser stream alone
  does not stop a turn: navigation and connection recovery still follow it.
- **Progress and the queries behind a reply.** A compact activity row sits
  below the message while context is gathered and the reply is prepared.
  Its wording follows the stage; quiet reading and thinking waits vary
  their wording every eight seconds, with elapsed time across the turn.
  Tool output and approval cards speak for their own waits. **GraphQL
  queries** opens the full context query set, with selectable code and a
  Copy query action. The disclosure stays open through streaming and turn
  completion, and is also available in the Context timeline. The session's
  `context-queries` event carries the set as soon as it is known; the thread
  read-back merges that live set with saved context-log entries. Reused
  queries are labeled as context carried forward, not new executions.
  Queries returning no files remain recorded. See
  [2026-09-06](2026-09-06-queries-beside-the-wait.md).
- **Model and effort.** One centered summary above the
  composer opens a connected panel upward, where model and effort share a row.
  A chat reads what its model holds: the reading budget is all the model's
  window leaves once the prompt, the tools and the reply have room, and nobody
  chooses it ([2026-11-22](2026-11-22-a-chat-reads-what-its-model-holds.md)).
  The service reports the last model request plus its reply as `heldTokens` with each reply and on `GET /chat/:id`.
  A new web or terminal chat opens on the Chat role's preset (GPT 6.1 Sol on the Ultrafast tier as shipped).
  The Thinking role still writes the chat summary when the chat is saved.
  Built-in presets differing only in effort share one model choice, while custom named presets stay distinct.
  A chat's effort is `default` (inherit its preset) or an explicit supported level.
  The optional `ai.chatEffort` starts new chats with an override so other uses of the same preset keep their effort.
  Switching models clears the override. Returning to the starting model restores the starting effort.
  **Make default for new chats** and Settings write `ai.roles.chat` and `ai.chatEffort` together.
  Undo checks the current choice first so it cannot overwrite a later change in another tab.
  The browser remembers only choices for the last five ordinary chats, counted on the first accepted message.
  Three uses of the same alternative model or effort on the default model briefly surface the action beside the
  collapsed picker. Temporary chats, follow-ups and branches do not count.
  Recovery, saved reopen, branches, and reply threads preserve the chat's override. Every
  turn's log entry carries one `settings` object — the model, preset,
  effective effort, and reading budget it ran under — stamped before the
  reply, so a failed turn, and the snapshot written while the answer runs,
  keep it; editing a preset cannot rewrite reply provenance, and a chat
  whose settings changed along the way reads turn by turn. Logs written
  before the object were rewritten into it. The file's YAML header names
  no provider or model any more; the per-turn record owns reply provenance
  ([2026-09-16](2026-09-16-every-turn-keeps-its-settings.md)).
  Model and effort become fixed when the first
  message is accepted. The panel remains viewable with disabled controls and an
  explanation; unsent drafts remain adjustable. Branches and reply threads inherit
  the lock before their first own message. Snapshots also retain the actual model
  configuration so changing or removing a global preset cannot switch the provider
  beneath an existing conversation's file references and model history. Older chats
  recover their last recorded settings; filing preferences remain adjustable.
  A request that cannot hold what the chat has read is compacted. A line in
  the conversation and a notice in Context record it; the [chat model](../../../../_shared-ts/models/Chat/docs/README.md#fitting-a-conversation-to-its-model)
  owns request counting and compaction, including tool-loop growth.
  Every message POST carries `{ message, profile, effort, saves }`
  captured from the composer, including connection retries. These choices
  are required (effort may be omitted by older clients): a client that omits
  the original choices must reload, and an unknown
  profile is refused before context or model work. A page loaded before the
  slider went still sends `contextTokens`, and the routes ignore it.
  The routes reserve the turn before restoration or construction, build a
  new thread with its request's choices, and require subsequent messages to match
  its fixed model settings. A mismatch returns 409 with the current settings before
  storing uploads or invoking tools. The same rule covers queued instructions and
  voice transcripts. Server defaults cannot override the first message. Send waits
  while the composer loads or applies settings.
  `GET /chat/:id/settings` answers the
  tuning — the thread's own, else what was chosen before its first
  message, else the host's defaults.
  `POST /chat/:id/settings` with `{ profile?, effort?, saves? }`
  changes unsent drafts; after the first message it accepts identical model
  settings and filing changes only. `modelSettingsLocked` in the response tells
  the composer which controls are available. A model whose window leaves
  nothing for the notebook (`contextTokens: 0` in the settings) keeps it
  closed. No baseline
  is gathered, no question is turned into queries, the model answers
  from the conversation and the tools it calls, and the context prompt
  says so outright rather than showing an empty activity block. The
  gather line reads "not reading your notebook", the Context panel says
  the notebook is closed, and each turn
  enters the story as "Notebook closed". The rule lives in the context
  model, and the terminal can ask for it: `sky ai:chat --ai-no-context`
  (or `--ai-max-context 0`) starts closed, fetches nothing, and says so.
- **The context, turn by turn.** The Context panel opens with the story:
  the notebook read at the start (files found, how many fit),
  what a later question brought in, what the budget pushed out to make
  room, what the model read by tool, and the step under way while a reply
  is prepared. `GET /chat/:id/context` carries it as `log`, derived in
  `timeline.ts` from the session's context log — each entry ships only
  its change, never the universe again.
- **What the model sees now**, below the story, folded: every document in
  context with its tokens, what was left out and why, and the hand on it
  (pin, drop, let back, pin a file by path). As before.
- **A thread outlives a restart.** Every completed turn snapshots the thread
  to the state directory, as the terminal does. When the service starts it
  reads its own snapshots back — a thread id in the name, never a
  terminal's pid — and every one becomes a thread again: in the day's list
  and the rail with its turns on the page at once, its context restored at
  its next message, and the same model and filing preference.
  The restore renders the system prompt again, which Fable 5.2 refuses for a reply it already gave:
  see [Fable 5.2 refuses a chat that was reopened](../../../../_shared-ts/ai/docs/2026-11-09-fable-5-2-refuses-a-reopened-chat.md).
  Recovery includes the full model history with tool calls and results and
  answered approval cards, including the exact edited calendar drafts; a
  continued saved chat keeps its file identity. Only ending a thread removes
  its snapshot. A stop mid-turn preserves the unanswered message and all
  completed turns. A browser continuation whose thread cannot be restored
  is refused before a new session can silently replace it. See
  [2026-09-07](2026-09-07-recovery-is-independent-of-filing.md).
  Recovery and saved-chat reads parse in a worker with a ten-second deadline;
  a slow snapshot is logged and left intact while other snapshots continue.
  New snapshots keep provider history and host state in the existing
  `CONTEXT-LOG` JSON `session` field. Older YAML recovery fields still read.
  See [2026-09-10 — recovery cannot block HTTP](2026-09-10-chat-recovery-blocked-server.md).
- **Branch from here.** The response's options menu offers it. The branch is a thread
  that keeps the turns through that reply and goes its own way after them;
  on its page the inherited turns read dimmed, then a line says where it
  came from and from which turn, and the thread it left carries a line
  where the branch left. Branching writes nothing: the branch is a thread
  like any other until it is ended. What it does pin is the family's name
  on the thread it left — the titler over the shared turns, or the name
  the thread already had — so the folder the branch will file into is
  known; the parent keeps that name when it saves. `POST /chat/:id/branch`
  `{ turn, key? }` answers the new thread's id and the parent key it carries.
  The service supplies that reference on completed turn frames and thread
  read-back; the page never counts interrupted replies as branch points.
  The key identifies the conversation through the selected reply, surviving
  snapshot formatting while rejecting missing or changed history with a
  recovery message. A refused branch keeps the page's messages intact.
  Existing tabs can still use the original `{ turn }` request when that turn
  exists. The optional key strengthens validation for updated pages without
  forcing older pages to reload. See the
  [compatibility correction](2026-09-07-existing-tabs-can-branch.md).
  See [2026-09-07](2026-09-07-branching-after-an-interrupted-reply.md).
  When a branch is ended and saved, a parent that has no file yet is filed
  first, lightly (its pinned title, no tag, rel or memory work), and goes
  on talking into that file. It goes on its day's log then, since later
  saves write back and never log. Its close finishes the save even with no
  message after the filing: a resumed file without its summary is never
  left as it is. The branch then files beside it, in the
  folder carrying the parent's name, holding only its own turns and its
  parent key. The rail lists a day's branches under the chat each left.
- **Delete from here.** A question's options menu offers it, on the page
  only. The thread is kept through the reply before that question, and what
  follows leaves: the turns, their context log entries, the model's own
  history, the tool runs, the answered cards, usage and timings. The
  recovery snapshot is rewritten without them at once. The question's text
  returns to the composer unsent, after anything already typed there.
  `POST /chat/:id/unwind` `{ turn, key? }` keeps the thread through reply
  `turn`, named by the same key branching uses, so a page showing an older
  conversation deletes nothing. `turn: 0` keeps nothing: the snapshot goes
  and the id holds only its tuning again, as before its first message. The
  thread is rebuilt the way a restart rebuilds it, from the state through
  the kept reply, under the same id and start time. Three kinds of turn
  cannot go, and the route says which in words: turns already in the
  thread's notebook file, turns a branch inherited, and turns that a branch
  or reply thread still open was made from. The read-back carries `fixed`,
  the count of messages at the head that the first two cover, and the page
  offers no delete on them. Nothing in the notebook is rewritten. What tools
  already did stays done; the confirm names each approved call among the
  turns that go. See [2026-09-20 — delete from here](2026-09-20-delete-from-here.md).
- **A saved chat opens to continue.** Continue chat in either day list opens a thread
  whose session writes back to its file — `POST /chat/open` `{ chat }`
  with the path relative to the notebook root; opening the same file again
  finds the same thread. Its turns are on the page at once, its title is
  the saved one, the composer reads "Continue this chat…", and a branch
  from one of its replies is the retroactive case: a new chat from a
  morning's conversation, this afternoon. While the chat is open, its title
  in the day lists opens the conversation; once closed, the title opens the
  notebook document. The conversation header offers **Open document**.
  See the [day's document navigation](../../day/docs/2026-09-08-saved-chat-document-links.md).
- **A name for the thread.** The fast model names the opening question
  alongside the reply; a branch uses its first own question. The header,
  day lists, and browser tab (`sky:chat - <subject>`) follow that subject,
  with the full first message as the fallback. Existing saved titles stay
  fixed; a new file's `summary:` is chosen independently at save.
- **A tool call that needs a go.** The page offers every tool the terminal
  offers. Command tools use the decorator's `needsApproval`.
  The host registers `send_message` for explicit approval on every call.
  Both sending and [Gmail Trash](../../../../commands/all/google/email/docs/README.md) use plain text for the review
  so message content and untrusted headers cannot format the card.
  For a Gmail batch the page submits the checked row indices. The server validates them against the pending card
  and retains the approved selection in the thread. A restored card is a record of consent, never a new grant.
  When the model calls a gated command tool — save a Slack draft, build a
  Google Doc, create a decision — the turn holds, a card appears in the
  thread with the call as the tool describes it (its own `formatApproval`,
  else the input's fields), and two buttons: Allow, Not now. The answer
  goes to `POST /chat/:id/approvals/:approvalId` with `{ approved, revision?, selected? }`. The turn
  resumes with it — an approved call runs, a declined one is reported to
  the model as declined and recorded in the story as such. The card stays
  in the thread once answered, settled (allowed or declined), before the
  reply it preceded: the thread keeps `answered` with each call's position,
  so a reload shows the record too. A Slack message reads on the card as
  it will read in Slack (its marks rendered, `slackMarkdown.ts`).
  Other rich previews render as Markdown, with Raw showing the text as sent. The stream
  carries `approval-request` and `approval-answered`; a page that opens
  while a call is held finds it in `GET /chat/:id` as `pending` (with
  `busy`) and follows the turn by re-reading the thread until it settles.
  The day's list shows such a thread as `waiting` with "needs your go".
- **Calendar invitations and updates.** The calendar tools prepare and read
  receipts without asking. Creation approvals show an editable meeting draft
  using the `/schedule` composer's controls, followed by the creation receipt and
  Calendar/Zoom links. Updates retain their before/after approval summary. See the
  [calendar workflow](../../../../lib/calendarScheduler/docs/README.md#chat-and-voice).
- **Tool progress and inspection.** The engine emits `tool-execution-start`
  as streamed arguments begin (`preparing`) and immediately before execution
  (`running`), then `tool-execution-end` with the result or error. The routes
  correlate these by provider call ID, keep `ToolRun` records on the thread,
  and stream `tool-updated` frames. This makes silent tools visible before
  they finish and keeps repeated calls of the same tool separate. The chip
  shows phase, completion status, and elapsed time; every chip expands to
  parameters, result, error, and any command activity. An expanded inspector
  stays open through completion and preserves text selection during polling.
  `callSubject` provides a short input summary beside the tool name. Once a
  Google tool has run, its `ToolRun` also carries the `account` its result
  reports (`runAccount`), or how many accounts a listing covered. The chip
  and the folded row both show it right after the tool's name.
  Google Agent's expanded inspector also shows its recorded model, profile,
  and effective effort. Older calls use their timing summary and explicit
  effort argument; missing historical settings remain labeled not recorded.
  Calendar preparation calls share one expandable activity row even while a reply
  is running. Its labels come from scheduler results: a ready draft, missing
  details and an unsupported request are distinct from a created event.

  Progress is a shared engine contract: new tools require no individual UI
  wiring. `ToolProgress` merges local execution and provider stream events,
  including provider-run tools, approval waits, and failures before execution.
  Late stream callbacks cannot restart a completed call. When a turn exits,
  any call still open ends with an incomplete-result error instead of leaving
  a running indicator behind. Timers keep displaying seconds past one minute.

  Command output still arrives through `toolOutputSink` as `tool-started`,
  `tool-line`, and `tool-finished`; it enriches the matching run with activity.
  A command boundary cannot finish an engine-tracked tool before it returns.
  `summarizeToolRun` uses the fast role for a short completion summary when
  there are multiple lines. The later step-end `tool-call` record merges into
  the existing call instead of creating another chip.

  Inputs, outputs, errors, and timings are persisted in recovery host state
  and returned by `GET /chat/:id`. Dedicated credential fields are redacted
  from the inspection record without changing the arguments sent to tools.
  Older snapshots recover arguments and results from provider message history
  when available, without inventing timings. Unfinished recovered calls are
  marked interrupted. Filed context logs remain concise digests; the recovery
  snapshot holds the detailed record. Parameters show what the caller passed,
  not additional context a tool loads internally.

  What a tool said is read, not echoed (`toolLines.ts`, `toolLinesView.tsx`,
  `toolLines.css`). A line that begins with `→` is a call the tool made of
  its own — the name, and what it asked on the line or dedented from beneath
  it; the older JSON form is read too, a record cut mid-way as far as it
  goes. Every entry is a card: a call carries its name and what it asked, a
  query as a block colored by token, a notebook file as a link to its page;
  any other line is the tool's words, several paragraphs as markdown. The
  cards flow with the page and the fold above closes them. Parameters and
  result go through `FieldsView` — field by field, a string as its text, a
  `graphql` string as the colored block, a list one item per line, anything
  nested as JSON — so no escaped query reaches the page. `ai:research`
  narrates its calls this way (`describeCall` in `research/lib/narrate.ts`,
  the query as graphql-js prints it); a tool that narrates its own calls
  prints the arrow, the name, and the input whole. See
  [2026-09-03-tool-lines-on-the-page.md](2026-09-03-tool-lines-on-the-page.md).
- **Failed replies survive refresh.** Error and partial reply persistence is
  owned by [ChatSession](../../../../_shared-ts/models/Chat/docs/README.md#fitting-a-conversation-to-its-model).
  Polling and recovery show that same assistant entry, with a reply card below any partial text.
  The latest failure offers Retry reply or links to the required connection in Settings when an API key is missing.
  On return, the card can offer Retry reply as soon as the key is available, without a request to the provider.
  A failed assistant entry cannot be a branch point.
- **The message a restart took.** Every active thread's snapshot is written
  as each turn begins as well as when it ends (the session's
  `snapshotOnSend`, always enabled by the web host), so a service that
  dies answering comes back knowing what it was asked. On restore a
  snapshot ending on the person's message has that message set apart
  (`interrupted.ts`): the thread lists as failed with "sky restarted while
  replying — send it again", `GET /chat/:id` carries it as `interrupted`,
  the page shows it where the exchange would be with a Send again, and the
  next message on the thread clears it. The model never sees the
  unanswered turn; a resend is a fresh turn.
- **The page waits through a restart.** A turn's stream carries a
  `heartbeat` frame every ten seconds when nothing else is said, so the
  page can tell a thinking model from a dead connection: silence past
  twenty-five seconds is a lost connection, however the socket looks (a
  reload in place leaves it open and mute). The page then waits for the
  service the way the terminal does — the ninety-second schedule of
  `fetchWithConnectRetry` — with "sky is restarting" where the reply
  would be, and takes the thread as the service holds it once it answers:
  a turn still running there is followed by the poller, one that finished
  is shown, and a thread that came back without the message, or not at
  all, lost its reply to the restart and says so under the message. A
  message the service never received (the send itself failed) waits the
  same way and goes out once the service answers. `turnStream.ts` holds
  the frame reader, the silence deadline, and the wait.
- **What a reply cost, in tokens.** The engine sums the SDK's usage over a
  turn's steps and approval rounds; the session puts it on the turn report
  and the turn's context-log entry (`usage`). The routes keep each reply's
  counts with the thread (`usage` on `GET /chat/:id`, by turn index) and
  send them on the `turn` frame with the profile that answered. The page
  keeps the model, token usage, and timing under **Reply details**, closed
  by default beneath each completed reply. Opening it shows labeled
  values grouped into Tokens and Time; cached input is identified as part
  of total input. Errors remain visible beside the reply. The terminal
  prints its usage line after each reply. Every model call also lands in
  the usage log, under the command making it; `sky ai:usage` rolls the day up
  ([2026-09-05](../../../../_shared-ts/ai/docs/2026-09-05-usage-meter.md)).
- **Whether the thread is filed.** The header's one-click Temporary switch
  sits beside Save & close / Discard. Temporary adds a subtle violet tint;
  the close action reserves its width so toggling never shifts the switch.
  The preference
  controls the final archive and save-time learning, and can change until
  close. Saving a new chat also logs its transcript link in the starting
  day's Complete list, under Personal or Professional as Jev reads what
  the chat was about, leaning Professional (`lib/chatDayCategory.ts`).
  Personal needs Jev to be fairly sure, so a mixed or unclear chat stays Professional;
  without an answer, the configured default category stands.
  A long chat is judged on its opening and ending.
  An explicit CLI category wins.
  This choice only places the day entry; it adds no category metadata to the chat.
  The page confirms logging or reports a day-file failure alongside the saved
  transcript. Resumed chats retain the store's existing rule of skipping
  another day entry. See [2026-09-07](2026-09-07-saving-includes-day-logging.md).
  Both choices keep temporary recovery snapshots during the active
  conversation. The settings routes carry `saves`; changing it updates the
  snapshot immediately, and restoration keeps that choice. For Temporary,
  the end button reads Discard, the list marks it "not saved", and ending
  removes recovery without a transcript, day entry, memory, or person facts.
  Discard is the explicit end of an active conversation; a server restart
  is not. See [2026-09-07](2026-09-07-recovery-is-independent-of-filing.md).
  The end button shows once the thread holds anything: a turn, a message a
  restart interrupted, or a draft in the composer. With no turn there is
  nothing to save, so it reads
  Discard whatever the filing choice. Discard then forgets the draft and the
  tuning chosen for the thread, in the browser and in the service. Every
  thread the service ends takes its browser draft with it, reply threads
  included. See [2026-09-13](2026-09-13-discard-what-was-never-sent.md).
  Ending a thread returns to the day or review it was opened from.
  The header's back button names that destination and goes there too.
  A direct link without a return destination falls back to the thread's original day.


The `timeline.ts` derivation: the seed entry counts what the baseline
gathered (the deduplicated universe, never the raw sweep sizes); a grown entry lists the documents its queries added (cut ones
included, marked) and the documents kept before that the budget cuts now;
a quiet turn carries the previous cuts forward, so a document cut two
turns ago is not pushed out again; a broken turn keeps its errors.

- **A go you already gave is not asked for again, in any chat.** Both hosts
  share one ledger of granted files, `state/ai/file-grants.json` under the
  user data dir (`commands/lib/chat/fileGrants.ts`, read through
  `SessionBlessings`): any Allow on a file-scoped card and any file a tool
  reports as created are recorded there, for every chat on every host; a
  Google file reference pasted into a message blesses that file for the
  process only. The tool approval config consults it, so a granted call
  runs inline with no card. Deleting a key from the file revokes the grant.
  A tool may also exempt calls outright (`needsApprovalFor`) —
  `google_agent` runs create-only and read-only missions without asking on every surface
  ([2026-09-03](2026-09-03-the-go-you-already-gave.md),
  [2026-10-08](2026-10-08-one-go-stands-for-every-chat.md)).

### Ask first whether a message needs the notebook (experimental)

With the Experimental switch "Jev preflight for notebook context" on, a
web chat turn asks TypeSafe's Jev before reading the notebook
(`_shared-ts/models/Chat/ChatContext/preflight.ts`): before anything has
been read, whether the message needs the notebook at all; after a
reading, whether it needs additional notebook records beyond the information
already available. Both questions distinguish missing notebook information from
user-provided facts and work handled by file or connected-service tools. The
host adds a bounded summary of the current plan, pending actions, and known
resource locations; recent message excerpts are explicitly incomplete.
A skipped turn reads nothing new: the first turn tells the model
nothing was read for this message, a later one keeps the last assembly
and runs no query. The verdict, and which question it answered, is
logged on every turn it ran. The check is a saving, never a gate: a
failed check reads as usual. See
[2026-09-17](2026-09-17-ask-first-whether-a-message-needs-the-notebook.md).

## The rules it lives by

- Model settings are fixed after the first accepted message, including after a
  failure, restart, or branch. A new independent chat is required to change them.
  The settings and message routes both enforce this; disabling controls alone
  cannot prevent a stale tab from changing the provider.
- Each turn records the actual model, effort and selected allowance it used.
- A reply the chat was compacted for says so. The line sits at the foot of
  the reply while it is being written and above it once it is done, with what
  was cleared in counts; the note under the reply says nothing is lost. See
  [a full chat is compacted once](../../../../_shared-ts/models/Chat/docs/2026-11-22-a-full-chat-is-compacted-once.md).
- The host's instructions are the same on every turn of a conversation. Data
  that changes, such as the drafts list, is the tool factory's `referenceData`
  and rides with the message after a change: text in the system prompt is
  ahead of the whole conversation, and a change there bills all of it again.
  See [data that changes rides with the message](../../../../_shared-ts/models/Chat/docs/2026-11-21-data-that-changes-rides-the-message.md).
- A held call waits as long as it takes; there is no timeout. Closing the
  page does not answer it — the thread stays busy until someone does, or
  the service restarts.
- A go on a file-scoped call stands for the file in every chat, on every
  host: the file grants ledger. Deleting its key is the revoke.
- The wire never carries the whole universe twice: the stream carries
  counts, the context route carries the current records and the story's
  changes.
- The count shown anywhere is the latest assembly's. A pin or a drop
  reassembles between turns without a log entry, so the routes
  read the last rebuild report before the log.
- A closed turn still logs: zero kept under a zero budget is how the story
  tells "read nothing on purpose" from a recording gap. It is not the
  terminal's `/no-context`, which drops the universe but lets later
  questions query; Nothing queries nothing.
- Tool runs live with the thread, not the transcript: they are the
  page's record while the thread is held, as the cards are. The context
  log's tool records stay the saved trail.
- A run keeps its newest 400 lines; a mission narrates for an hour and
  the end of the story matters more than its middle.
- Not saved is about what stays behind after Discard, never about what
  the thread may read or do, or whether an active conversation survives
  a restart. Snapshot writes are serialized; close waits for them before
  removing the copy.

## Verified

- 2026-10-04 — the Context story lists documents that joined the context from the baseline beside the query diff (`added` on the turn log); what is admitted and how later documents are delivered is ruled in [ChatContext](../../../../_shared-ts/models/Chat/ChatContext/docs/README.md).
- 2026-09-23 — a chat returns to its day. Route test: a saved chat opened
  to continue reports its day on the thread. Browser test on the real day
  page: a chat continued from an earlier day names that day on its back
  button, and Save & close lands on that day with the save noted there.
  Live: a chat saved two days back, opened to continue as a temporary
  thread, read "‹ Mon, Sep 21" in the header, and Discard landed on that
  day's page with the notice; nothing was written.

- 2026-09-20 — delete from here. Route tests on real sessions with a
  scripted model: a delete from the second of three questions leaves one
  exchange with only its runs, usage, timings and queries; the snapshot
  holds the kept question and neither deleted one; the next message reaches
  the model with the kept tool result and without the deleted questions. A
  delete from the first question removes the thread and its snapshot and
  keeps the id's tuning. Refused: a stale key, nothing after the point, a
  turn running, a branch or reply thread still open after the point (named
  in the answer), turns a branch inherited, turns already in the file. On a
  saved chat continued for two turns, the unsaved last turn deletes and the
  rest saves through the write-back gate. Browser tests on the real page:
  the confirm under the question with its counts, the faint region, Escape,
  the question joining text already in the composer, the next message
  continuing, the refusal linking an open branch, an emptied chat, no offer
  on saved turns, and the approved call named in the confirm.

- 2026-09-18 — the preflight's second question for follow-ups, after a
  day of verdicts showed the first one reading nearly everything.
- 2026-09-17 — the preflight: a skip, a read, a skip, and a failed check
  in one session test; the timeline, log, and settings-route tests beside
  it. Live: a haiku request skipped at 1% in 422 ms; a calendar question
  read at 98%.

- 2026-09-17 — session tests: a turn after the model, effort, and reading
  budget changed logs each in its own `settings`; a failed turn's entry
  still names its model and budget; the snapshot written before the reply
  carries the settings of the turn in flight; the serializer keeps a zero
  budget; the context stamps a closed turn's entry and opens one for a turn
  that logged nothing; a restored snapshot's replies read model and effort
  from `settings`. All chat suites green (337 tests). On disk: 58 files,
  232 turns rewritten from loose fields into `settings`; every other line
  byte-identical to its backup; the live service restored all threads
  from the rewritten snapshots and shows their per-reply model and effort.
  Header: a saved transcript reparses with no `model` or `provider` key
  (store test); the session profile carries no provider at all.

- 2026-09-13 — route test: ending a thread tuned before its first message
  drops the tuning and answers nothing saved; an unknown id still refuses.
  Browser test on the day page: each kind of item opens as an unsent
  temporary draft; one is discarded before sending (setting, draft, and
  thread all gone); each is then sent from the composer and discarded
  after the reply.

- 2026-09-08 — a tool's lines read as cards: parse, compact, dedent, and
  token tests on the page's reader; `describeCall` tests on the research
  narration; headless captures over synthetic threads (the older cut record,
  the new narration, a running chip) in light and dark.

- 2026-09-08 — draft rendering tests cover legacy and labelled Slack fences,
  quoted drafts with commentary outside, preserved code, and inert HTML.
  An isolated browser regression checks
  desktop and mobile wrapping, selections across paragraphs and polling,
  mouse dragging through a refresh, changed replies, completed turns, and
  reloads.

- 2026-09-07 — an isolated Chromium check using the real client and mocked
  responses preserves selections through repeated sidebar refreshes,
  including a mouse drag across a refresh, a range spanning paragraphs,
  and a rich approval preview. Active thread polling preserves selections
  when it returns unchanged HTML; changed reply HTML still updates.

- 2026-09-07 — a restored chat accepts the original turn-only request from
  an existing tab and creates a branch with the exact inherited conversation;
  a turn beyond the recovered history remains refused.

- 2026-09-07 — branching survives a disk restore and resend after an
  interrupted exchange. HTTP checks reject missing or changed branch
  references, including an in-range turn with the same reply text under a
  different question. A browser test closes the reply stream mid-answer,
  recovers a shorter server history, sends again, and branches at server
  turn 2 while three replies remain displayed; a refused branch preserves
  the page and its partial text.

- 2026-09-07 — web save defaults exercised through HTTP against a temporary
  notebook: save writes the transcript and a resolving day-file link in the
  default category, discard leaves the day untouched, and a missing day file
  returns a logging failure while preserving the transcript.

- 2026-09-07 — fresh route instances restore from real disk snapshots under
  both filing settings, including exact model history with tool results and
  provider metadata, conversation, notebook universe, model, and budget.
  Changing settings on a restored thread before its first message preserves
  its history through another restart. Discard removes the snapshot and
  leaves no filed transcript. Missing browser continuations are refused;
  interrupted snapshots remove only the pending message from model history.

- 2026-09-06 — saved branches on the parent: after a branch files itself
  beside its parent, the parent thread's body lists it with the turn it
  left after, and the page marks it under that reply — a mark that opens
  the saved chat as a thread (`chatRoute_test.ts`, the branch test).
- 2026-09-06 — one Sources list: a saved chat whose reply named its own
  sources and had the searched pages appended shows the body without either
  list and one "Sources · 20" fold, on reload and as the reply finishes
  ([the note](../../../../_shared-ts/models/Chat/docs/2026-09-06-one-sources-list.md)).
- 2026-09-05 — each message carries its model, reading budget, and save
  preference: new and existing threads use them before the model runs;
  restored threads keep the conversation and honor the next request's
  choices. Missing, malformed, unknown, and incompatible settings fail
  before construction. Competing messages and settings changes cannot
  replace the choices of a turn being constructed (route tests). An
  isolated browser check confirms that Send waits for initial settings
  and an in-flight selection, preserves unsent text while waiting, and
  retries a failed connection with an identical message and settings.

- 2026-09-05 — the usage line: a scripted model that reports usage over two
  approval rounds sums into the turn's counts (engine test); the turn frame
  carries the counts and the profile, and the thread reads them back by turn
  index (route test).

- 2026-09-05 — the budget slider: on the real page, a slow click, a quick
  click, a drag and an arrow key each post their stop once, in order, and
  the strip follows; the Cerebras Qwen profile ends the slider at 50k with
  the stops past it grayed. Route tests: the window rides on the choice, a
  300k choice on the small-window model drops to 50k while 25k stays, the
  wide model takes 300k again, and a live thread switched to the
  small-window model has its budget lowered and its context reassembled
  within it. Shared helper tests: the stops, the nearest stop, the cap
  behind a window (131,072 → 79,257) and the fit.
- 2026-09-03 — historical Not saved behavior, superseded by the
  2026-09-07 recovery rule: a thread set not to save before its first message
  answers the setting, keeps no crash copy after its turn while a saving
  thread beside it does, is listed as not saved, and ends with nothing
  saved and the thread gone; a saving thread turned off loses its copy at
  once and, turned on again, writes one with its next turn; a setting that
  is neither true nor false is refused (route tests).

- 2026-09-03 — the fold: the scripted run's summary line follows finished
  on the stream and settles on the run (route test); the sink asks the
  summarizer once per ended run with its lines and how it ended, reports
  its line after the end, asks nothing for a one-line run, and reports
  nothing when the summarizer has nothing (sink test). Live on the page,
  notebook closed, a message that runs the day's items: the run folds
  the moment it ends with its last line as the label, the fast model's
  line replaces it a second later, a click unfolds the fifty-nine lines;
  on a turn whose one-word reply beat the line, the page's follow-up read
  picked it up.

- 2026-09-04 — the page waits: a held turn's stream carries heartbeat
  frames while it waits, all before the turn frame (route test); frames
  come off a stream whole however the bytes split, a stream that falls
  silent ends as a Silence, and the wait for the service runs its schedule
  through refusals and a 503 to the first answer, says gone on a 404, and
  gives up after the schedule (turnStream test). Live: a sixteen-second
  turn carried a heartbeat at ten seconds between its text frames; on the
  real page a not-kept turn was streaming when a server file was saved —
  the reply stopped, the line read "sky is restarting · 14s", the service
  answered without the thread, and the message read "turn failed — sky
  restarted while replying, and this chat isn't kept. Send it again to
  start over."

- 2026-09-03 — call subjects: the subject rule over a search, a fetch, a
  read, a mission behind its file id, unnamed fields, several lines, a
  long line, and calls with nothing to show (callSubject test). A
  scripted step whose search said nothing, whose mission narrated, and
  whose post asked first: the stream names each call's subject, the
  search stands as its own run, the mission's run takes its subject after
  it ended, and the post's record becomes its run — its started frame
  carrying the subject, the mission's not, now that frames serialize as
  they are emitted (route test). Live, a not-saved thread with the
  notebook closed that searched the web: the frame named the query, the
  run read back with it, and the page's chip read the tool's name and
  the query beside it.

- 2026-09-03 — tool lines: a scripted model whose call narrates two lines
  and holds; mid-run the thread carries the open run with both lines and
  the list shows the latest line; released, the stream carries started,
  two lines, finished in order before the reply, and the run settles with
  the reply (route test).

- 2026-09-02 — Reads nothing: a session started at zero gathers no
  baseline and reports itself closed; two closed turns call no producer
  and log as closed with nothing kept; a budget after them reassembles
  nothing yet and the next message gathers, running as the first
  gathering turn with the universe on its entry (session test). The route
  accepts zero and refuses a negative budget; a closed thread's stream
  carries `closed` on the start frame and no rebuild, its context route
  answers 404 with the closed note, and after a budget the story reads
  closed then seed (route test); the story kind itself (timeline test).

- 2026-09-01 — approval route tests: a scripted model asks to post to
  Slack; the thread holds the call with its card and shows `waiting`; a
  malformed answer and an unknown approval are refused; the go resumes the
  turn (request, answered, text, turn on the stream) and leaves nothing
  held; a decline finishes the turn and records the call as denied.

- 2026-09-01 — route tests: defaults before the first message, a choice
  kept for the thread and recorded in the turn log's budget, refusals
  (unknown model, zero or non-numeric budget, empty body), a smaller
  budget on a live thread cutting documents at once and every count
  agreeing; timeline tests over synthetic logs.

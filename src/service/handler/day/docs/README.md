---
created: 2026-09-03
updated: 2026-12-18
---

# The day's items, the day's rail, and the day's files

Stable activity references and two-way updates with ongoing work are implemented by `lib/workstreams/day.ts`; the complete model is described in the [workstream design](../../../../../docs/topics/workstreams/README.md).

Needs response, the card below Most important on Today, its response score, and the moon a summary opens under are
described in the [needs-response design](../../../../lib/needsResponse/docs/README.md).

Design notes for `src/service/handler/day/` and the page that drives it,
`web/client/day/day.tsx` with `dayRail.tsx`.

The day view opens on the saved summary when `summary.md` exists, with a
Summary / Day record switch back to the plan and record. Without a summary,
the plan and record open directly. Conversations open on their own chat
pages; the day has no embedded chat composer.
Add a file beside Meetings in Details opens the import picker on desktop and mobile.
New note atop Notes opens a blank note under the day (see [A note written on the day](#a-note-written-on-the-day)).

## Revisiting a summarized day

`summary.ts` reads the saved Day at a Glance and Meaningful Moments sections;
it never generates another summary. The [summary generator](../../../../commands/all/summary/docs/README.md)
owns the prose and section contract. Citation links move beneath their passage
and resolve relative to `summary.md`, while ordinary inline links stay in the
prose. The complete file opens in Explorer. Older one-sentence openings remain
readable; custom formats render their document body, and empty files offer a
link to edit them. The file is sufficient even when `day.md` is absent.

`web/client/day/daySummary.tsx` renders this content with `RenderedHtml`, keeping unchanged text nodes and selections intact.
The record and summary refresh together through the service's
[notebook change subscription](../../../docs/README.md#notebook-changes-in-open-pages).
The `view=summary|record` URL query preserves an explicit choice across reloads
and browser history; a day without the query opens its default view. The day
component owns the tab title so it follows the displayed day and view during
navigation and file refreshes. Summary mode leaves the rail preference intact
for the day record.

The header’s Journal action and Reflections entry open the [focused journal](../../journal/docs/README.md), including on days with no saved reflections.

## The day's items

Most Important creation uses the shared [MI workflow](../../../../lib/mostImportant/docs/README.md): ranked suggestions, a relevant interview, and an editable draft accepted into the day. Its checkbox also updates the linked MI's completion state.

The plan on the page is Most important, To-dos, and Reminders.
To-dos combines the file's Commitments and Todos lists without changing their headings or API kinds.
To-dos and Reminders each show their five highest-priority open items; Show more reveals the rest of that list.
Jev suggests priority from goals, the week's plan, recent journals, Most Important and linked task notes.
Personal and professional tasks share this ranking; select the top five overall before grouping them by category.
Each group keeps priority order; Professional and Personal headings keep their positions as tasks are completed.
A to-do with a time always sits above the to-dos without one, in the top five and under each category heading.
Timed to-dos follow the clock, earliest first, with extended hours after midnight; priority orders the untimed ones.
`priorityItems.ts` applies this on the page, so it also holds before Sky's first ranking.
Reminders rank separately by relevance to this context and the day's To-dos; habits and principles need no deadline.
Times sit on the right, aligned with the first line on phones too, so every title starts at the same edge.
Completed to-dos remain available under a disclosure at the bottom, expanded while organizing.
Each row keeps its original heading, occurrence, and revision (`record.ts`), and writes
back to the file through `item.ts`, and every write answers with the fresh
view so the page shows what the file now says. Check, delete and restore use
the Day model's line edits, beside `isItemDone`. Completion then orders whole
task blocks within the list, preserving their notes, links and surrounding text.

Inline forms add to-dos and reminders, including when their sections are empty.
A to-do's optional time routes it to the existing Commitments list; the UI still calls it a to-do.
Times accept the
notebook's extended hours. The dated day page opens even when its file is
missing. Opening it changes nothing; adding an item or moving one from Next
prepares that selected day's file without starting the day, including past and
later-week dates. Date changes made from an existing task still follow the
shared date-routing rule and may use the schedule files.

Each row's "Get Sky's help" opens a temporary chat with the item, its notes
and links, and its source drafted in the composer (`dayItemHelp.tsx`).
Nothing is sent. The person tunes the thread or edits the request first,
then sends, or discards it. See the chat notes,
[2026-09-13](../../chat/docs/2026-09-13-discard-what-was-never-sent.md).

Task text edits in place by double-click on desktop or a tap on touch screens;
links retain their normal navigation. Details opens the same draft in a dialog
or a mobile bottom sheet for text, type, category, time and date. Moving from inline
editing into Details does not save. Save commits; Cancel discards. Refreshes
preserve drafts, including when a changed or summarized day prevents saving.

A web address in an item shows as a chip in place of the address
(`web/client/day/dayItemLinks.ts`, drawn by `dayItemText.tsx`). The chip is named
from the address alone, such as "Slack message" or the site's host; nothing is
fetched. The file keeps the full address, and the inline editor shows it. Such
a row still edits in place. A notebook or workstream link keeps the whole text
as its link, so that row edits through Details.

`editing.ts` addresses the exact task heading, first line and occurrence, refusing
stale matches. Repeated text is allowed, including identical blocks; occurrences
distinguish individual copies even when neither has a note. A duplicate's revision
also covers its matching sibling blocks so a stale occurrence cannot target another
copy after one is changed or removed. `editingText.ts` edits or moves its entire Markdown block so
notes and nested items travel with it; text fields retain inline Markdown and
reference definitions stay in the file. The day label reads only the first line,
while `raw` includes any notes resolved from [day state](../../../../commands/all/day/docs/README.md#task-notes-in-day-state).
Revision checks and writes use the original file block with its reference.
Destination bullet markers must match to
avoid accidentally splitting one Markdown list into two. Edit retries use an
operation ID; Undo preserves unrelated later changes and refuses to overwrite
changed task blocks. Linked workstream activities open their canonical details.

**Organize** combines manual ordering and selection across the plan lists. A row
selects for moving; To-do grips reorder untimed to-dos within their category. Timed to-dos have no grip or Move to top.
Other lists retain their own ordering.
Organize reveals all To-dos and Reminders and offers Move to top for promoting a hidden item within its list,
including above other categories in the shared To-do ranking.
An untimed to-do's top is just below the timed ones.
Desktop grips also appear on hover or keyboard focus outside Organize. Touch
grips appear only in Organize so normal scrolling, text editing and swipe deletion
retain their gestures. Grip arrow keys offer the same ordering without dragging.
Selection circles replace completion controls while organizing.

A dragged row travels whole. The grip lifts a copy of the entire row, with its
control, its time and its text as wrapped, and the copy stays under the pointer
or the finger. The row itself waits in the list as an empty slot. Rows step
aside as the copy passes, so the slot always shows where the row will land.
On release the copy glides into the slot, and then the saved list takes its
place. Escape, or a cancelled touch, puts the row back and saves nothing.
See [2026-09-18 — a dragged row travels whole](2026-09-18-a-dragged-row-travels-whole.md).

The combined To-dos view cannot express its order by rearranging blocks within separate source headings.
Its `todo-order` frontmatter stores readable heading/text/occurrence references, with `manual` marking the rows
the person moved. Reminders use the same contract in a separate `reminder-order` field.
Those rows keep their chosen slots while Jev fills the remaining slots in each list independently.
Manual slots apply among the untimed to-dos; the ranking keeps timed ones in clock order.
Completion, edits and category/time changes rebase these references; repeated item text still has distinct occurrences.
Clearing a reminder reveals the next one, and Undo restores its priority as well as its text and notes.
Use Sky's order clears only that list's overrides. Most Important retains its existing block ordering.
The older `manual-order` and `commitments-order` preferences still govern physical file ordering for existing callers.

`priority.ts` caches derived Jev scores outside the notebook, separately for To-dos and Reminders and from manual order,
so model output never rewrites a person's priorities or the source lists.
The day file and the bounded context supplied to Jev determine each list's input revision.
Sources include the weekly plan, goals, shared commitments, About Me, recent journals and summaries, Most Important notes,
and documents linked from the day's open items.
The day response names those sources so the existing notebook notifications also catch context from other dates.
Missing files and eligible context folders are included to notice creation and deletion.
The client waits for edits to settle before requesting a ranking; unrelated changes leave the input revision unchanged.
Completing, clearing or restoring known items keeps the remaining sequence, including manual priorities.
The cached ranking retains its resolved order and a snapshot of its evidence, so progress filters that order instead of
asking Jev again or recalculating manual slots against the source file's different order.
New or edited items, other day content, and changed context still request a fresh ranking.
Manual reorder and reset actions use the saved suggestions without a new model call.
Unchanged inputs reuse their ranking across tab activation, reloads and service restarts; time alone never expires it.
Each new ranking captures the current context and time, with no periodic priority checks.
Changes received during editing, organizing or in a hidden tab wait until ranking can resume.
Requests use the shared metered TypeSafe client, with bounded context, validated probability distributions and no retries.
An answer for changed inputs or a summarized day is discarded.
Missing credentials and failed requests retain the saved order with a connection or retry action.
Before the first usable suggestion, the file's order supplies the fallback.

`organizing.ts` moves whole blocks to days or schedules using the shared
[date-routing rule](../../../../commands/all/day/docs/README.md#task-dates-choose-their-destination). It validates all selections and
the destination before writing, creates a missing day from the normal
future-day template, or a dated entry in a schedule file, writes that destination first, and then
removes the source blocks. It resolves references and rebases relative links,
including links in notes. A revision covers both the block and its resolved
references, so a stale selection cannot move newly changed notes or links.
Matching destination rows are retained alongside the moved copies.
A `copy` leaves the source as it was and adds no block the destination already has;
with the source row still there, nothing else would stop a repeat or a recurring task from stacking up.
Summarized days reject the entire batch. Linked workstream
activities retain their canonical scheduling flow instead of bypassing their
participation history through a raw Markdown move.

Moves, reorders and editor saves with a changed date share operation IDs and Undo.
An unchanged pair of files restores exactly; an untouched destination created by
the move can be removed. With later edits, Undo reverses only the affected blocks
and refuses changed blocks, references or ordering preferences. Destination-first
writes and rollback of only the operation's own bytes avoid losing source items
when a multi-file write fails. These operations use the shared planning lock and,
when workstreams are enabled, each affected day's projection lock.

A move within this week can create a partial week. Day start preserves an existing future plan
and reconciles its streaks. Do not run day-start routines merely to schedule an
item. See the [day-file lifecycle](../../../../commands/all/day/docs/README.md#day-files-are-created-as-needed).

**From next lists** moves unfinished, untimed items from `next-professional.md`
and `next-personal.md` into To-dos or Reminders, and lets single-line items be deleted directly from those Next lists with the same eight-second Undo. Category follows the source.
Schedule files stay with the existing day-start flow. `planning.ts` checks
selected items again, resolves reference links and rebases relative links for
the day file. It writes the destination first and rolls back failed writes
only while its own bytes still match. These moves share a local lock across
days because their Next sources are shared. Undo lasts eight seconds in the
UI, with a short-lived server token; it restores original bytes when unchanged,
otherwise reverses only those items and preserves unrelated edits. Changed
items or source references require reviewing the files instead of overwriting
them. Request IDs make retries of a successful save idempotent.

**Add entry** in Done today writes `HH:MM > text` to the category's Complete list.
On the day under way its time starts at the notebook clock's now
(`/clock/_api/now`, past 24:00 after midnight); on other days it starts empty.
An optional length is attached to the time in parentheses: `09:30(90m) > text`
— whole hours as `4h`, anything else in minutes. Only Complete entries are read
with a length (`splitItemTime`); older `09:30 90m > text` entries remain readable.
A plan row keeps such words as written.
Entries with a meeting medium such as `Jane Doe In Person -> reviewed the plan`
appear under Meetings, with their notes and duration. An ordinary `->` in a
completed activity does not hide it from Done today.

Done today, To-dos, Reminders, and Most important share the same dictation field.
The microphone on a card opens its input and streams audio from the browser directly to OpenAI.
Sky issues a short-lived credential for `gpt-live-transcribe`.
The session carries the notebook's names as keywords, so most names are spelled right as the words stream.
The browser offers a normal audio track with `addTrack`. OpenAI answers a send-only offer with inactive audio,
even though the data channel opens. A transcription session has no audio playback.
Stop releases the microphone and commits the audio once. The final transcript replaces the provisional words.
One check then reads that text against the same names and puts misheard ones right.
The draft stays read-only under "Checking names…" until the check answers.
It becomes editable either way: a failed check keeps every word and says the names went unchecked.
Each form keeps its usual save action.
Why this takes two steps, and what was rejected: [names in live dictation](2026-11-26-names-in-live-dictation.md).
Most important accepts the task into the day only after the person reviews the generated draft.

A saved `summary.md` beside the day file makes its task lists read-only, including Done today, deletion and Undo.
The record shows **Summarized** beside the task count.
Every app mutation checks the summary file again and returns 409 with the current view to a stale client.
Deleting the summary reopens editing; legacy `ended` frontmatter is preserved but never controls the cutoff.
Calendar midnight does not close a day, and a summary neither starts the next day nor changes the notebook clock.
Filed documents, attachments, and continuing chats remain accessible.

- **The checkbox** strikes a task in the file (`~~task~~`, or for a timed
  item `HH:MM > ~~task~~`, the time kept readable). Checked tasks remain in
  their original file list and can be unchecked there.
  In the web app, checked to-dos appear under Completed; Most important remains its own card.
  Unless manually ordered, the file groups checked tasks at the top.
  To-dos keep their relative order within the checked and unchecked groups,
  matching the VS Code extension's Cmd+Shift+C behavior. Commitments sort
  by time within each group. The web To-dos list changes presentation only;
  additions and restores preserve it too. Done today shows entries from the
  separate Complete lists, without repeating checked plan items. The header's
  progress counts both. A checked reminder is deleted through the same action
  as Delete; its row collapses and the pill says "Reminder cleared".
- **Delete**, the × beside Details on desktop or the button inside the Details
  editor, takes the item out of the file. On a phone, the row can also swipe left:
  a short pull bares Delete and holds it until it is tapped or anything
  else is touched; a long pull deletes on release. The row folds shut
  without a strike. When the item was its list's last, a bare `-` stays
  under the heading — the template's own spelling for an empty list — so
  the heading stays a list and the next write into it lands there.
- **Undo** follows either, in the pill at the foot, for eight seconds. An
  un-check removes a task's strike; a restore after a delete or reminder
  completion puts the line back at the place the delete reported, byte
  for byte when the list has not moved since.

| Route | Does |
| --- | --- |
| `POST /day/:ymd/item/organize/move` | `{items: [{list, raw, occurrence, revision}], date, requestId, copy?}` → move a selection to a date, or with `copy` add it there and leave this day as it was, answers `{view, undo, date}` |
| `POST /day/:ymd/item/organize/reorder` | `{list, items, requestId}` → save a complete, revision-checked list permutation |
| `POST /day/:ymd/item/organize/order` | `{order: "time" \| "manual", requestId}` → save the commitment ordering preference |
| `POST /day/:ymd/item/organize/priority` | `{items, revision, group?: "todos" \| "reminders", moved?, reset?, requestId}` → save that group's priority overrides or restore Sky's order; defaults to To-dos |
| `POST /day/:ymd/todo-priority` | Refresh contextual suggestions and return the view; source task files remain unchanged |
| `POST /day/:ymd/reminder-priority` | Refresh reminder relevance independently and return the view; source lists remain unchanged |
| `POST /day/:ymd/item/organize/undo` | `{id}` → reverse a move, reorder or ordering preference |
| `POST /day/:ymd/item/edit` | `{list, raw, occurrence?, text, revision?, kind?, category?, time?, date?, requestId}` → edit or move a task block, answers `{view, undo, undoRoute?, item, date?}` |
| `POST /day/:ymd/item/edit/undo` | `{id}` → undo an edit without overwriting later task changes |
| `POST /day/:ymd/item/add` | `{kind, text, category?, time?, length?, requestId}` → add an item, answers `{view, undo, message}` |
| `GET /day/:ymd/item/next` | The current Next candidates, including already-on-day and unavailable rows |
| `POST /day/:ymd/item/next/delete` | `{id, requestId}` → delete a single-line item from its Next list, answers `{items, undo, message}` |
| `POST /day/:ymd/item/pull` | `{kind, ids, requestId}` → move selected Next items, answers `{view, undo, message}` |
| `POST /day/:ymd/item/undo` | `{id}` → reverse an addition or move, answers the view |
| `POST /day/:ymd/item` | `{list, raw, occurrence?, revision?, done}` → strike or un-strike, answers the view with an `itemUndo` token for addressed rows |
| `POST /day/:ymd/item/delete` | `{list, raw, occurrence?, revision?}` → delete an item or complete a reminder, answers `{at, view, undo?}` |
| `POST /day/:ymd/item/row/undo` | `{id}` → restore an addressed row's complete block, preserving other copies and later unrelated changes |
| `POST /day/:ymd/item/restore` | `{list, raw, at}` → the line returns at `at`, answers the view |

A miss — the day changed under the page — is a 404 and writes nothing.

Workstream activities planned for a day appear as ordinary markdown links under
`Workstream Todos`, addressed by stable workstream and activity IDs. The current
open day projects the canonical activity's title and state; summarized and past days retain their
recorded participation snapshot. A checkbox writes the canonical result before
the day projection. Repeated planning repairs an interrupted projection without
adding another task. Removing the row detaches its daily placement and keeps the
underlying activity; Undo reattaches it. Decisions open their canonical resolution
instead of treating a checkbox as a business decision. Promoted activities open
their sub-workstream. Broken references remain visible with a repair message.

Day item requests check their origin and serialize app writes with workstream
planning. Ordinary unlinked web rows use occurrence- and revision-checked block
operations; legacy callers without an occurrence retain the Day model's line operations.
The swipe itself is `web/client/day/swipe.ts`: horizontal only, so a touch
that moves more up or down than sideways stays the page's scroll.

Narrative: [2026-09-03 — an item can leave the day](2026-09-03-an-item-can-leave-the-day.md).
Reminder completion: [2026-09-06 — completing a reminder deletes it](2026-09-06-completing-a-reminder-deletes-it.md).

Rows grow to fit wrapped text and collapse through a grid track, with no fixed
height cap. See [2026-09-05 — larger type without clipped tasks](2026-09-05-larger-type-without-clipped-tasks.md).

## Reviewing a previous day

In headless mode the notebook always follows the calendar in Sky's configured timezone, defaulting to the system zone.
The clock works before the first day file exists.
On startup and every 30 seconds the service checks for a new date, without idle detection or a review prompt.
It starts only the current day at its first valid local minute.
The locked `day:start` stamp prevents duplicate work across restarts and allows a failed startup to retry.

In desktop mode the service starts the system's current day when its date is later than the active notebook day
and the Mac has been idle for the configured number of hours.
The effective start is the later of local midnight and the idle deadline, recorded to notebook minute precision even
when the service first sees it after sleep.
This timestamp governs where recordings from around the cutoff are filed.
Settings → Notebook → Day review & catch-up changes the idle hours live.
Zero turns off automatic starts and review prompts.
Browser polls are not activity, and service downtime alone is not evidence of sleep.
Time asleep counts as away: the idle timer does not count it and a closed Mac wakes itself every few minutes,
so only input made after the last wake moves the last-input time
([2026-11-09 — a closed Mac is still away](2026-11-09-a-closed-mac-is-still-away.md)).
On return, the monitor offers the previous notebook day's review.
The dialog shows the background start's progress or failure, and Try again uses the saved cutoff.
Every open tab, and any tab opened later, shows the prompt until the person acts on it or closes it in one tab.
Acting in a prompted copy keeps the review in that tab's address; the other tabs drop theirs without pausing the review.
The date is then not offered again; the day page's status line still reaches it: `Review` while the day has no summary,
`Open review` once it does.

`review/` composes the existing day mover, streak completion, tracking store, meeting/import workflows, recap commands,
and `summary:day`.
Review progress, the current wizard step, drafts, job outcomes and the prompt's pending and offered dates live under
the local user-data `state/day-review` directory, keyed by the reviewed date.

A day with Most Importants opens a new review on those priorities.
An outcome is an attached note on the original day row, so the summary can read it even for a plain-text priority.
Copy to today gives the new day its own MI document and checkbox.
Linking both day rows to the original file would let a later completion rewrite the earlier outcome.
A read-only day can still supply a copy because only the destination is written.

Todos and Reminders are separate steps because they carry differently.
A to-do is copied: the reviewed day keeps it, still unfinished, and today gets its own row unless it already has one.
A reminder is moved, matching `day:reminders:move-*`: it lives on one day at a time and leaves no record behind.
The review's routes refuse the wrong action for either.
Both use the day planner's revision checks and locks, can create today's unstarted plan, and record receipts
in the review state.
Done is the day page's checkbox: a to-do is struck on the reviewed day and a reminder leaves its list.
The saved-summary cutoff applies to all of these, and linked workstream activities are finished or scheduled
from their workstream.
Skip changes only review state, so a skipped historical streak remains missed under the existing streak rules.
Navigating steps never skips items implicitly; Skip remaining saves the visible choices and the next step together.
Older reviews without a saved step open at their first unfinished section, then Continuing chats if any remain open,
or Summary when nothing is pending.
Continuing chats offers optional Save & close; conversations carry forward without blocking the summary.

The review lists every installed `recap:<app>` command that takes a day: ready when the day has its file, else missing.
The person chooses which recaps to run, individually or in bulk.
Retry starts a failed recap.
A run that writes no file says why.
Rerun checks the selected source again, even after an empty result or when a recap is already saved.
The summary runs once every current review item is resolved or skipped and every recap is ready, has run, or was skipped.
Until then it offers Run missing recaps, or Write summary without them, which skips the missing and failed ones.
Closing pauses completion, while already-running recaps can finish; reopening resumes without repeating saved work.
Stop ends a running summary before it writes (the command's abort signal reaches the model call,
and the Slack recap `summary:day` writes first when the day lacks one, which also stops before it writes);
the summary then waits for Start again, through closing and reopening.
A saved summary is reused, never automatically overwritten, and an interrupted job offers Retry after restart.
Deleting the file pauses a completed review so background polling cannot silently recreate it.
Explicitly reopening that review can generate a new summary while retaining its previous choices and recap results.
Meeting records and unfinished imports link to their existing editors; importing notes preserves the reviewed meeting date.

## Starting a day from the page

A day runs from its start to the next day's start, and the notebook clock
counts past 24:00 until then. The pages carry Start where the person already is.
Each button runs `day:start` at the moment it is pressed; `createWeekHost` runs it in-process.

- **Start** shows once the clock has moved past the open day, in two places
  (`web/client/day/dayStart.tsx`). The open day's page, the one Today opens,
  whispers it in a second status line until 04:00 ("Past midnight. Still
  Thursday until you start Friday · Start Friday"), then carries a block at
  the top of its column: the calendar's date, one sentence saying what is
  added still files under the open day, and the page's one primary button.
  The waiting day's own page says "Not started" beside its count, with
  Start. The week page keeps its Start too, as a quiet button. 04:00 is the
  boundary a day with no start is assumed to begin at (recap's day window),
  so a late night and a morning differ only in how loudly the page speaks.
  After `day:start` finishes, the shell re-reads Today, the week list and the clock.
The week page offers Review for a past day with a record and no summary.
A saved summary replaces the separate End action; there is no `day:end` command or end timestamp to write.
The Start prompt remains available on the current notebook day after its summary is saved.

| Route | Does |
| --- | --- |
| `GET /day`, `GET /day/:ymd` | The view; `due` names the day waiting to be started, `night` while it is before 04:00 |
| `POST /day/:ymd/start` | `day:start` for a day not started and not ahead of the calendar; 409 otherwise, 422 when the command fails, each with the view |

Narrative: [2026-10-03 — Start moves onto the day](2026-10-03-start-moves-onto-the-day.md).

## Reflections and notes in the day's record

In the day's record, journal entries appear in **Reflections** and notes
appear in **Notes**, each with its own count. Both always show, each with
its way to start one: Start journaling, and New note with a line saying what
goes there while the day has none. Both retain their times; a reflection
links its document, and a note opens its page under the day. A reflection with a nonblank
`summary:` shows that text below its title, with line breaks preserved and
long text wrapping on narrow screens. Entries without summaries have no
summary placeholder. Summaries render as ordinary text so selections survive
unrelated renders and polling.

## A note written on the day

New note atop the record's Notes opens
`/<ymd>/notes/new`: a blank note on a page of the day's own. A note is a
page under its day the way a meeting is, `/<ymd>/notes/<name>`, the file's
name without `.md`. The day's Notes rows open it there; its ⋯ menu opens
the same file in the explorer, which stays the file as written. The client
is `web/client/notes/`.

The page is the explorer's editor in its local mode, so the page saves and
not the editor, under a formatting row and a "/" menu, with the explorer's
rail beside it. A line holding only "/" and a few words offers the blocks
those words name, each beside the markdown it writes. Every block is plain
markdown, so the Markdown switch shows the same file, front matter included,
as text to edit.

Nothing is written until the note has something in it. The first save waits
for a body, or for a pause on the title long enough that the title is likely
done (2.5 s), because the file is named by the title it has then.
`POST /day/:ymd/notes` writes it into the day's notes folder through
`DayDirFileWriter`, `-2` on a clash. It stamps `summary`, `when` (the
notebook clock) and `type: Notes` into the front matter and adds
`HH:MM > Notes -> [title](actions/notes/<name>.md)` to the category's
Complete list under the day lock: the file and line `notes:new` writes. The
page takes the stamped front matter back and moves its address to the note's
name without opening it again.

Later saves go through `PUT /docs/_api/content/<path>` with the version the
page holds; a 409 offers Keep mine or Use the saved one. An edit made
elsewhere shows on the page when it has no unsaved writing of its own.

Notes are named by their summary in their day's folder, not
`YYYY-MM-DD_HHMMSS_…`: the folder already carries the date, and the
command's notes share it in the same shape. The name is fixed at the first
save; a later title edit changes the heading and the page, not the file name.

| Route | Purpose |
| --- | --- |
| `POST /day/:ymd/notes` | `{content, category}`: files the note; answers its path, name, saved text and version, with `problem` when the day could not list it |
| `GET /day/:ymd/notes/:slug` | The note's path, and the category whose Complete list names it; 404 when there is no such note |
| `PUT /day/:ymd/notes/:slug/category` | Moves the note's line to the other Complete list, adding one when the day never listed it |

The writes keep the item routes' guard: from the Sky page, as JSON.

## Videos and chats in the day's record

The main column lists Videos and Chats in the day's record, including
when Details is closed. Video rows come from `actions/videos/`: their
saved summary names the recording, with its time, sender, recipients, and
platform. The row opens the notebook's video record and transcript.

The Chats block and the rail use one hierarchy (`web/client/day/dayChats.ts`).
Each branch sits below its parent, at any depth, and says which turn it
left from. Counts on branches name only their **new turns**; shared turns
remain in the parent and are assembled when the chat opens. A closed
chat's title links directly to its notebook document in Explorer, and a
separate **Continue chat** action resumes the conversation. A chat that is
still open always opens its conversation from its title, with no separate
action; the conversation header offers its document. A file does not make
a chat closed: saving a branch files its open parent early, and a continued
chat writes back to its file. A live continuation replaces its saved row
while retaining the branches below it. Parent lookup uses the live id when it is
available and falls back to the saved path. A parent outside the day is
still named beside the branch point.

Today includes every open chat, even without new activity; historical days also link chats with messages on that day.
The canonical transcript stays in its original folder.
See [conversations across days](../../chat/docs/README.md#conversations-across-days) for activity and summary ownership.

The chat store walks every level of the day's chat directory so further
splits remain visible. Returning to the day from a chat or document reads
the day again, bringing in newly filed videos and conversations. Changes
to the live chat list or import state also refresh the record while it is
open; the existing day stays visible during the read.

Narrative: [2026-09-06 — videos and chat branches in the day](2026-09-06-videos-and-chat-branches.md).

Document navigation: [2026-09-08 — saved chat titles open their documents](2026-09-08-saved-chat-document-links.md).

## The rail

Calendar event types, manual corrections and missing-record expectations follow
the [shared classification contract](../../../../lib/calendarClassification/docs/README.md).

A day has the Details rail a document has (`web/client/shell/rail.ts` holds the
one rule for opening it: a third column on a wide window, remembered; an
overlay below 1180px). It folds from the chevron in its top-left corner;
folded, the chevron waits at the header's end and brings it back. Its body
scrolls; its foot is anchored.

- **Meetings** — calendar events, saved meeting files, and inline meeting
  notes from the day's Complete lists (`DayDocument.meetings`). For example,
  `10:00 > Jane Doe Zoom -> discussed next steps` is a meeting record even
  without a linked file. Linked entries and their files merge by path.
  `schedule.ts` combines these with calendar events, matching each record
  at most once within fifteen minutes of the event start and retaining
  unmatched records. Rows sort by time. A past row with a record leads with
  what it was about: the saved file's title, or the start of the inline notes.
  It links to the file or the day, and the calendar's title stays on hover.
  A record's `who:` leaves out the owner's names from `me/about.md`. Current
  calendar events still offer `join`. Local records remain visible if the
  calendar fails. The existing
  `GET /day/:ymd/schedule` route refreshes one minute after the previous request
  settles. Failed refreshes keep the last schedule visible with a stale warning
  and a link to Connections. See the [Keychain contract](../../../../lib/secrets/docs/README.md).
  Calendar attendees resolve by exact email against the current notebook
  contacts, ignoring address case. At a shared familiarity score of at least
  100, or when tagged family, known people use their recorded short name, or
  the first word of their preferred `name:` entry; otherwise they use their
  full recorded name.
  [Person scoring](../../../scanner/docs/README.md#relevance-and-familiarity)
  counts direct contact toward familiarity and excludes mentions. Explicit
  compound given names are kept; attendees with the
  same short name use their full recorded names. Scoped aliases such as
  `atlas/sam` are not display names. Unmatched or shared addresses retain
  the calendar's display name, falling back to the address. Names are never
  guessed from email handles. Contact and score edits are picked up on the
  next schedule refresh.
  Each timed meeting ends its people line with whether it is filed: `filed`
  opens the record, and `not filed` turns amber once the meeting is over,
  gray before then. The names are cut short first, never the mark.
  A timed past meeting with no record takes a transcript or recording drop:
  the row lights blue and opens the
  shared import dialog for that
  slot. The section heading and the blank space below its rows, before Chats, import an
  unscheduled meeting on the viewed day, with an editable suggested time;
  hovering there turns the whole section blue. See [the meeting import flow](../../import/docs/README.md#dropping-on-a-meeting).
  While a meeting import runs, the row says `importing` with a breathing dot, or `needs you` in amber; either opens it.
  `meetingImports.ts` ties the import's chosen time to a row by the same fifteen-minute rule, so it marks the row
  the record will land on; a filed import links its record until the next schedule read lists it.
- **Chats** — only live conversations from the main column's chat hierarchy,
  with a count of live chats, time, and current state. A branch names its parent
  and the turn it left from. Saved-only chats remain in the main column.
- **Working** — import jobs in hand: running, waiting for the person, or
  stopped where a start could pick them up, with Review or Open. A filed
  import is on the day already and leaves the rail; a file sky refused was
  never work and never shows.
  On chat pages the main sidebar expands live threads under Chat (`<SidebarChats>`); outside Chat it lists no threads,
  and of imports it shows only those waiting for the person, on every page but their own, so a question is seen wherever
  the person is.
  The day's rail is where a day's own live chats and in-flight work show.
- **File Attachments** — the drop pad, anchored at the foot, with the
  count of what the day keeps in its heading and Browse beside it. The pad
  lists nothing; Browse opens the day's files as a page (below).

## The day's files

A day keeps files the way the desktop sweep does: in its attachments
directory, `attachments/YYYY/MM/DD/` under the user-data directory. The
directory is the record. Nothing is written into the notebook for a file
that is only kept, so the day file and notebook git stay as they were.

### The page

`/<ymd>/files` is the directory as a page (`web/client/day/dayFiles.tsx`),
titled by a crumb — `Thursday, September 3, 2026 › File Attachments` —
and reached from the rail's heading, or from a note's Files section
("All of the day's files…"). Folders come first, then files, one row each:
the kind, the name, the note that lists the file in its `attachments:`
(a link to it), the size. A folder row opens the folder in place and the
crumb deepens (`… › File Attachments › photos`); a file opens in a new
tab. The line above the rows says what the page holds — `13 files,
1 folder · 118 MB`, the folders' bytes counted in. The list re-reads every
few seconds while the tab shows, so a capture or a sweep lands without a
reload.

- **The ×** after a name, shown when the pointer rests on the row, sends
  the file — or the folder, whole — to the Mac's Trash. On a phone the row
  swipes left instead, the way a day's item does. The row folds, and the
  toast says `Moved “x” to the Trash` (`Moved “photos” and its 12 files to
  the Trash` for a folder) and holds Undo for eight seconds; Undo brings
  it back out of the Trash. There is no confirm: the Trash and Undo are the
  safety.
- **Select** turns the rows into checkboxes; `Move 5 to the Trash` sends
  them one after another, and one toast holds Undo for all of them.
- **A note that lists a file** keeps its `attachments:` line when the file
  goes; the note's rail then shows the name without a file behind it.
  Unlisting from the note is not done here.
- **Show in Finder**, in the header, opens the folder the page shows in
  the Finder — the day's own, made on the spot if the day has none yet.
- The rail's pad is still the way to keep a file; the page keeps nothing
  and imports nothing, so a drop on it does nothing.

### What a person sees

- **The pad** at the foot of the rail takes a drop, or a pick through
  "choose files…". It is the only place a file is kept as it is: a drag
  over the page never opens anything, so a drop lands where the person
  aimed it.
- **Drop on the pad and it moves.** No dialog, no question. The original
  keeps its name; the toast says "Moved report.pdf to today from Downloads"
  and holds Undo for eight seconds. Several files at once move together and
  Undo reverses all of them. A file with no original on this Mac lands as a
  copy, with progress shown in the pad.
- **Drop anywhere else and it is an import** — the page, and the rail's
  other sections too; only the pad keeps. The import dialog opens (see
  `../../import/docs/README.md`): a transcript, a recording or a screenshot
  of a conversation goes to its door, text dragged out of another app is
  asked about the same way, and a file no door takes is refused
  there and leaves with Remove. A recording over the transcription cap, or
  a screenshot over the vision model's, is refused before it uploads. The
  dialog never keeps; the pad does.
- **Remove** (`POST …/remove`) sends a file or a folder to the Trash and
  answers with a move Undo can quote; the files page is where it is
  offered.
- **On the phone** Details (`<DayRail>`) opens as an overlay with both file paths:
  Add a file beside Meetings opens the import picker, and the `File Attachments` pad at the foot keeps files through
  "choose files…".

### Why a look, then a move

A browser drop carries a File with a name, a size, a type and a modified
time, and nothing else. No path, in Chromium, Safari or Firefox alike; that
is deliberate. But sky's service runs on the same Mac, and those three facts
identify the original: the modified time matches to the millisecond. So the
page posts them first (`POST /day/:ymd/files/locate`), the service checks the
Desktop and Downloads, then asks Spotlight for the name anywhere else, and
answers with the one file matching all three. Found, `POST …/move` renames it
into the day — instant, no upload, and the original is gone from Downloads
the way a person expects a move to work. Not found, the bytes go up
(`PUT …/files?name=`) and a copy lands, deduplicated by content like every
other attachment.

Only a located file ever moves: the move quotes the look's token, and the
service re-checks size and modified time before renaming. A file that
changed since the look is refused.

### Routes

All under `/day/:ymd/files`, mounted by `createDayRoutes` when a user-data
directory is given.

| Route | Does |
| --- | --- |
| `GET [?dir=]` | The listing: `{path, label, folders: [{name, files, size, modified}], files: [{name, size, modified, kind, listedBy?}]}` — the day's, or one folder's |
| `GET /*` | The bytes, inline, by a clean path inside the day's files |
| `PUT ?name=` | Store uploaded bytes as a copy |
| `POST /locate` | `{name, size, lastModified}` → `{token, match, ambiguous, already}` |
| `POST /move` | `{token, path, name}` → moves the located file in |
| `POST /undo` | `{moveId}` → the file goes back where it came from — off the desktop, or out of the Trash |
| `POST /remove` | `{path}` → the file, or the folder whole, into the Trash → `{moveId, folder, files}` |
| `POST /reveal` | `{path}` → the Finder on the folder, or on the file selected in its folder |

A path inside the day's files is clean segments only (`cleanRelativePath`):
no way up, nothing hidden. The `listedBy` mark comes from reading the day's
notes for their `attachments:` (the routes are given the notebook's time
root for it; without one, nothing is marked).

The document attachment picker shares these marks; see the
[Explorer design](../../explorer/docs/README.md) for its grouping and selection rules.

`files.ts` holds the routes. The look, the move, the undo and the directory
listing live in `../attachments/keep.ts`, shared with a document's
attachments — a file added from the explorer's rail lands the same way beside
its document; and `#lib/sys/locateFile.ts` holds the look itself. Tests run
against temp folders with Spotlight off.

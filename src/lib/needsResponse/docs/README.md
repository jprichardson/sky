---
created: 2026-11-25
updated: 2026-12-17
---

# Needs response, the response score and the moon

`lib/needsResponse` finds requests waiting on the owner and scores how fast they get an answer.
A day when everyone who wrote got one is a full moon.
Its screens are the Today card, the `/responses` page, and the opening of a day's summary (`web/client/moon/`).
The routes live in `service/handler/day/needsResponse.ts`.

## Screening

One conversation can contain several requests.
The decision model groups messages before screening each request (`screen.ts`, `requests.ts`).
Each message starts a request or continues an earlier one, even across a change of topic.
An invitation followed by a note about flexible timing still calls for one reply.
A withdrawal, a reply or a manual clear ends only the request it concerns.
Long exchanges share a text budget across the most recent 32 messages.

A request is listed when the probabilities of an expected reply and of the owner being addressed both clear
their thresholds (`NEEDS_RESPONSE_SCREEN_THRESHOLDS`).
Urgency is a separate judgment shown on Today. It affects neither admission nor points.
Within each group the model picks the message that states the request.
Its author, preview and source belong together. The group's latest message determines expiry and dismissal.

The row ID follows a request through follow-ups, checks, Undo and scoring.
The original row keeps the conversation ID so an existing check stays with the request it covered.
Additional rows use their first message's version to distinguish even two requests sent in the same minute.
Keep the conversation ID for matching later replies and preventing duplicate quick-reply credit.

- One-to-one messages are addressed to the owner by definition, so that answer is set in code.
- The one-to-one question also says that a name written with `@` is a person being talked about.
  The model reads literally: without that sentence it takes the name for the person addressed.
  A direct message asking why two people, each named with `@`, keep missing a deadline scored 0.40 and 0.28, and was
  dropped.
  With the sentence it scores 0.75.
- A verdict is reused until the unanswered exchange or its screen version changes.
  One-to-one conversations have their own version, so a change to their question asks again only about them.
- Keep the versions apart when changing a question.
  The same question asked twice moves an answer by a few hundredths, enough to flip a message that sits near a bar:
  2 of 89 one-to-one conversations flipped on a second ask.
  Asking again about every conversation makes unrelated messages appear or vanish.

**Add a missed reply** lists recent eligible requests that the scan left out.
An explicit correction overrides the verdict for that version, including during a concurrent scan.
For 14 days Sky can show the model up to two recent corrected previews of the same conversation kind as examples.
They apply to fresh decisions so corrections leave unrelated cached verdicts stable.

## Replies from Today

The card keeps the source link and opens the reply separately.
The scanner keeps the bounded exchange, the message that asked the question and the newest message it saw.
Those can be different when a later message clarifies the request or answers a different one.
Only the reply view needs the conversation text.

Opening a reply reserves it for the owner, even if drafting fails or the dialog closes.
For owner review, the reasoning model uses Chat's notebook retrieval, preferences and read-only chat tools.
It can check the linked Slack or Gmail thread.
Sky's take explains the recommendation and any decision left to the owner.
Ghostwriter receives the proposed answer, the captured exchange and directions for the medium through `me_voice`.
The research results stay out of the writing draft.

The provisional draft lives in `state/needs-response/drafts/` until first use links it to a normal writing draft.
An unattended attempt uses only the captured exchange for planning and verification.
Opening that request for review replaces an untouched preview with a fresh recommendation.
A linked draft always keeps its edits and delivery history.
Unresolved placeholders block review, including after an edit or a restore.
Review resolves the original provider destination on the server.
A single-use confirmation covers the reviewed conversation and draft revision.
The shared delivery code records the attempt before dispatch, so losing the receipt cannot silently trigger a retry.

Delegation starts off and lives under the installation's local Sky directory, scoped to the data root.
After a successful scan, only recent, single-message requests from an explicitly selected Gmail sender or Slack DM
can qualify, and only if the request arrived after the rule was saved.
Sky checks the category, checks the proposed wording separately, and rechecks permission and destination before sending.
The account's sending switch still applies.
Ambiguous cases and failed attempts stay in the queue for review.

The daily percentage follows the same incoming waits as the moon.
Only confirmed automatic replies count toward Sky's share.
Reviewed replies, answers seen elsewhere and pending requests count in the total.
A dismissal removes a request from that total.
Delivery references live on the finished wait so seeing the same reply in the next scan cannot earn a second credit.

## The score

- A message that needs a reply is worth 100 points when it arrives.
  It loses 20 at each mark: 1 hour, 4 hours, 12 hours, 1 day, 3 days.
  After 3 days it is worth nothing, and after 7 days with no reply it leaves the list.
  The numbers live in `marks.ts`, which imports nothing so the web client can share them.
- Today lists the replies worth the most points first.
  Within each point value, the sender with the higher interaction score comes first.
  If both scores match, the newest message comes first.
- Replying earns whatever the message is worth at that moment.
  A day's score is the sum of what was earned that day.
- There is no daily maximum, on purpose.
  An average capped at 100 came first and was rejected: a day with 30 quick replies has to count for more than a day with 3.
- The score is a running total, never a pass or fail mark.
- A day is the notebook's day: it runs from when that day was started until the next one is started.
  A reply at half past midnight counts for the day still open, which is the day the Today page shows.
  Each entry keeps the `day` it was earned on, so a day's total never moves once the next day begins.

## The clock

- The clock stops between 22:00 and 07:00 local time (`QUIET_HOURS`), but only for the marks shorter than a day.
  The day marks follow the calendar.
  Leaving the night out of every mark would make "1 day" last more than a day and a half on the wall.
- The wait starts at the message Sky first flagged, kept as `waitingSince` on the stored item.
  A follow-up from the sender moves `receivedAt` and the item's `version`, never `waitingSince`.
  Otherwise a nudge two days later would make the message fresh again, and being chased would pay.
- The wait starts over after a reply, or after the owner cleared the message and the sender then wrote again.

## What ends a wait

- A reply Sky sees in the conversation.
  For a single message, the next owner turn ends the wait.
  For several messages, the scanners retain the competing requests across an owner turn so the model can match
  each request to the first reply that answers it.
  The reply's own time comes from the saved conversation or email thread.
  The scan's own time would be wrong whenever the app was closed while the reply went out.
- The tick on the Today card (`how: 'responded'`).
  It earns the message's points at the time of the click.
  When Sky later finds the reply itself and it is earlier, the entry moves to the reply's time.
- The X clears the message and earns nothing.
  Undo takes a tick's points back.
- Seven days with no reply are recorded in the last group, worth nothing, unless the owner cleared the message.

## Quick replies that never reach the list

The quickest replies go out before any scan flags the message, so the list never shows them.
They still count: a reply inside 4 hours to a direct message, an email, or an @mention earns by the same marks.
That is limited to once per conversation a day, or a long back-and-forth would earn on every turn.
Listed messages are not limited this way, because they are the ones the owner was shown.

A slow reply to a message that was never flagged earns nothing: nothing says that message needed an answer.
The usual case is a trailing "thanks", followed three days later by the owner starting a new topic.

## The moon

An empty list is the wrong target.
On a busy notebook it never happens: one old message nobody means to answer would block the mark for the week it
stays listed.
So the moon asks about one day's messages, and leaves the rest of the list out of it (`moons.ts`).

- **Which day.** A message counts for the day it came in, by when its wait began.
  The day ends when the owner leaves for the night, and what comes in later counts for the next day.
  `review/idle.ts` knows that moment when the next day starts on its own.
  A day started by hand does not say, so the evening then ends at 22:00, where the score's clock stops.
- **What counts as done.** A reply or a tick, before the next day begins.
  The X says the message never needed an answer, so it counts on neither side.
- **After leaving.** The idle check sees only the Mac, so a reply sent from a phone at night still counts.
  The scan finds it once the Mac wakes, and settles the day with the reply's own time for as long as a scan can look
  back.
- **A won day stays won.** A message Sky listed only after the owner had left is not held against the evening
  (`listedAt`), because the list they left was clear.
- **Only days Sky watched.** A day is counted when the open day changes between two scans.
  The day someone starts using Sky is the first one watched.
  Judging earlier days would call them full for want of evidence.

Every full day shows a moon on its summary.
Each month keeps one in the year's row: the full day with the most answers.
A quiet Sunday can win a month, and a busier day can take it over, so there is something to beat all month.

On Today the moon climbs as that day's messages are answered, and the last answer takes the whole screen.
It does so again only after five more answers (`useMoonrise.ts`), or a message that trickles in would set it off
every time.
It also waits while someone is typing or has a dialog open.

A day that also kept every streak is an eclipse.
The summary learns that from the streaks report, which arrives after the page does, so the page stays light until
then and night falls once.

## Where it is kept

- `state/needs-response/state.json` is the list itself, rebuilt on every scan.
- `state/needs-response/earned.json` is the record of finished waits: one entry per wait, kept for 60 days.
  It is a separate file so that a version of Sky without the score leaves it alone.
- `state/needs-response/moons.json` is how each day went, kept for good.
  The list and the finished waits are both forgotten in time, so a day can't be counted again later.
- All three live in the state directory, never in the notebook.

## Slack links

Saved message anchors identify the exact message on the card. Enterprise Grid restricts `chat.getPermalink`, so the scan
reads the message's own `thread_ts` through `conversations.replies` and caches the resulting URL for that message.
The Enterprise link uses Slack's own browser handoff at `/messages/` so it arrives in the signed-in workspace with
both the parent and reply timestamps. Existing saved links can use the same browser handoff while the scan runs.

## Notes

- 2026-11-25: the Gmail scan reads a thread once more when it leaves the inbox.
  Reply-and-archive is the usual way to answer an email, and the inbox listing alone never shows that reply.

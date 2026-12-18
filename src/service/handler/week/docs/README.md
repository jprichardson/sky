---
created: 2026-09-04
updated: 2026-12-18
---

# The week page

Design notes for `src/service/handler/week/` and the page that drives it,
`web/client/week/week.tsx`. The week is the notebook's unit of planning: the
week directory, day files created as needed, `week.md`, `checkins.md`. This page
shows it, and moves the two things a week needs moving: a day that is
waiting to start, and what is waiting for the week after.

## Getting there

The sidebar's Days list has a Week list under it with two entries, This
week and Next week. This week's stamp is the week's number, or, when a day
is waiting to be started, that day's name and "not started" with a dot; on
a phone the menu button carries the dot. The page is `/week`, or
`/week/2026-W36` for any week by its id; the header steps back to Last week
from this week, and back to This week from any other.

## What time it is

The page asks the notebook clock, never the machine's date. The clock runs
in the started day's own zone with hours past 24 until the next day starts,
so 30:52 on Thursday means Friday has come and has not been started: Friday
is due. Flying east does not trip this — Berlin 01:15 on Friday is Thursday
18:15 in Chicago, and the clock says so — because the zone is the day
file's, not the machine's.
This week is the week of that calendar day, so on a Monday morning with Sunday still unreviewed, this week is the new
one and Sunday's Day Review (and summary closure) is one step back.

## The blocks

- **Weekly summary.** A completed week with a saved summary opens in its reader.
  The Summary / Week record switch keeps the selected view in the URL.
  The reader shows accomplishments, progress against recorded goals, changes and highlights from each day.
  Goal meters compare measured progress with the original target when a revision is known.
  The saved input record identifies which days contributed, including after a missing daily is filled in.
  Older weeklies use their existing sections and daily openings. Custom Markdown remains readable.
  The complete weekly file and individual days open directly from the reader.
  A completed week without a summary can run `summary:week` from its record.
  Coverage uses the generator's daily-summary reader, so stubs and invalid frontmatter appear as gaps with repair links.
  Partial coverage requires an explicit choice; an existing weekly summary is kept.
  Generation belongs to the service, with one run per week and a restart hold, so navigation and page reloads keep it running.
  The page polls its status and offers retry after a failure.
- **Days.** Monday to Sunday, each in a word or two: “Summarized”; “today · started 6:20”;
  amber “Needs review” with a Review button; "not started yet" with a quiet Start button — the day
  pages carry the primary one, see the
  [day handler](../../day/docs/README.md#starting-a-day-from-the-page);
  dim "upcoming". Every day opens its dated page, including dates without
  a file. Opening is read-only; adding a plan item prepares an unstarted day
  file. The seven days also appear for a week with no directory yet.
- **Plan.** `week.md` read by heading: the priorities as a numbered list,
  the goals under their category, a goal struck by hand shown as done. Each
  goal carries a chip with what the latest check-in said about it — done,
  on track, at risk, no motion, dropped — matched by the words the two
  share, since the entry compresses each goal to a phrase; a goal the entry
  never named gets no chip. A week without a written plan, this one or one
  still ahead, offers to plan it: see [Planning the week](#planning-the-week).
  A short intention captured for this week goes straight into `## Goals`
  under `### To do`, without needing a workstream or a category decision.
  Capture creates a minimal plan when one is missing and preserves an
  existing plan. Retry receipts keep the original target week; an invisible
  per-capture marker in the plan prevents duplicates after an interrupted save.
  A file that holds only such lines is not a written plan yet: the block shows
  the lines and still offers to plan the week around them.
- **Check-in.** The latest entry of `checkins.md`: the grade and its
  verdict line, the suggested edits, and the way into the file.
- **For next week**, **Scheduled**, **Next** — on a week still ahead only.
  See below.

## Next week

A future week can have a plan before any day files exist. Things may also
be waiting for it in the standing files at the top of `time/`:

- `next-professional.md` and `next-personal.md` hold `## Week-Next`, the
  queue week:plan appends deferrals to and reads back when it drafts, then
  `## Next`, the person's backlog, and `## Content`. **For next week** is
  the queue; its add row appends through the same helper week:plan uses,
  stamped `(pushed 2026-W36)` with the week that pushed it. **Next** is the
  backlog, folded, each line one "Next week ›" from the queue.
- `schedule-professional.md` and `schedule-personal.md` hold `## YYYY-MM-DD`
  lists; day:schedule:update pulls a day's list into the day file when the
  day starts. **Scheduled** shows them by date: the week's own dates, later
  ones, and in amber the dates that came and went without the day starting,
  which the terminal only ever warned about. The add row's day pick follows the shared
  [date-routing rule](../../../../commands/all/day/docs/README.md#task-dates-choose-their-destination):
  a date up to seven days out goes straight to a day; later dates go to the schedule. Task-list
  annotations are hidden from displayed text but retained for day-start import.
  Repeated task text follows the [day item's copy-preservation rule](../../day/docs/README.md#the-days-items);
  scheduled copies have separate occurrence addresses and reject stale removals.

The × on any of these lines is the person's hand: the line leaves, and a
list it leaves empty leaves with it. Nothing else empties the queue —
planning reads it and proposes from it. A week is planned from its own page,
or in the terminal with `sky week:plan 37`.

Day start and task moves create individual days when needed. `week:plan`
creates its own directory without preparing the days. The lifecycle is
described in the [day commands](../../../../commands/all/day/docs/README.md#day-files-are-created-as-needed).

## Planning the week

The Plan block of a week with no written plan carries one button, and the plan is made in a dialog over the page.
The terminal's `week:plan` asks the person to type their list first and orders it for them.
The dialog turns that around: Sky reads the notebook and proposes the week, and the person ticks what stays.
Typing is only for adding a line of their own or giving Sky a direction.
The file that comes out is the same week.md, in the same shape, so the check-in, the weekly summary and the terminal
command read it unchanged.

Three steps, in the Most important dialog's frame:

1. **Priorities.** The standing order, started from the last plan that exists rather than only the week before, since
   weeks go by unplanned. Each line says whether it was kept or is new, with one reason. Lines Sky left out stay one
   tap away.
2. **Goals.** Candidates by Professional and Personal, each with two or three words on why it is on the list and one
   sentence of reason. Sky ticks what has to happen this week and leaves the rest for the person to tick. A direction
   reruns the proposal for the goals only; the order and every typed line stay.
3. **Review.** The plan as a document in the app's own editor, from `## Summary` on. The week heading and the dates
   are written by code, so they are not on screen to be broken.

The model's part is three stateless steps, in `lib/weekPlan/ai.ts`; the page holds every choice in between, and the
browser keeps the draft until the plan is saved, so the dialog can be closed, or the service restarted, mid-plan.

- **Propose** reads what `week:plan` reads, plus the open decisions and those still in force.
- **Compose** sees only the chosen lines. Priorities and ticked goals pass into the plan exactly as chosen, assembled
  by code; the model writes the summary and tidies the wording of lines the person typed. It has no notebook to add
  from, so what was ticked is what is saved.
- **Revise** applies one requested change to the plan under review, and is refused when the answer no longer has
  the plan's two lists.

All three run on the reasoning role with its effort turned down to medium.
The proposal can read a large amount of notebook context. Medium effort reduces the wait during interactive planning.

Saving creates week.md and never replaces a written plan: a second plan for the same week is refused with a link to
the first. The same save sent twice is one save. Quick additions already in the file are kept under the goals, and
the save takes the lock those additions take.

## Weekly check-ins

Run `sky week:checkin` to grade the week against its plan. The entry lands
in `checkins.md` and the week page shows it.

## Routes

All under `/week/_api`, mounted when the service has a notebook.

| Route | Does |
| --- | --- |
| `GET /` | This week's view |
| `GET /:id` | The week's view, `2026-W36` |
| `GET /:id/summary` | Daily coverage, saved weekly reader and file path, and generation status |
| `POST /:id/summary` | `{allowMissing?: boolean}` → start a background summary; 202 while running, 200 when already saved |
| `POST /capture` | `{text, requestId}` → a goal in the current calendar week's plan; answers `{id, path}` |
| `POST /:id/day/:ymd/start` | day:start for the day; answers the view |
| `POST /:id/queue` | `{text, category, day?}` → Week-Next, or the schedule file under the day |
| `POST /:id/queue/remove` | `{file, list, raw, occurrence?, revision?}` → the selected complete block leaves |
| `POST /:id/queue/promote` | `{file, list, raw}` → the line moves from its list into Week-Next |
| `POST /:id/plan/propose` | `{direction?, priorities?}` → Sky's proposal, what it read, and the week the order came from |
| `POST /:id/plan/compose` | `{priorities, goals, direction?}` → `{plan: {summaryLine, body}}` from exactly those lines |
| `POST /:id/plan/revise` | `{plan, feedback}` → the plan with the requested change |
| `POST /:id/plan/save` | `{plan}` → week.md is written; answers the fresh view, or 409 when a plan is already written |

The three model steps stream their progress when the page asks for an event stream.

A command that fails answers 502 with its message; without a command host
the two command routes answer 501. `mod.ts` holds the view and the
routes, `plan.ts` and `checkins.ts` the two file readers, `queue.ts` the
standing files, `planning.ts` the planning routes and the save, `createWeekHost.ts`
the in-process command runs and the planner. Tests run
against a temp notebook with a scripted clock and scripted commands.

Narrative: [2026-09-04 — the week page](2026-09-04-the-week-page.md).

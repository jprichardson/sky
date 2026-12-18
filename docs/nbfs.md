---
created: 2026-07-28
updated: 2026-12-18
---

# Notebook time and the notebook filesystem

Sky's file layout and its idea of "now" are the same design, seen from two angles. NBFS —
the notebook filesystem — decides where a thing goes based on *when* it happened, and
notebook time decides what "when" means. Get these two right and the rest of Sky is
bookkeeping.

Two claims to hold onto, because everything below follows from them:

- **The day is the unit.** Not the file, not the project. Everything a day produced lives
  in that day's directory, next to the day file.
- **A day can run past midnight.** It stays active until the next day starts.

## Path anatomy

How the tree nests below `time/` is configurable — see [Layouts](#layouts). This is the
anatomy of the **default** layout, `YYYY/W##/MM-DD`:

```
~/Sky/time/2026/W14/03-31/day.md
           │    │   │
           │    │   └─ day directory, MM-DD
           │    └─ week directory, the week number
           └─ year
```

Weeks run **Monday through Sunday** and are numbered: `W14` is Mon Mar 30 through Sun
Apr 5. Numbers are sky weeks — ISO mid-year, with the year as the outer boundary; see
[Layouts](#layouts) for what happens at New Year. There is no month level: a week is the
only container between the year and the day.

Day directories are named `MM-DD`, carrying their own month. That's what makes a week that
crosses a month self-describing:

```
time/2026/W14/
  03-30/  day.md      # Mon
  03-31/  day.md      # Tue
  04-01/  day.md      # Wed — April, same week directory
  04-02/  day.md
  04-03/  day.md
  04-04/  day.md
  04-05/  day.md      # Sun
```

Because the day directory names its own month, they sort chronologically inside the week
with no special marker, and any path can be turned back into a date without consulting a
calendar. That's `parseDateFromDayPath()`, and the document store, the GraphQL resolvers,
and `ai:chat` all depend on it.

## Inside a day directory

```
03-31/
  day.md                       # the day itself
  journal/
    gratitude.md               # one file per journal type
  actions/
    meetings/                  # sky meeting:new
    messages/                  # sky message:new, slack:new, email
    notes/                     # sky notes:new
    ai-chats/                  # saved sky ai:chat conversations
    google-docs/               # sky google:agent mission records
```

Every kind folder under `actions/` is named once, in `ACTION_KIND_DIRS`. `dayActionDir(kind, date)`
and `actionKindRel(kind)` build the paths and `isActionPath(kind, path)` recognises one; every writer
and reader goes through those, so renaming a kind folder is one entry plus a notebook move. The
chats folder also answers to its own names, `dayAIChatsDir(date)` and `isAIChatPath(path)`.

Commands write into these paths through `DayDirFileWriter`, which resolves the day
directory, creates parents as needed, and de-duplicates a colliding filename by appending
`-2`, `-3`, and so on. It returns the path *relative to the day directory* — which is
exactly the form the day file's Complete list links with:

```markdown
- 14:00 > Roadmap sync -> [Atlas sync — Q2 roadmap](actions/meetings/atlas-sync-q2-roadmap.md)
```

Relative links mean a day directory is self-contained. Move it, archive it, hand it to
someone — the links still resolve.

## Days are created as needed

`sky day:start` creates its target day when missing. Task moves can prepare a
single future day without starting it, and `sky week:plan` can save a weekly
plan before any day files exist. See the
[day-file lifecycle](../src/commands/all/day/docs/README.md#day-files-are-created-as-needed).

Tracking records live in annual `data/tracking/<year>/<slug>.csv` files, created
on first capture. See the [tracking design notes](../src/commands/all/track/docs/README.md)
for migrating legacy weekly CSVs.

## Storage roots

Choose a directory by asking what has to travel with the notebook and what belongs to this installation.

| Root in `#config` | Default | How Sky resolves it | Contents |
|---|---|---|---|
| `DIR_BASE` | `~/Sky/` | `dir` or `SKY_DIR` | The readable notebook, including days, goals and decisions |
| `DIR_USER_DATA` | `~/Sky-Data/` | `userDataDir` or `SKY_DATA_DIR` | Attachments, entity files and durable application state |
| `DIR_SKY_LOCAL` | `~/.sky/` | The current OS user's home | Configuration, installed extensions, browser profiles, process locks and upgrades |

Sky needs the local root before it can read `config.jsonc`.
`DIR_HOME` refers to the OS user's home, and `SKY_CONFIG_PATH` resolves to `DIR_SKY_LOCAL/config.jsonc`.
The environment overrides for notebook and data leave the local root in place.

Back up the notebook and its data together.
`DIR_STATE` stays under `DIR_USER_DATA` because it holds records such as project history and review decisions.
Some records use the absolute notebook path as a key, so preserve that path when restoring a backup.
If you sync these two roots, run one active installation per notebook.
Keep `~/.sky/` local and protect its settings and signed-in profiles separately.
[Process locks](../src/lib/jobs/docs/README.md) only coordinate writers on the same machine.

### Agent directories

`agentRoots(key)` in `#config` appends `agents/<key>/` to each of the three resolved roots.
It returns host paths only.
For example, with the defaults [agent setup](../src/lib/agents/docs/README.md) uses
`~/Sky/agents/atlas/` for the agent's notebook, `~/Sky-Data/agents/atlas/` for its attachments, files and state,
and `~/.sky/agents/atlas/` for its local runtime, including the VM disk.

The parent reserves the top-level `agents/` directory for independent notebooks.
Automatic notebook discovery, orphan checks and upgrade scans skip this tree.
A nested folder like `library/agents/` remains part of the parent notebook.
Directory layout alone provides no access control.

## Attachments and entity files are split from the notebook

Sky stores binary files in two directories under `DIR_USER_DATA` so the notebook remains easy to read and diff.

```
~/Sky-Data/
  attachments/2026/03/31/           # DIR_DAY_ATTACHMENTS — date-keyed day captures
  files/                            # DIR_FILES — entity and non-day files
    people/2026/ja/Jane-Doe/        # DIR_FILES_PEOPLE — business cards and person files
    library/guides/                 # files dropped onto non-day documents
  state/                            # DIR_STATE — persistent application records
```

`DIR_DAY_ATTACHMENTS` (`attachments/YYYY/MM/DD/`) holds time-bound day captures such as screenshots, voice memos,
PDFs, and chat or meeting attachments.
It keeps its on-disk folder name `attachments/` so existing synced history never has to move.
`dayAttachmentsDir()` builds these paths; `sky day:attachments:check` finds day attachments nothing references anymore.

`DIR_FILES` (`files/`) holds durable binary files owned by non-day notebook entities such as people, organizations,
projects, and library documents.
Each document references its files in `attachments:` frontmatter by path relative to `DIR_FILES` (for example,
`people/2026/ja/Jane-Doe/2026-03-31_101500_Jane-Doe-Card-Front.jpg`), so renaming or moving the markdown file later
never breaks existing file links.
Non-day document reads still fall back to legacy top-level `<userDataDir>/<dir>` paths so previously dropped files
continue resolving without moving them.

## Frontmatter belongs to the person

A notebook file is the person's document: every frontmatter key is one they could have
typed, and references are names (`rel`, `who`, `orgs`), never ids or paths that repeat a
name. Bookkeeping that only a program reads — content fingerprints, run state, which file
a name resolved to — lives under `DIR_STATE` (`<userDataDir>/state`), keyed so the program
finds it again without the file carrying it. A key the properties panel would have to hide
is the tell. Twice in September 2026 a writer put such a key in a file (`org_refs` on a
person, `audioClips` on an audio conversation) and both were taken back out; see
[fingerprints leaving the notebook](../src/service/handler/import/docs/2026-09-28-fingerprints-leave-the-notebook.md)
and the automations note in `src/_shared-ts/config.ts`.
The same holds for a block at the end of a file: a saved chat's machine record lives in state, keyed by the chat's
path ([the chat log leaves the notebook](../src/_shared-ts/models/Chat/docs/2026-11-21-the-chat-log-leaves-the-notebook.md)).

## Notebook time

### "Now" is the active day, not the clock day

`fetchNow()` doesn't ask the system what day it is. It reads today's day file, and if that
day was never started, it walks backwards until it finds one that was. The most recent
**started** day is the active day, and that's what "now" means.

If Monday is still the active day at 1:30 AM on Tuesday, notebook time is **Monday at 25:30**.
Your late-night work stays with Monday.

The hour is computed as `daysBack * 24 + clockHour`, so a day left open across two nights
reports `49:30` rather than silently rolling over. There's a 365-day safety limit on the
walk-back, and a notebook with no started day inside it — empty, or holding only days
prepared by a task move — has no notebook clock: `fetchNow()` throws, and the web pages
fall back to the machine's date. It never reads an unstarted file as "now".
In headless mode, `fetchNow()` and `fetchNowSync()` bypass the day-file walk-back and return calendar time directly
(`now.normalize()` in `fetchNow.ts`).

### An outside moment files the same way

A timestamp that arrives from outside — a Slack message's send time — goes through
`notebookTimeAt(when)`, which asks the same question of that moment: which day was open
then? It is the last day started at or before the moment, and the time is counted on that
day. A message sent at 00:30 Tuesday while Monday is still open is **Monday 24:30**, where
you would have filed it yourself at that moment, and it stays there after Tuesday starts,
because Tuesday started later. A day file nobody started (one an import prepared) never
takes over. The search looks back a week; a moment deeper into a stretch with no started
day files under its calendar day.

### Extended and negative hours

Times in the notebook are not clamped to `00:00`–`23:59`. The parser accepts any two-digit
hour, and `.normalize()` converts to a calendar date-time when you need one:

```
2026-03-31 25:30  →  normalize()  →  2026-04-01 01:30
```

Negative hours work too, and mean what arithmetic says rather than what you might guess:
`-7:56` is *seven hours and fifty-six minutes before midnight*, i.e. `16:04` the previous
day — not `17:56`. This falls out of `addHours()` producing signed values, and it's the
reason time math around day boundaries doesn't drift.

Conversions that cross a day boundary deliberately **keep** the extended form rather than
normalizing. Normalizing would refile the entry into the next day, which is precisely what
notebook time exists to prevent.

### Durations in older day files

```yaml
started: 08:30
ended: 12h
```

Older files may record the length of the day in `ended`.
Sky now uses a saved `summary.md` beside `day.md` to mark a reviewed day.

### Timezones are per day

Each day file carries its own `tz:`. It's set at `day:start` and can be corrected with
`sky day:timezone`. When you travel, past days keep the zone you actually lived them in, so
a meeting at `09:00` three time zones ago still reads `09:00`.

- `dayTimezone(date)` — the zone for a given day, falling back to the current notebook
  timezone when that day has no file
- `convertToNotebookTimezone(when)` — take an outside timestamp (an email header, a
  calendar event) and express it as wall-clock time in the day's zone. It's deliberately
  liberal: unparseable input warns and falls back to notebook now rather than throwing, and
  a bad `tz:` keeps the system wall clock. The day is the timestamp's calendar day;
  `notebookTimeAt(when)` takes the same input and places it on the day open at that moment
- `sky util:timezone` reads the system zone; `sky util:now` prints notebook now;
  `sky util:tz:convert` does natural-language conversions

## Date types — never JS `Date`

| Type | Use for |
|---|---|
| `PlainDate` | A date with no time — counting days, comparisons, directory paths |
| `PlainDateTime` | Date + time with no zone — where extended hours live |
| `ZonedDateTime` | Date + time + zone — an actual instant |

All from `#universal/dates/nbdt/mod.ts`. JS `Date` silently mixes local and UTC and shifts
by a day at zone boundaries, which in a notebook keyed by date means work filed under the
wrong day. `bun run dev:lint` fails the build on `new Date()`, `.toISOString()` and
friends. Convert at the boundary when a third-party library hands you one.

Sky requires Bun 1.4+, which ships the standard `Temporal` API enabled by default.
Temporal is now a safe dependency, and some nbdt components will migrate onto it over
time — nbdt's types deliberately mirror Temporal's. Extended hours are the part that
stays custom: `Temporal.PlainTime` cannot represent `25:30`.

## How commands accept dates

Most day-taking commands use the shared `dayArg()` / `dayFlag()` params, which accept
progressively shorter forms and default to today:

```bash
sky day:open 2026-03-31    # full date
sky day:open 3-31          # month and day, current year
sky day:open 31            # day, current month and year
sky day:open               # today
```

Some commands use the no-future variants, which reject a date ahead of today — useful where
backfilling is meaningful and forward-dating isn't.

`--when` flags take a date-time. Two variants exist: one defaulting to system time, one to
notebook time (`whenNBTime()`), which is what you want on anything that files into a day.

## Referring to another day

Documents that chain — a message thread continued across days — carry a `previous:` field
whose precision scales with distance. Same month gets `DD`, same year gets `MM-DD`,
anything older gets the full `YYYY-MM-DD`, each followed by the path below the day
directory. `computePreviousRef()` builds these. Short refs stay readable for the common
case without becoming ambiguous for the rare one.

## The API

Everything from `#shared/nbfs/mod.ts`. Path builders and parsers speak the configured
layout — the examples show the default:

| Function | Returns |
|---|---|
| `weekDir(date)` | `2026/W14` |
| `dayDir(date)` | `2026/W14/03-31` |
| `dayFile(date)` | `2026/W14/03-31/day.md` |
| `dayAttachmentsDir(date)` | `2026/03/31` |
| `dayActionDir(kind, date)` | `2026/W14/03-31/actions/recaps` — a day's folder for one kind of record |
| `actionKindRel(kind)` | `actions/recaps` — day-relative, the form the day file links with |
| `isActionPath(kind, path)` | Whether a path lies in that kind's folder, absolute or day-relative — the collection's types ask this |
| `dayAIChatsDir(date)` / `isAIChatPath(path)` | The chats folder by its own names, over the same table |
| `parseDateFromDayPath(path)` | `PlainDate` — the inverse of `dayFile` |
| `parseTimePath(path)` | The year, week, or day span a time-tree path covers, or `null` |
| `toTimeRef(path)` | `YYYY-MM-DD/subpath` — a path in *any* historical layout, reduced to its identity |
| `readDay(date)` / `writeDay(doc)` | A `DayDocument`, and back to disk |
| `fetchNow()` / `fetchNowSync()` | `ZonedDateTime` in notebook time |
| `dayTimezone(date)` | IANA zone string for that day |
| `convertToNotebookTimezone(when)` | `PlainDateTime` in the day's zone |
| `notebookTimeAt(when)` | `PlainDateTime` on the day that was open at that moment |
| `normalizeToPlainDate(input)` | `PlainDate` from a `PlainDate` or `YYYY-MM-DD` string |
| `computePreviousRef(path, date)` | A relative day reference |

Path builders return paths relative to `DIR_TIME` (`<notebook>/time`) and stay pure.
The disk-I/O helpers (`readDay`, `writeDay`, `fetchNow`, `fetchNowSync`, `dayTimezone`,
`convertToNotebookTimezone`, and `notebookTimeAt`) take an optional `timeDir` — either as a parameter or in an
options object — which is how the test suite runs against fixtures instead of your real notebook.

## Layouts

How day directories nest under the year is configurable. Every layout keeps the same
invariants — weeks run Monday–Sunday, day directories are named `MM-DD` and carry their own
month, a day's contents never split, and the year is the outermost boundary — so a layout
only decides how week directories are named and whether a month level sits above them.

The config value is the path shape itself:

| `nbfs.layout` | Day path | Notes |
|---|---|---|
| `YYYY/W##/MM-DD` | `2026/W14/03-31/` | **The default.** No month level — numbered weeks are the only container |
| `YYYY/MM-W##/MM-DD` | `2026/03-W14/03-31/` | The same tree with the week's month as a scannable prefix |
| `YYYY/MM/DD-DD/MM-DD` | `2026/03/30-05/03-31/` | The previous default (v1.1): weeks under month directories, named by first and last day numbers |

The `W##` layouts replaced v1.1 because its month level had to lie at month boundaries — a
week filed under its first day's month even when most of it belonged to the next month —
and because a `DD-DD` week range reads like an `MM-DD` day directory. Dropping the month
container and giving weeks shape-distinct names fixes both.

Week numbers are **sky weeks**, not ISO: mid-year the two agree, but every day files under
its own calendar year, so a week straddling New Year splits at the boundary — its December
days under `2025/W53/`, its January days under `2026/W00/`. (`W00` holds January days ISO
assigns to the old year; `W53` holds December days ISO assigns to the new year, or a
genuine 53rd week in long years.)

In the `MM-W##` variant the prefix is the month of the week's first in-year day, so the
boundary buckets are always `01-W00` and `12-W53`. It is a label, not a container: nothing
parses it and no file's location depends on it, and the parsers accept both `W##` forms
regardless of which is configured — flipping the label later is a plain rename migration,
not a format break.

### Configuring

In `~/.sky/config.jsonc`:

```jsonc
{
  "nbfs": {
    "layout": "YYYY/MM-W##/MM-DD"
  }
}
```

The setting governs the whole system — `weekDir()`, `dayDir()` and `dayFile()` build
configured-layout paths, commands write into them, and the parsers read them. An
unrecognized value warns at startup, lists the supported patterns, and keeps the default.

### Switching an existing notebook

Config and tree move together: change the setting, then re-file the tree.

```bash
sky nbfs:migrate              # dry-run: show the plan
sky nbfs:migrate --execute    # actually move
```

`nbfs:migrate` parses every layout the notebook has ever written — v1's `DD`/`xDD` day
directories, v1.1 week ranges including year-boundary artifacts, both `W##` variants —
moves every day directory (a day captured into but never started has no `day.md` and is
still a day), moves week-level files (`_tracking/`, `week.md`, …) along with the days,
cleans up emptied directories, and reports any leftover documents no layout claims. It refuses to run if two
sources map to one destination or a destination already exists, so a partial or repeated
run is safe. Stop the service and pause any file-sync tool watching the notebook while it
moves files, and commit the result to the notebook's git as a single rename-only commit.

### History

v1 named day directories with a bare `DD` and marked cross-month spillover with an `x`
prefix (`x01`). The marker sorted correctly but wasn't self-describing — you needed the
week directory to know what month `x01` meant — so v1.1 replaced both with `MM-DD`. v1 is
no longer selectable, but `nbfs:migrate` and `toTimeRef()` still read it.

v2 (2026-08-30) dropped the month directory and named weeks by number: `YYYY/W##/MM-DD`.
The month level was a container nothing read, and it misfiled every week that straddled a
month; the `DD-DD` range shared a shape with the `MM-DD` day directory. It became the
default the day the reference notebook moved — one `nbfs:migrate` run, one rename-only
commit. v1.1 stays selectable for a notebook that hasn't moved yet, and the `MM-W##`
variant keeps a month label on the week directory for scannable year listings.

## See also

- [Overview](overview.md) — the day file's contents, and the rest of the notebook
- [Architecture](architecture.md) — where this code lives and how it's used

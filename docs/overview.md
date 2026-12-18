---
created: 2026-07-28
updated: 2026-12-18
---

# Overview

The web app, CLI, and your editor all work with the same notebook.
Here's how the files fit together.

## The core loop

```
Self-reflection → Learning → Action → Accountability
```

1. **Self-reflection** — daily journaling with AI-generated questions that adapt to the
   day in front of you: weekday vs. weekend, start of the month, what you wrote yesterday.
2. **Learning** — pull the insight out of what happened instead of letting it evaporate.
3. **Action** — turn reflections into concrete tasks and commitments that land in a file.
4. **Accountability** — track what you said you'd do against what you actually did.

Sky uses dates and links between files to find the material relevant to a question.
In Chat, open **Context** to see which files Sky used.

## Markdown and CSV

Tracking entries live in CSV files.
Notes, journal entries, and meeting records use Markdown with YAML frontmatter.
A meeting might look like this.

```markdown
---
who: Jane Doe, John Smith
when: 10:00 - 10:45
medium: Zoom
summary: Atlas sync — Q2 roadmap
rel:
  - Acme Corp
tags: Product/Roadmap
---

# Atlas sync — Q2 roadmap

Discussed the roadmap for Q2...
```

No proprietary format, no database, no lock-in. It's readable with `cat`, searchable with
`grep`, editable in any editor, diffable and version-controllable with git. Sky's whole
value proposition rests on the fact that if Sky disappeared tomorrow you'd still have every
word.

The frontmatter is the structure the tooling leans on. `rel:` links documents to orgs and
people, `tags:` builds a slash-hierarchy taxonomy, and `when:` places a document in time
(the day directory already dates it). Commands maintain these for you, but nothing stops
you from typing them by hand.

## The day file

Your day is one markdown file that Sky manages:

```
~/Sky/time/2026/W14/03-31/day.md
```

```markdown
---
started: 08:30
ended:
location: places/US/NY/New-York/Manhattan
tz: America/New_York
---

# **2026-03-31 - Tue**

## Most Important
- Ship Atlas v1

## Professional Commitments
- Send Jane the migration plan by EOD

## Personal Commitments
-

## Professional Todos
- Review John's PR
- Draft the Q2 roadmap doc

## Personal Todos
- Pick up groceries

## Reminders
- Renew passport this month

## Streaks
- ~~Morning run~~
- Read 20 pages

## Professional Complete
- 09:30 > Standup with the Atlas team
- 11:00 > Deploy staging build
- 14:00 > Roadmap sync -> [Atlas sync — Q2 roadmap](actions/meetings/atlas-sync-q2-roadmap.md)

## Personal Complete
- 18:15 > Gym
```

Frontmatter fields, always in this order:

| Field | Meaning |
|---|---|
| `started` | Time you began the day (`sky day:start`) |
| `ended` | Optional duration in older day files, e.g. `12h` |
| `location` | Path into `places/`, e.g. `places/US/NY/New-York/Manhattan` |
| `tz` | IANA timezone the day was lived in |

Sections appear in a fixed order — Most Important → Commitments → Todos → Reminders →
Streaks → Complete. The category prefixes are `Professional` and `Personal`.

Two conventions worth knowing:

- **Complete items are timestamped, not checked off.** The format is `HH:MM > what you
  did`, optionally followed by `-> [Title](path)` linking to the document it produced.
  That's why the Complete list doubles as a timeline of the day.
- **Strikethrough means done in a list that isn't Complete.** `~~Morning run~~` in the
  Streaks list is a completion record and is never rewritten by tooling.

## Days follow sleep, not midnight

The active day lasts until the next day starts.
If Monday is still open at 1:30 AM on Tuesday, Sky records the time as Monday at `25:30`.
Once Tuesday starts, you can review Monday, choose which unfinished tasks to carry forward, and save a summary.

How notebook "now" is actually computed — plus extended and negative hours, per-day
timezones, and the date types — is [its own document](nbfs.md).

## What's in the notebook

```
~/Sky/
  time/                            # every day, filed by year / week / day
  ai/                              # the assistant's own space: memory/ holds its cross-session notes
  data/                            # tracking data, weather, location history
  decisions/                       # decision records
  goals/                           # personal and professional goals
  ideas/                           # idea capture
  journal/                         # question banks
  library/                         # evergreen reference notes, filed by topic
  me/                              # About me profile and writing style
  orgs/                            # organizations
  people/                          # personal CRM
  places/                          # location hierarchy
  projects/                        # projects, with open/ for active ones
  streaks/                         # habit definitions: active/ and archived/
```

Most of the volume is under `time/`, which has a structure of its own: one directory per
day, nested inside the week it belongs to, holding the day file and everything that day
produced.

```
~/Sky/time/2026/W14/03-31/day.md
```

That layout — and the reasoning behind it — is covered in
[Notebook time and NBFS](nbfs.md).

Dates are ISO 8601 (`YYYY-MM-DD`) everywhere — it sorts lexicographically, it's unambiguous
across locales, and it doesn't make you think.

## Where Sky stores your files

| Default folder | Setting | Contents |
|---|---|---|
| `~/Sky` | `dir` | Your Markdown notebook |
| `~/Sky-Data` | `userDataDir` | Attachments, files and saved application state |
| `~/.sky` | Automatic | Settings, browser sessions, extensions, locks and upgrade history for this installation |

You can keep the notebook in Git and back up the first two folders together.
Keep the third folder local to this machine.
See [storage roots](nbfs.md#storage-roots) for sync and restore considerations.

## Configuration

`~/.sky/config.jsonc` — written by `sky init`, JSONC so it can carry comments:

```jsonc
{
  // Config version (do not change manually)
  "version": 1,

  // Root directory for your notebook
  "dir": "~/Sky",

  // Portable data (attachments, files and state)
  "userDataDir": "~/Sky-Data",

  // Where commands look for user-dropped files when a --from-* flag omits its path
  "inputDir": "~/Desktop",

  // Where commands write files for you — generated images, PDF exports, saved transcripts
  "outputDir": "~/Desktop",

  // Preferred editor for opening files after creation
  "editor": "code",

  // Life domains — the prefix on day-file sections. Fixed for now.
  "categories": ["Professional", "Personal"],

  // Extra command directories, for commands you keep outside this repo
  "commands": {
    "dirs": ["~/sky-extras"]
  },

  // Slack workspace used by slack:* commands
  "slack": { "workspace": "https://yourteam.slack.com" },

  // Port for the Sky service
  "server": { "port": 9999 }
}
```

**Model roles.** In **Settings → AI → Models**, assign presets to roles such as `chat`, `reasoning`, and `fast`.
Sky saves these choices in `ai.roles`.

**`commands.dirs` makes Sky extensible without forking.** Point it at your own directory of
commands and they get discovered, named, and tab-completed exactly like the built-ins.

**API keys never go here.** Add them in **Settings → Connections** or use the environment variables described in the
[install guide](INSTALL.md#6-prepare-the-ai-connections).

**`categories` is fixed at `Professional` / `Personal`.** The day skeleton, goals files, and
recurring and scheduled items all assume that pair, so editing the array doesn't change the
sections Sky writes. The key is in the config to reserve the shape, not to be tuned.

**Day startup.** `commands.day.start` lists the commands Sky runs before recording the day's start time.
See [Start your first day](INSTALL.md#8-start-your-first-day) for the setup that uses only the public repo.

### Environment overrides

Environment variables win over the config file — useful for testing against a scratch
notebook without touching your real one.

| Variable | Overrides |
|---|---|
| `SKY_DIR` | `dir` |
| `SKY_DATA_DIR` | `userDataDir` |
| `SKY_CODE_DIR` | `codeDir` |
| `SKY_INPUT_DIR` | `inputDir` |
| `SKY_OUTPUT_DIR` | `outputDir` |

The service's settings pages live at `/settings` — Appearance, Me (About me, Writing style, Spelling & grammar),
AI (Models, Speech & audio, Prompts), Connections, Browser automation, Extensions, Notebook (Files & folders,
Day review & catch-up, Reminders), Advanced, Experimental, and About Sky.
Its Advanced section shows this file resolved: every value, and whether it came from the file, a default, or one of
these variables.

## Where to go next

- [Notebook time and NBFS](nbfs.md) — the file layout and time model in depth
- [Commands](commands.md) — what's actually available
- [Architecture](architecture.md) — how the code is laid out, and how to add a command

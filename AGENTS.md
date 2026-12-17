---
created: 2026-04-12
updated: 2026-12-17
---

# AGENTS.md

Project knowledge for AI coding agents. This is the only agent instruction file in the repo.

## ⛔ NEVER COMMIT REAL NOTEBOOK DATA

This repo is **public**. Nothing observed in the personal notebook (`~/Sky`) — project names, people, orgs, file paths, sizes, dates — may appear in code, comments, test fixtures, fixture paths, docs, or commit messages. Use clearly synthetic names (`Atlas`, `Jane Doe`). **Grep the staged diff for every real name you saw before every commit.** Full rule: [Never Hard-Code Real User Data — Use Mock Data](#never-hard-code-real-user-data--use-mock-data) below.

## Project Overview

Sky is a CLI and file system for organizing your life — daily journaling, task management, personal CRM, goal tracking, and AI-powered reflection. Everything is a markdown file with YAML frontmatter. No database, no lock-in.

**The core loop:** Self-reflection → Learning → Action → Accountability

**Vision:** Sky evolves into an AI co-CEO — an agent that knows your goals, relationships, commitments, and context deeply enough to act on your behalf. It starts as a personal operating system (journaling, tasks, CRM) and grows into an autonomous partner that can manage communication, track accountability, and help you scale across everything you're responsible for. The plaintext foundation exists so the AI always has full, unmediated access to your data.

## Tech Stack

| Tool | Purpose |
|------|---------|
| [Bun](https://bun.sh) | Runtime, package manager, test runner |
| TypeScript | All application code |
| [oxfmt](https://oxc.rs) | Code formatting |
| [oxlint](https://oxc.rs) | Linting |
| [tsc](https://www.typescriptlang.org) | Type checking (TypeScript 7, native Go binary) |

**Bun's exact tested/default version is 1.4.4.**
The root [`.bun-version`](.bun-version) pins the runtime, and the root
[`package.json`](package.json) mirrors it with `"packageManager": "bun@1.4.4"`.
CI reads `.bun-version`; keep both declarations in sync.
Verify `bun --version` matches the pin before installing dependencies or running checks.
These declarations do not switch the installed runtime: Sky's launchers use `bun` on `PATH`.

Treat a Bun version bump as explicit upgrade work, with startup performance measured against the current pin first.
Keep the version declarations and the pinned install instructions in [INSTALL.md](docs/INSTALL.md#1-install-bun) in sync.

## Project Structure

```
sky-oss/
  bin/                   # Shell scripts
    sky                  # CLI entry point (symlink target)
    sky-service           # Service launcher for launchd
  services/              # macOS launchd plist templates
  extensions/            # Editor extensions
    vscode/              # VSCode completions for people, projects, tags
  src/                   # Core application (TypeScript, runs on Bun)
    _shared-ts/          # Shared models, parsers, utilities
      models/            # Core data models (Day, Person, Meeting, Journal, etc.)
      nbfs/              # Notebook filesystem utilities (dayFile, dayDir, weekDir)
      universal/dates/   # Date manipulation (PlainDate, PlainDateTime, ZonedDateTime)
      fs/                # Cross-runtime file system operations
      sys/               # Cross-runtime process/system operations
    commands/            # CLI commands (convention-based: path = command name)
      all/               # Command implementations
        day/start.ts     # → sky day:start
        journal/new.ts   # → sky journal:new
        ai/chat/mod.ts   # → sky ai:chat
        services/mod.ts  # → sky services
      lib/               # Command runner infrastructure
    lib/                 # Application libraries
      services/          # launchctl service management
    service/             # GraphQL server, file watcher, and the web app's HTTP routes (handler/)
    web/                 # The web app's React client (client/, one folder per feature) and its bundler
    test/                # Test infrastructure
    tmpl/                # Templates for new documents
```

## Convention-Based Commands

The file path maps to the command name:

```
commands/all/day/start.ts       → sky day:start
commands/all/journal/new.ts     → sky journal:new
commands/all/ai/chat/mod.ts     → sky ai:chat
```

Commands export a class extending `Command` with a static `description` and a `run()` method returning `CommandResult`.

A command manifest (`~/.sky/sky.commands.json`) caches discovered commands for fast lookup and tab completion. Run `sky cli:commands --rebuild` to regenerate it after adding or removing commands.

## Development Commands

All commands run from `src/`:

```bash
bun run dev:check        # Full gate: fmt + lint + typecheck + extension checks
bun run dev:fmt          # Format (oxfmt) — fixes what dev:check's fmt step flags
bun run dev:lint         # Lint (oxlint + banned-apis + tasks)
bun run dev:typecheck    # Type check (tsc)
bun run dev:test:unit    # Run tests (bun test)
bun run dev:test:web:browser  # Every web app browser test, the SKY_BROWSER_TESTS ones included (CI runs these too)
```

**`dev:check` is mandatory after code changes.** It chains fmt (check-only), lint, typecheck, and the VS Code extension's own checks; if the fmt step fails, run `dev:fmt` to fix and re-run.

## Testing

- Runner: `bun test`
- Files: colocated with source, named `*_test.ts`
- Assertions: riteway-style `assert({ given, should, actual, expected })`
- Run specific tests: `bun test path/to/file_test.ts`
- Run all unit tests: `bun run dev:test:unit`

## Never Hard-Code Real User Data — Use Mock Data

> ⛔ **HARD RULE — ZERO TOLERANCE. This repo is public. A leaked name pushed to GitHub cannot be unpublished.** This rule was violated once (2026-07-20: real project names from the notebook ended up in test fixtures and code comments, and required a full history rewrite). Never again.

Real user data is **anything observed while working — from ANY source**, not just what the user types in conversation:

- Data shared in conversation (names, addresses, coordinates, share/Maps links, emails, phone numbers, account IDs, API keys)
- **Anything seen while exploring the notebook** (`~/Sky` or wherever `dir` points): project names, folder names, people, orgs, file paths, file sizes, dates tied to real content
- Service/log output, GraphQL query results, command output containing notebook content

None of it may be baked into anything committed to the repo:

- Test fixtures, sample data, and expected values — **including fixture file paths** (`/projects/open/<RealName>/...` leaks just as hard as file contents)
- Command `usage` examples, flag descriptions, and `descriptionLong` text
- Code comments, doc examples, and templates (`tmpl/`)
- Commit messages

Substitute clearly fake / mock data instead — real personal data (e.g. someone's home coordinates or a link to their house) does not belong in source control. Good substitutes:

- Names → `"Jane Doe"`, `"Beach house"`, `"Joe's Cafe"`
- Project names → `"Atlas"`, `"Widget-V2"`, `"Team-Survey"`
- Coordinates → public landmarks (e.g. Eiffel Tower `48.85837, 2.294481`)
- Links / URLs → placeholders like `<google-maps-link>` or `https://example.com/...`
- Emails → `jane@example.com`

It's fine to use a real value transiently to **verify** behavior (run the command, resolve a link), but scrub it from every committed file afterward and delete any throwaway script that captured it.

**Mandatory before every commit:** grep the staged diff for every real name/value you encountered during the session (`git diff --staged | grep -i "<name>"`). If you explored the notebook at all, assume leakage until the grep proves otherwise.

## Documentation Readability

Apply these guidelines to all documentation, including READMEs, design notes, and `AGENTS.md`.
Wrap prose at roughly 120 characters per source line, splitting long sentences across lines as needed.
Prefer starting each sentence on a new line so edits stay easy to review in diffs.

Keep each paragraph focused on one thought, and split long paragraphs where the subject changes.
Treat these as readability guidelines; keep code, tables, URLs, and syntax intact when wrapping would damage them.

## Subsystem Docs — Design Notes & Problem Logs

Non-obvious design context lives next to the code that owns it, in a `docs/` folder beside the module (index: `git ls-files '*docs/*.md'`). Before non-trivial work in a subsystem, check for one and read its README.

**Document durable reasoning, not every change.** A separate design note or problem narrative is warranted for:

- Substantial architectural or product decisions: responsibilities, boundaries, data models, or workflows with meaningful tradeoffs or rejected alternatives.
- Hard-won debugging knowledge: a non-obvious root cause or external constraint that a future maintainer would otherwise have to investigate again.
- Cross-cutting contracts or invariants whose rationale cannot be understood from the code and tests or explained in a short local comment.

**Routine changes do not need new docs, README entries, or verification logs.** Examples include chat titles, labels and copy, minor layout or styling adjustments, straightforward bug fixes, and mechanical refactors. A behavior change, a large diff, time spent implementing, or passing tests does not by itself justify documentation.

Before adding documentation, identify the future mistake or repeated investigation it will prevent. If there is no concrete answer, skip it. Prefer clear code and a brief local comment when those convey the reasoning; keep implementation summaries and routine validation in the commit or PR description.

- `docs/README.md` — current design: the mental model needed before changing this code. Make a narrow correction when existing text becomes inaccurate; do not grow it into a feature-by-feature change log.
- `docs/YYYY-MM-DD-<slug>.md` — dated problem narratives: what was wrong, what was tried and rejected, why the fix works. Append-only, never retro-edited — a dated file is allowed to be stale.
- Every doc opens with YAML frontmatter carrying `created:` and `updated:` dates (`YYYY-MM-DD`). Bump `updated:` on every edit.
- Dated lists in a README (`## Notes`, `## Verified`) run newest first. A new entry goes at the top of its list, never appended at the bottom.
- One home per topic — the module where the pieces compose, not where the mechanisms live. Other dirs the topic touches get a pointer line in their README, never a copy.
- Cross-cutting topics with no owning module: `docs/topics/<slug>/` at repo root.
- These files obey the mock-data rule above. Distill narratives with synthetic examples; raw session transcripts containing real notebook content stay out of the repo.

When a change meets the threshold above, use its existing topic home and the smallest useful addition. Add a dated problem narrative only when the investigation or decision history itself is worth preserving; create a new `docs/` folder only for a topic that needs one.

## Key Conventions

### Product and Design Direction

- Extend Sky's existing look and feel in every design and mockup. Reuse the actual app shell, color tokens, typography, controls, and layout conventions. A request for a contemporary, agentic experience does not authorize a new visual identity or a replacement navigation layout. Inspect the live theme and owning components before designing.
- Sky should feel like a contemporary product for the agentic era: generous, readable typography, clear hierarchy, and room to focus. Avoid cramped small-font layouts, Windows-like enterprise panels, and the visual feel of 2009-era ExtJS applications.
- Scope product work around the user's desired outcomes before designing screens. When asked to refine the concept through questions first, ask and wait for the answers before creating mockups or writing code.
- Consider the new-user experience in every new feature and UI/UX change. Account for users arriving with no data, configuration, or knowledge of Sky's conventions. Use helpful empty states and clear next actions to minimize time to a first useful result.
- **Explain the issue clearly.** When an action fails or is blocked, identify the affected item(s), explain why in plain language, and state what happened to the requested action. Include enough context or a link to inspect the problem; never make users guess which item an error refers to.
- **Offer a way to resolve it.** Whenever possible, provide a concrete action alongside the explanation that helps the user complete their goal. For example, let users review a duplicate and skip it while moving the remaining items. Preserve their selections and inputs, allow unaffected items to proceed when safe, and require an explicit choice before deleting or overwriting content.
- Apply judgment about when onboarding needs to change. Address prerequisites where they become relevant—for example, guide users through connecting an account or providing an API key when a feature requires it. Features such as journaling or bios may warrant onboarding changes when they help users get value sooner. Keep setup focused and defer optional steps.
- Sky's strongest "aha" moment is still being discovered. Treat potential paths, such as connecting email or following Slack channels, as hypotheses to learn from.
- For the universal inbox, the intended outcome is for Sky to respond on the user's behalf to most inbound messages and requests, preserving the user's decision capacity for their highest-value work as a CEO. Design around delegated resolution and meaningful human decisions.
- Preserve clear descriptions of each situation and access to prior/source messages. This context should make the decisions that reach the user easier to understand and resolve.
- **Deleting user files always means Trash.**
  Whenever the app or a user request says "delete" for user files, documents, attachments, or source files,
  move them to the OS Trash (`trashFile` / `defaultTrashDir` in `src/service/handler/attachments/keep.ts`)
  — 100% of the time, never permanent unlink or `rm`.
  That guarantees recourse for recovery.
  Permanent removal is only for Sky's own disposable staging, temp, or cache files.
- **Browser sign-ins must persist.** Respect the person's selected browser connection: when their existing Brave is connected, use its live sessions through the Playwright extension and disconnect without quitting Brave. Otherwise use Sky's persistent browser profile across tasks, pauses, retries, and service restarts. Do not create a disposable profile for each run or delete login state during task cleanup. Task authorization and saved browser sessions have separate lifecycles. Temporary profiles belong in isolated tests or an explicitly requested temporary session. See [browser session ownership](src/lib/browser/docs/README.md#credential-backed-tasks).

### Browser Page Titles

- Whenever creating or changing a web UI screen, ensure its browser tab/page title (`<title>` / `document.title`) reflects what the user is currently viewing or working on. This applies to every screen, including existing screens touched by the change.
- Use the most specific meaningful user-facing context available: the selected tracker metric, open document or meeting title, person or project name, chat subject, or section name. Follow Sky's existing title conventions. For example, a synthetic `/tracking/sample-metric` page could use `sky · Sample Metric`.
- Loading, empty, and error states must still identify the screen with a useful fallback title. A generic `sky` alone is insufficient.
- Keep the title in sync with navigation, the active item, and changes to the item's name or title. Verify direct page loads, navigation between screens, and browser back/forward navigation; shell updates and background refreshes must preserve the current screen's title.

### HTML Mocks

**All HTML mocks and mockups must be created in a temporary folder outside the repository**, such as a directory created with `mktemp -d /tmp/sky-html-mock.XXXXXX`. Keep their supporting CSS, JavaScript, images, and preview artifacts in that temporary folder too. Never create them in the repo root or any repo subdirectory, including gitignored folders.

### Browser Text Selection

- **Preserve text selection across unrelated renders and background polling.** Render read-only HTML with the shared `RenderedHtml` component in `src/web/client/lib/renderedHtml.tsx`.
- **Never create a fresh `dangerouslySetInnerHTML` prop object during a client React render.** React compares the object by identity and can replace unchanged text nodes, destroying the browser's selection. Memoizing just the HTML string is insufficient; the shared renderer memoizes the prop object by that string.
- A view that must manage its own DOM (for example, syntax highlighting) must update it only when the HTML changes. Preserve existing text nodes during unrelated updates.
- When fixing a shared rendering bug, search the web client for the same pattern and fix every affected surface. Verify in a browser that selection survives background refreshes, including a drag across a refresh and a range spanning paragraphs, and that changed content still appears.

### React Component Files

The web client follows the common React file-naming convention.

- Name a file that exports a component after that component, in PascalCase: `MapCard.tsx` exports `MapCard`.
- Export one component per file.
  Its own types, constants and small helpers can sit beside it, and so can private components that only it renders.
- Give each hook its own file named after the hook, such as `useHiddenWorkstreamDeletions.ts`.
  Modules without components keep camelCase names, such as `camera.ts`.
- Name a test after the module it tests: `snap_test.ts`, `WorkstreamsMain_test.ts`.
  Name a component's stylesheet after the component: `WorkstreamDetail.css`.
- Let the feature folder be the namespace; never repeat its name as a file prefix.
  For example, `workstreams/camera.ts`, not `workstreams/workstreamsCamera.ts`.
- Most older client files still use lowercase names; `workstreams/` is converted, so use it as the reference.
  Don't copy the old pattern.
  When renaming a file, update every import and commit the rename by itself so git keeps the file's history.
  On macOS, a rename that only changes capitalization needs `git mv`.
  Otherwise git keeps the old name and Linux CI breaks.

### Imports

Use subpath imports with `#` prefix (configured in `package.json`):

```typescript
import * as config from '#config'
import { readTextFile } from '#shared/fs/mod.ts'
import { runCommand } from '#lib/sys/mod.ts'
import { Command, CommandResult } from '#commands/mod.ts'
```

### Date/Time — NEVER use JS Date

Use `#universal/dates/nbdt/mod.ts` exclusively:

- `PlainDate` — dates without time (counting days, comparisons)
- `PlainDateTime` — date + time, no timezone (local events)
- `ZonedDateTime` — date + time + timezone (actual moments)
- `PlainDate.today()` — get today's date

**NEVER use `new Date()`, `Date` type, `.toISOString()`, or any JS Date APIs.** They silently mix local and UTC time, causing dates to shift by a day. When external libraries return JS `Date` objects, convert to nbdt types immediately at the boundary.

As of Bun 1.4 the standard `Temporal` API ships enabled in the runtime, so it is now safe to depend on. nbdt's types were shaped after Temporal's, and some nbdt components will migrate onto it over time. Keep importing from `#universal/dates/nbdt/mod.ts` — migration happens inside nbdt, not at call sites — and extended hours (`25:30`) stay nbdt-only: `Temporal.PlainTime` cannot represent them.

### IDs for User Content

- **Default to `YYYY-MM-DD_HHMMSS_Case-Preserved-Summary`** for new user-content IDs and filenames, including content Sky creates on the owner's behalf. Example: `2025-03-15_123456_Atlas-API-Update.md`. Do not default to random UUIDs or opaque hashes for these records.
- Use a short, descriptive title or summary, slugified while preserving capitalization and acronyms. Use Haiku or Cerebras to generate the summary when a suitable title is not already available. Reuse existing naming helpers where possible. If naming fails, save with a descriptive fallback from the title or content; successful content creation must not depend on a naming model.
- Allocate the ID once, using the creation time and the owning subsystem's consistent timezone convention. Preserve it across edits and title changes so references remain stable. Do not rename existing records solely to adopt this convention.
- Check for collisions atomically when creating the record, including on case-insensitive filesystems. Add a numeric suffix such as `-2` when needed; never overwrite another record. Second precision alone does not guarantee uniqueness.
- Use a different identifier when its purpose requires it: preserve provider-assigned IDs and existing external references; retain natural canonical keys such as a daily journal's date; use deterministic keys for deduplication or idempotent retries; use opaque identifiers when a public ID must conceal private content, and cryptographically random values for secrets or access tokens. These can coexist with a readable content name. Record a concrete reason near the code when departing from the default for a new content record.
- Places use geographic/category/name paths and plain name filenames, with numeric suffixes for collisions.
  Do not prepend capture timestamps or add year directories to place identities.

### File System Operations

```typescript
import { readTextFile, writeTextFile, exists, walk, readDir } from '#shared/fs/mod.ts'
// or
import { readFile, writeFile } from 'node:fs/promises'
```

### Process/System Operations

```typescript
import { env, exit } from '#shared/sys/mod.ts'
import { runCommand } from '#lib/sys/mod.ts'
```

### General Conventions

- **Date format**: YYYY-MM-DD everywhere
- **Markdown files**: YAML frontmatter for metadata
- **File organization**: Week-based directory structure under `time/` (see `nbfs` skill)
- **Configuration**: `~/.sky/config.jsonc` — user config (dir, editor, categories, AI models)
- **No direct runtime APIs**: Never use `Deno.*` APIs. All system operations go through `_shared-ts/` abstractions.

## Dependencies

**Adding a dep:** `bun add <package>` from `src/`. Always install the latest stable version — check with `npm view <package> version` first.

### This repo has multiple independent installs

There is no single install that sets up the whole repo. Each project has its own lockfile and its own (gitignored) `node_modules`:

| Project dir | Lockfile | Manager | Contents |
|---|---|---|---|
| `src/` | `bun.lock` | bun | **The real app (`sky`)** — all runtime deps, incl. the Vercel AI SDK (`ai`, `@ai-sdk/*`) and `openai`. **This is the install that matters.** |
| `./` (root) | `bun.lock` | bun | Thin `packages/*` workspace (`@skywrite/commands`, `@skywrite/core`) only — **no third-party deps**, so installing here is nearly a no-op. |

**Trap:** installing only at the repo root does NOT install the app — the app's deps live in `src/`. Always install from `src/`.

### Restoring deps (fresh checkout, or a machine move where `node_modules` didn't come along)

`node_modules/` is gitignored, so it never syncs (Tresorit/Dropbox) and a fresh checkout has none. Restore at the exact locked versions **without modifying any lockfile**:

```bash
cd src && bun install --frozen-lockfile      # ← the one that matters (app + AI SDK)
cd .. && bun install --frozen-lockfile       # root workspace (near-noop)
```

`bun install --frozen-lockfile` installs strictly from `bun.lock` and fails instead of rewriting it — it never modifies the lockfile. Note it still *installs missing* packages (it just won't *change versions*), so it's the right tool after a partial sync.

## Configuration

Sky reads from `~/.sky/config.jsonc`:

```jsonc
{
  "dir": "~/Sky",              // Notebook content directory
  "userDataDir": "~/Sky-Data", // Attachments, files and durable state
  "codeDir": "~/sky-oss",      // Sky code directory
  "editor": "code",            // Preferred editor
  "categories": ["Professional", "Personal"]
}
```

Use the [storage roots](docs/nbfs.md#storage-roots) from `#config`.
`DIR_BASE` holds the notebook, `DIR_USER_DATA` holds its portable data, and `DIR_SKY_LOCAL` (`~/.sky/`)
holds settings, sessions, process locks and other machine-specific files.
`DIR_HOME` is the OS user's home.
Use `agentRoots(key)` for an agent's host paths and keep top-level `agents/` out of parent notebook scans.

## Questions Are Questions, Not Requests

When the user asks a question, answer it. Do not write code.

- "Should we do X?" → Give your opinion. Do NOT implement X.
- "Why does this work this way?" → Explain. Do NOT refactor it.
- "What do you think about this approach?" → Discuss. Do NOT rewrite the code.

Only write code when explicitly asked: "do it", "yes", "go ahead", "build it".

## Code Quality

After modifying any TypeScript code, run the full gate from `src/`:

```bash
bun run dev:check
```

It chains fmt (check-only), lint, typecheck, and the VS Code extension's checks (stripcheck, depparity, syncTitles). If the fmt step fails, `bun run dev:fmt` fixes it. Fix any errors before proceeding. Run it after creating/editing TypeScript files and before committing.

## Git and Commits

- Never stage or commit files without explicit permission
- Always check `git diff --staged` before committing
- Commit message format: [Conventional Commits](https://www.conventionalcommits.org/) — `type(scope?): subject`
- Types: feat, fix, docs, style, refactor, perf, test, chore, revert, build, ci
- Examples:
  - `feat(journal): add weekly reflection summary`
  - `fix(service): prevent server starting on import`
  - `refactor(commands): move releases to sky-extras`
  - `docs(agents): add conventional commit examples`
  - `test(day): add recurring pattern matcher tests`

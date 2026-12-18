---
created: 2026-08-26
updated: 2026-12-18
---

# Upgrading Sky

Sky can update a [Git installation](INSTALL.md) independently of its notebook.
Click the Sky icon to open **About Sky**.
The page reads local update activity every five seconds and reconnects automatically after a restart.
It checks `origin/main` when you open the page, when the installed commit changes and when Sky reconnects.
**Check again** refreshes that comparison without installing anything.
Times use your browser’s time zone.
The time beside a commit comes from Git.
Update history shows when Sky finished each check or installation.

## Turn on automatic updates

Automatic updates start off.
In **About Sky**, turn on **Update overnight** on a personal Mac or **Update between assignments** on a headless host.
**Allow notebook changes** is a separate permission.
Leave it off to install app updates without calling a model or planning migrations.
Sky checks the candidate CLI, web app and offline queue compatibility and can roll back a failed restart.
It skips notebook compatibility review, so a build that expects a new file layout may need a later migration.
The notebook checkpoint stays where it was, even across multiple app updates.
Turning this option on later lets the updater review the skipped changes and migrate the notebook.

You can also choose one mode from the terminal.
Add `--migrate` only to enable automatic model review and notebook changes.

```bash
sky upgrade:settings --mode personal
```

```bash
sky upgrade:settings --mode autonomous
```

- **Personal** checks once between 22:00 and 04:00 local time.
  The computer must be awake, with more than three hours of inactivity and a started notebook day before today.
  Recent input in connected Sky pages, including on a phone, counts as activity.
  Background sync and polling leave the timer alone.
  If someone returns during preparation, Sky defers the update.
  A missed night waits for the next eligible night.
  Personal updates wait for the full CI gate (`personal-ready`).
- **Autonomous** asks Git for the SHA of `main` every 60 seconds.
  A push usually becomes visible at the next check.
  Headless installations running autonomous mode can update once the core and security CI gate (`autonomous-ready`)
  passes, while longer web browser and VS Code extension tests finish.
  Non-headless installations still wait for `personal-ready`.
  CI, rehearsal, active work and any enabled migration review determine when an update can go live.
  An installation in a VM has its own checkout, notebook, settings and history.

The supervised Sky service runs the scheduler.
With the service stopped, keep `sky upgrade:watch` running or call `sky upgrade:watch --once` for one due check.
Two schedulers on the same installation share the same interval.
Use `sky upgrade:settings` to inspect permissions or `sky upgrade:settings --mode off` to disable automatic updates.
Manual commands work with either setting.

## What migration review uses

Automatic updates use this review only with **Allow notebook changes** on.
Manual `sky upgrade:plan` and `sky upgrade` still request a review when preparing a new plan.

The installed Git SHA and the last build verified for this notebook can differ.
Sky reviews from the notebook's checkpoint to one pinned target, including skipped commits and the net source diff.
It checks old and new readers and writers against the structure of the actual notebook.
A folder renamed twice can move directly to its final name.
The code is authoritative, so a missing migration note cannot exclude a commit.

Sky sends committed changes, commit messages and selected source files to the reasoning model configured in Settings.
It includes structural counts for identifiers found in the inspected readers and writers.
Check that provider and any usage costs before enabling migrations.
The review omits notebook bodies, field values, personal filenames and local configuration.
An incomplete review or unavailable model leaves the checkpoint unchanged.

Sky can move files and folders, rename simple top-level YAML fields and Markdown headings, and update supported
links and relationships.
A model proposes changes as data.
It cannot run commands or supply a migration script.
Unsupported changes, ambiguous matches, and collisions require owner review.

## Check, preview and approve a specific update

```bash
sky upgrade:check
sky upgrade:plan
sky upgrade
```

- `upgrade:check` fetches `origin/main` and reports the installed build, checkpoint, target, Git blockers and CI gate
  status.
  It checks `personal-ready` by default to match manual upgrades, and prints the gate name and GitHub Actions run URL
  when available.
- `upgrade:plan` previews edits on a copy and prints a plan ID.
  Use `sky upgrade:plan --id <id>` to inspect a saved plan without another model call.
- `upgrade` by itself prepares and rehearses a fresh plan without changing live files.
  Review that command's plan ID if you want to apply its result.
  Manual `upgrade:plan` and `upgrade` always require `personal-ready`, even when reusing a plan cached during an
  autonomous check.

To approve a particular plan, including its listed notebook changes, run the following with its full ID.

```bash
sky upgrade --execute --plan <id>
```

Sky rechecks the plan, stages a separate Git worktree, installs locked dependencies and verifies a private copy.
It waits for active Sky commands, requests and detached jobs, saves a recovery snapshot, applies the verified edits,
and checks the CLI, notebook and any previously running service before recording the new checkpoint.
It leaves a stopped service stopped.
A new commit cannot change the target in flight.
A changed notebook invalidates a manual approval.
Automatic mode can review a fresh copy once, then defers if the notebook keeps changing.

## First upgrade

Sky reviews an existing notebook before recording its first checkpoint.
An empty notebook already at the current build needs no model call.

If your checkout predates the `upgrade` commands, take an independent backup and save the output of
`git rev-parse HEAD` **before** updating Git.
Stop active work and unload a running managed service with `sky services sky-service --unload`.
From a clean `main` checkout, review the incoming changes and fast-forward to a verified build containing the updater.
Use the [pinned Bun version](INSTALL.md#1-install-bun) and run these commands from the checkout root.

```bash
(cd src && bun install --frozen-lockfile)
bun install --frozen-lockfile
sky cli:commands --rebuild
sky upgrade:plan --from <previous-full-sha>
```

Review and approve the resulting plan as above before resuming work.
If you unloaded the service, run `sky services sky-service --load` after verification.
The prior SHA must be an ancestor of the installed build.
It supplies earlier source evidence and cannot override a verified checkpoint.
Rollback covers changes made by the updater, so retain your backup for that first manual fast-forward.

## When Sky waits

- Use a clean, full checkout on `main` with `origin` pointing to `skywrite/sky` on GitHub.
  Preserve local work and reconcile unpublished commits yourself.
  A cached comparison in About Sky is informational.
  Switching requires a passing gate job from the latest GitHub Actions `tests.yml` push run on `main` for the exact
  target SHA.
  Automatic updates on headless installations in autonomous mode use `autonomous-ready`, which covers checks, CLI
  shards, web tests, protected browser tests and both security scans.
  Personal installations, non-headless autonomous installations and all manual upgrades require `personal-ready`, which
  adds the web browser matrix and VS Code extension tests.
  A cancelled run, failed or skipped gate, missing gate job or API error leaves the installed build in place and reports
  the gate, commit and run link.
- Use the [pinned Bun version](INSTALL.md#1-install-bun) with noninteractive Git access.
  Bun changes and local configuration changes need separate attention.
  Stop a service started outside `bin/sky-service` before switching.
- Allow space for dependencies and recovery files. Migrations also need space for a notebook copy.
  The checkout and Sky's private state must share a volume, as must notebook files being migrated.
  Keep the checkout, notebook and state in separate directories.
  Symlinks and special files in visible notebook paths need review.
- A phone can be offline through several updates.
  The browser stages a complete app and switches after the last old page closes.
  Queued changes stay on the phone until confirmed or explicitly resolved.
  A phone without background sync sends when Sky opens and reconnects.

## Status and recovery

About Sky shows recent results and any decision that needs attention.
For a blocked plan, **Review plan** shows the proposed changes, their scope and the number of affected files.
Use `sky upgrade:plan --id <id>` on the host to inspect the full file list before approving it.
Agents can use `--json` with the check, plan, execution, settings, status, history and rollback commands.

```bash
sky upgrade:status
sky upgrade:history
sky upgrade:rollback
```

Rollback previews conflicts first.
To restore the prior build, dependencies, affected files and checkpoint together, use
`sky upgrade:rollback --execute`.
Unrelated edits stay in place.
If a migrated file has since changed, preserve that work before resolving the conflict.
After rollback, Sky skips that target until a newer build arrives or you approve it manually.

Sky keeps plans and snapshots under `~/.sky/upgrades/`, outside the notebook and checkout.
Protect that directory like the notebook itself.
Keep an independent backup as well.

If the updater stops during a switch, an independent recovery process checks the journal and files on disk.
If it cannot safely finish, writes stay paused.
Use `sky upgrade:status` to locate the recovery program and `sky upgrade:rollback --execute` to retry.
If the CLI cannot load, run `bun --no-env-file ~/.sky/upgrades/<checkout-id>/recover.mjs` for the directory containing
`maintenance.json`.
Preserve the recovery directory and any conflicting files until the installation has been verified.

## Refreshing CI timing baselines

The `cli` (4 shards) and `web-browser` (8 shards) matrices in `.github/workflows/tests.yml` balance test files using
committed timing baselines under `.github/test-timings/`.
Each shard uploads its measured timings as a workflow artifact.
After a green run, download those artifacts and merge each suite from `src/` when shard balance drifts.

```bash
bun run test/mergeTimings.ts --suite cli --expected-shards 4 \
  --out ../.github/test-timings/cli.json /path/to/downloaded-artifacts
bun run test/mergeTimings.ts --suite web-browser --expected-shards 8 \
  --out ../.github/test-timings/web-browser.json /path/to/downloaded-artifacts
```

The script picks the latest attempt for each shard, rejects overlaps or empty shard outputs and writes sorted JSON.

See the [updater design](../src/lib/upgrade/docs/README.md) for the safety checks and interruption boundaries.

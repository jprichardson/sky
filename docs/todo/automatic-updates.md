---
created: 2026-12-13
updated: 2026-12-13
---

# Automatic updates and notebook migrations

## The problem

Today Sky runs from a [Git checkout](../INSTALL.md).
About Sky compares it with `origin/main`, and the [upgrade guide](../upgrade.md) uses Git history to find changes
that might affect an existing notebook.
Someone downloading Sky should be able to install and update it without Git, Bun, developer tools or a coding agent.

Installing a build and successfully migrating a notebook are separate events.
Suppose the app reached build B but the notebook's migration from A failed.
When C arrives, Sky must review A through C or it could silently skip a change.

## Keep two commit IDs

| Field | Owner | What it records |
| --- | --- | --- |
| `buildHead` | Application build | Full source commit SHA embedded at build time. |
| `lastMigratedHead` | Each notebook | Last build verified against this notebook, even if it needed no changes. |

Keep the notebook's record outside the replaceable application.
A new, empty notebook can start at the current build.
For an existing notebook with no record, inspect its contents before establishing a baseline.

## Publish the evidence with the release

Ship one signed download per platform with the app, Bun runtime, dependencies and web assets.
Evaluate `bun build --compile` against Sky's dynamic command discovery and separate worker processes.
The package can include native helpers alongside the executable and install Chromium on demand for browser tasks.
About Sky can read the embedded commit and build date and check published releases.
Developer checkouts can keep using Git.

For each release, have CI publish the previous and target SHAs, intervening commit messages, source changes and an
AI assessment of potential notebook migrations.
Keep the source for both versions available so Sky can compare the old and new readers and writers.
When someone skips releases, follow the chain from their notebook's checkpoint and review the net change.
The assessment helps direct the review.
Review the source changes even when the assessment flags nothing.

The [GitHub comparison API](https://docs.github.com/en/rest/commits/commits#compare-two-commits) can supply public
history without a local checkout, but it lists at most 300 changed files even with pagination.
Generate complete changes from Git in CI so a large upgrade cannot silently lose part of its history.

## Apply only what this notebook needs

1. Stage the signed update separately.
   Sky's migration agent compares the changes with the actual notebook.
2. Rehearse on a copy.
   Check that the new build reads the expected records, preserves links and leaves unrelated content untouched.
   Surface conflicts or possible data loss for a decision.
3. Wait for active work to finish.
   A personal Mac can use idle time after the notebook day rolls over.
   A headless Linux installation can update between assignments.
4. Pause writers, recheck the originals and take a recovery snapshot.
   Apply authorized changes and switch builds.
5. Verify the running service and the live notebook before advancing `lastMigratedHead`.
   Keep a record of changes so an interrupted update can resume or restore the previous app and notebook together.

If the history is incomplete, the agent is unavailable or verification fails, retain the last verified checkpoint.
This is proposed work.
The current upgrade guide still requires explicit approval before writing to a notebook.

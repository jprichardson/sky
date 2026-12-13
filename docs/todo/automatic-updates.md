---
created: 2026-12-13
updated: 2026-12-13
---

# Automatic updates and notebook migrations

The Git-based updater is implemented for personal and headless installations.
See the [seven parts of an update](../../src/lib/upgrade/docs/README.md#seven-parts-of-an-update)
and the [upgrade guide](../upgrade.md) for operation and recovery.
The remaining work here covers distribution to people without a Git checkout.

## Future work on distribution without Git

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

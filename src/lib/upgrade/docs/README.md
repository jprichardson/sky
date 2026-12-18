---
created: 2026-12-13
updated: 2026-12-18
---

# Git updates and notebook verification

Sky treats the machine's Git checkout and the notebook as separate pieces of state.
The [upgrade guide](../../../../docs/upgrade.md) covers permissions, commands, adoption and recovery.
A headless Linux installation and a personal Mac use the same engine.
There is no dependency on the VM manager.

## Seven parts of an update

| Stage | Responsibility |
| --- | --- |
| Discovery | `git.ts` and `discovery.ts` resolve the installed and target commits and load the notebook checkpoint. |
| Migration review | `review.ts` examines the history and endpoint source using the configured reasoning model. |
| Rehearsal | `plan.ts`, `transform.ts` and `build.ts` reproduce a saved plan on a private copy and verify the candidate. |
| Recovery | `snapshot.ts`, `switch.ts` and `transaction.ts` preserve the prior state and reconcile interrupted operations. |
| Client compatibility | `clientProbe.ts` builds the web client and checks [offline compatibility](../../../web/docs/README.md#opening-without-the-mac). |
| Execution | `engine.ts` coordinates authorization, CI, rehearsal, draining, publication and verification. |
| Scheduling | `launch.ts` and `schedule.ts` launch independent attempts within the configured installation's policy. |

## The two starting points

`buildHead` is the actual Git HEAD.
`lastMigratedHead` is the last commit whose readers were verified against this notebook.
With automatic migrations off the scheduler passes only a pinned Git range to the installer.
The CLI and offline client checks still run, but the updater skips the model, notebook copy, scans and transformations.
The recovery snapshot records a null notebook fingerprint and neither installation nor rollback writes a checkpoint.
A reviewed plan with zero edits still has a fingerprint and advances the checkpoint.
Pending work is scoped to the selected mode so a cached review cannot block an app-only upgrade.

When code reached B but the last notebook verification was A, enabling migrations reviews A through the latest target,
even if the app is already at that target.
The live switch and any rollback still start from B.
A manually supplied first-install `--from` can add older source evidence without pretending that it passed verification.

About Sky and the updater share the Git comparison.
Only a successful fetch and complete ancestry can pin a plan.
GitHub Actions must have a latest main push run of `tests.yml` for that exact SHA where the selected gate job completed
with `success`.
Automatic updates on headless installations in autonomous mode select `autonomous-ready`; personal installations,
non-headless hosts, and all manual upgrades (including applying a cached plan) require `personal-ready`.
Cancelled runs never authorize installation, pending or not-yet-materialized gate jobs defer quietly, and failed,
missing, or ambiguous gates or API errors leave Sky in place with the gate name, commit, and run link.
Conditional `ETag` responses cached under `ci-cache/` and optional `GITHUB_TOKEN`/`GH_TOKEN` keep polling within GitHub
API limits.
A push during a review is work for a later check.
A changed checkout, notebook checkpoint, policy or file fingerprint invalidates the applicable authorization.

## What a model can do

The model reads commit messages and a net diff and requests committed readers and writers.
Large diffs keep file boundaries where possible and identify the source of each continuation.
When full readers span several requests, their changed lines accompany the final assessment if they fit.
Preliminary findings can mistake internal fields or changes to future writes for changes to existing files.

Only identifiers from the inspected production code qualify for aggregate counts in the notebook.
Including the vocabulary of the entire diff would let names in test fixtures or documentation trigger counts.
The planner only looks up paths present in the pinned trees.
It sends neither notebook bodies nor a directory listing.
There are no model tools for shell access or writing files.
Incomplete results and unresolved decisions stop execution.
A matching edit at a storage call site can also flag a missed folder, YAML field or heading rename.

The model can propose a bounded set of structural operations.
`transform.ts` resolves moves and references against the original paths.
It rejects collisions, traversal, ambiguous rules, unsupported fields and lossy decoding.
The reviewed plan hashes the input and output inventories, each edit, the Git range and the assessment.
The approval ID is a digest of the whole plan.
CLI approval applies only to that ID, and an automatic retry must recheck the policy before publishing.

The isolated worktree installs both frozen lockfiles with a separate home and data directory.
The notebook inventory excludes the top-level [agent directories](../../../../docs/nbfs.md#agent-directories).
Each agent has its own build and checkpoint, so a parent migration cannot target an agent path.
The verification processes get the notebook layout, time zone and headless setting in a minimal configuration.
Sky omits the owner's credentials, dotenv files and custom command directories from that environment.
These processes run trusted CI-approved code as the local user.
Filesystem staging protects against accidental changes and does not sandbox arbitrary malicious programs.
The original and candidate readers compare record counts, indexing, parser problems and resolved relationships.
Each build checks its registered collections because the generic Markdown viewer can still open a misplaced file.
The web check verifies a complete bundle and support for the previous API and saved operation versions.
It submits synthetic offline writes to a separate test day and retries them against a fresh handler to verify receipts.
Unchanged files must keep their hashes.

## Coordination and recovery

State resides in `~/.sky/upgrades/<checkout-hash>/`.
A per-checkout lock coordinates switches and recovery.
The notebook path selects a subdirectory for the policy, plans, checkpoint, results and snapshots.
These machine-local files contain sensitive paths and recovery data.
They must stay outside the notebook and replaceable checkout.

`gate.ts` serializes admission with the creation of `maintenance.json`.
CLI commands and detached workers register before running.
The service refuses new requests during a switch and waits for [active work](../../../service/docs/README.md#restarts-wait-for-idle).
A supervised service exits with code 3 so its launcher can start a fresh process when permitted.
A previously stopped service stays stopped.

The recovery snapshot contains verified before and after copies, prior revisions and dependency directory identities.
A write-ahead journal names the operation being attempted.
A notebook file moves intact into the recovery directory before its replacement is published exclusively.
An absent destination is only an interrupted operation if the held original proves ownership.
Local edits, a mismatched Git tree or replaced dependencies require manual resolution.
The Git tree and branch ref can switch separately, so recovery compares each against both authorized states.

Before publishing, Sky bundles a recovery program outside the checkout and starts a separate watcher.
After a reboot the launcher can run the same program before importing application dependencies.
Recovery must be able to take its locks even when `config.jsonc` is invalid.
Resolve machine-local paths from the OS home and defer loading notebook settings and CI credentials until needed.
A service under test binds with requests still paused and reports its actual SHA.
Sky rechecks the checkout, branch and prior checkpoint after startup before advancing the checkpoint.
Recovery rolls back an incomplete transaction or reopens the gate for an already committed one.
An explicit rollback protects unrelated edits and suppresses automatic reinstallation of the same target.

## Scheduling

The service and standalone watcher claim a shared minute or eligible night before contacting Git.
The personal clock requires a reliable system idle reading, a prior started notebook day and no recent reported input.
Phone activity comes from trusted input events.
Polling, tab focus and background sync do not count.
The scheduler monitors eligibility throughout preparation and checks it again inside the write pause.

Autonomous discovery uses `ls-remote` once a minute.
A cached target can wait for CI or a safe point between assignments.
Temporary failures back off without delaying discovery of a different SHA.
The scheduler retries one stale review against the same commit.
Status, recent results and dismissible notices are local, so checking progress never triggers a fetch.

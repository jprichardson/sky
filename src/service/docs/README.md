---
created: 2026-09-05
updated: 2026-12-15
---

# The service process

On macOS, launchd runs `bin/sky-service`. It takes the lock, finds Bun, and
starts `commands/all/service/start.ts` in a loop. The service exits with
code 3 when it wants to start again, and the loop starts it; any other exit
ends the loop and launchd's KeepAlive starts the launcher over. Each start
gets its own pair of logs under `/tmp/sky-service/`.

On [Linux](../../../docs/INSTALL.md#headless-linux), systemd supervises the launcher per user and captures its output.
The launcher handles exit code 3 itself so a code refresh leaves running workers alone.
It can also run in the foreground without systemd.
Linux notebook watchers poll metadata because recursive Bun file watches can miss changes under load.

During a [Git upgrade](../../lib/upgrade/docs/README.md), the launcher also waits for a verified checkout.
Only a service that was running before the switch needs to confirm its new startup before writes resume.

## Restarts wait for idle

The service watches its own source (`reload.ts`) — everything under `src`
that the server imports or starts with: `.ts`, `.tsx`, `.json`,
`.graphql`, `.env`. Not the page's sources under `web/client`,
which are built on request; not tests, docs, or fixtures. A change marks a
restart pending only when the file's bytes differ from the hash the process
took of them at start, or the file appeared or went away. An event that
leaves the bytes alone — Tresorit stamping its file IDs, a `chmod`, a
`touch` — does nothing
([2026-10-18](2026-10-18-restarts-need-new-bytes.md)). The process leaves
only once nothing is held, after a
short grace so a response in flight lands — however long that takes, with
a line in the log every half hour while it waits. The twelve-hour refresh
and a descriptor table past 4,096 ask for a restart the same way, and so
does the person, from the shell, which is the one way to cut a wait short.

What holds the process (`activity.ts`): boot itself, a chat turn, a chat
being filed, an import running, a heartbeat tick with its follow checks,
an Outbox check starting its worker, a [Most Important creation flow](../../lib/mostImportant/docs/README.md), and a voice conversation for two minutes past
its last request. A hold is taken where the work starts and released where it
ends; its label can follow the current step without releasing the hold.
The heartbeat names its Slack, email, Beeper, and automation checks as it moves
through them. A timed hold covers work the service only hears from in bursts.

The log (`/tmp/sky/logs/service.<date>.jsonl`) carries `reload-pending`
when a change lands, `reload-deferred` with what it waits on,
`reload-waiting` every half hour it goes on waiting, and `reload` as it
leaves.

`GET /service/status` gives the shell `pending`, `holding` and any `update`, `slack` or `beeper` notices.
The shell shows "Restart pending" under the brand, what the restart is waiting for and a "Restart now" action.
`POST /service/restart` leaves now.
The Beeper notice is described in `lib/beeper/docs/README.md`.

## Health checks

Use `GET /health` for monitoring or `HEAD /health` for the HTTP status alone.
The `success` envelope on `/service/status` means the sidebar loaded, even when it reports a failure.
Both routes read local state without contacting providers, checking for updates or delaying a restart.

| HTTP | JSON `status` | Meaning |
| --- | --- | --- |
| 200 | `healthy` | No known issues. A pending restart is informational. |
| 503 | `degraded` | Sky is serving requests but an update failed or was blocked, a sync has a warning, or a status read failed. |
| 503 | `unavailable` | Sky has paused requests for an upgrade. Retry after the interval in `Retry-After`. |

Each degraded response lists `issues` with a `component`, a `message` and a settings `href`.
Update failures include the phase and timestamp in epoch milliseconds, plus the target commit and CI gate when known.
Dismissing the sidebar notice or starting another check leaves the failure in effect until Sky reports a successful
check, update or restore.
While Sky is serving requests, `restart` is either `null` or the pending restart's `since`, `reasons` and `holding` list.

## Work that survives restarts

Scheduled automation passes run in a detached process through
`lib/automations/process.ts`. The heartbeat starts or finds the notebook's
existing worker, then releases its hold. A later tick reads the persisted
pass result; after a restart it finds the same worker. The worker owns the
due checks, commands and final ledger save, so a server restart cannot lose
the schedule stamp and replay a finished pass. Commands remain sequential,
and this worker waits for them to finish without the in-process scheduler's
abandonment timeout. A worker that exits unexpectedly reports failure;
liveness alone does not diagnose a hung command.

Manual stamped runs and the scheduled pass merge their new ledger entries
under a process lock. An older pass finishing later cannot erase another
charter's history or move a newer run's schedule backward.

The process lifecycle and reconnection contract live in
[background jobs](../../lib/jobs/docs/README.md). Chat turns and imports
still use service activity holds.

[Chat recovery](../handler/chat/docs/2026-09-10-chat-recovery-blocked-server.md)
parses saved state in bounded workers so one file cannot block HTTP startup.

Manual [Outbox checks](../../lib/outbox/docs/2026-09-08-checks-survive-restarts.md)
also run in a detached worker, with a short activity hold protecting the HTTP
startup request until that worker is registered.

## Notebook changes in open pages

The notebook watcher publishes through `NotebookChanges` only after updating the service's stores.
It includes empty files and deletions, coalescing paths with a 150 ms trailing debounce and a one-second maximum wait.
The `/notebook/changes` WebSocket shares the existing upgrade handler's local-request check.
It sends notebook-relative paths and affected dates; shared sources and oversized batches invalidate all days.
Saved chats count as shared because a transcript in one day's folder can contain activity on other days.

Each browser tab shares one connection across components and navigation.
Registration precedes the ready message, which asks the client to read again, including after reconnects.
Notifications are invalidations, not a durable event log; tab activation also revalidates to cover suspended browsers.
The day client coalesces requests, runs one read at a time, and retains one trailing read for changes during a request.

The day page and shell share one saved snapshot in `web/client/day/dayState.ts`; drafts remain in their editing controls.
Every day response, including mutation replies, carries a service instance and sequence allocated **before** reading.
That ordering prevents a slow old read or save response from replacing a newer snapshot.
A service restart changes the instance, so the old process's replies cannot overtake the new one.
Background failures retain the last view and retry; reconnect and activation bypass retry backoff.

## Document text for models comes from the service

The service is the only process that opens a notebook file to feed a model.
`POST /context/document` takes `{ requests: [{ path, offset?, length?, find? }] }`
and answers each request with a page of the document's text: HTML comments
removed (a saved chat's `<!-- CONTEXT-LOG -->` block is more than nine tenths
of the file), at most 24k characters, with `totalChars`, `nextOffset` and a
`version` digest of the whole text. Offsets are positions in that text, so a
page's `nextOffset` means the same characters on the next request while the
version holds. A `find` request opens the page shortly before the first
case-insensitive hit at or after the offset, or reports `found: false`. A path
outside the notebook or a missing file fails only its own request.

Clients page through `#shared/models/AI/DocumentPages/client.ts` and never
read the file themselves; when the service is unreachable the pages are
errors, not a disk read. Two readers with their own rules is how the research
agent came to feed raw chat logs to its model
([2026-10-06](2026-10-06-research-read-raw-chat-logs.md)). The research
agent's three tools are the first clients; the chat's own query-result path
still parses files locally and strips the same comments, and moves next.

## Notes

- [2026-10-21 — a cancelled import kept its hold](../handler/import/docs/2026-10-21-a-cancelled-run-kept-its-hold.md)
- [2026-10-18 — restarts need new bytes](2026-10-18-restarts-need-new-bytes.md)
- [2026-09-05 — reloads wait for idle](2026-09-05-reloads-wait-for-idle.md)

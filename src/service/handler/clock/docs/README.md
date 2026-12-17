---
created: 2026-08-30
updated: 2026-12-17
---

# Clock — notebook time against the world's

Design notes for `src/service/handler/clock/` and the page it serves,
`web/client/clock/clock.tsx`.

## What is built

**Schedule Meeting** opens the [scheduling page](../../meetings/docs/README.md) at `/schedule`.
The clock converter and scheduling use separate inputs and service routes.

In a personal notebook the clock sits below the Sky wordmark.
In [agent mode](../../../../lib/agents/docs/README.md#agent-mode) it sits beside Today and in the phone's More menu.
An orange system time appears when the notebook and system clocks diverge.
When they agree but the browser is in a different local time, agent mode shows **Your time** for comparison.
Clicking it opens `/clock`: an input on top, the pinned Notebook and UTC
clocks under it, then a list of common regions.

In [headless mode](../../day/docs/README.md#reviewing-a-previous-day), `calendarDay` in the snapshot tells the client
to advance the date at midnight in the service's timezone, including between refreshes.
Both notebook and system readings use the configured timezone when one is set.

- `mod.ts` — the wire types and routes. `GET /clock/_api/now` is one
  snapshot of both clocks; `POST /clock/_api/convert` relays a raw line
  to `util:tz:convert` and answers with its three rows (local, target,
  UTC).
- `createClockHost.ts` — production wiring: a fresh server
  `CommandContext` per request, so notebook now is read the way every
  command reads it, and a conversion is an in-process command run, model
  call included.
- `web/client/clock/clock.tsx` — the page and the ambient sidebar clock.
  The client ticks per minute from the snapshot (the notebook day plus
  its zone are enough to reproduce extended hours) and refetches on
  focus and every few minutes, so a `day:start` elsewhere shows up soon
  after.

## The rules it lives by

- Notebook time is shown as written. `32:07` the morning after an
  unstarted day is a real time, filed under the day it belongs to; the
  calendar reading is the annotation, never the other way around.
- One input, two jobs: plain text filters the region list; a 500ms
  pause (or Enter) sends the raw line to `util:tz:convert` when the
  line reads like a question or names an unlisted place. The model
  does the reading — the client parses nothing — and the answer lands
  as rows in the same table, dimmed while a newer ask is in flight.
- The second clock appears only on divergence, and the cause is spelled
  out (day not started; machine moved, day still in the old zone).
- The region list is a fixed set in the client for now. Deriving rows
  from people, meetings, or travel was mocked and parked; see the
  session's design artifacts before growing this.
- A requested place and its IANA timezone are separate data. The converter
  keeps `targetName` in its command result and JSON output; the clock host
  carries it as `target.place`, beside `target.timezone`. The page uses the
  place for the answer label and the full IANA ID in its own column, between
  Place and Day. Answer, pinned, and common region rows share these columns;
  every row includes its timezone, including UTC. A timezone never supplies
  an inferred city label. Client
  and route share the wire types, and normalization preserves the place.
  Narrow screens scroll the table horizontally, keeping all six columns
  available and leaving the input at the screen's width.

## Notes

- [2026-09-06 — The clock keeps the requested place](2026-09-06-the-clock-keeps-the-requested-place.md).

## Verified

2026-09-06: clock route and conversion tests, the timezone arithmetic tests,
`bun run dev:check`, and a headless browser with synthetic conversions on
desktop and narrow layouts. Two places sharing a zone retain their names;
both a supplied time and a current-time query display the requested place.
The IANA column aligns across all rows and remains available on narrow screens.

2026-08-30: route tests (`clockRoute_test.ts`), `bun run dev:check`,
plus a live run — `/clock/_api/now` against the running service, one
real `convert` round trip, and the page in a headless browser.

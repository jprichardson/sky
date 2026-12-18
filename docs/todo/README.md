---
created: 2026-09-06
updated: 2026-12-18
---

# Open work

One file per item: what is wrong or missing, the shape of the fix, and what it trades.
Written when the item is named, not when it is built.
When an item ships, its file goes, and the subsystem's own docs carry the story from there.

- [Updating Sky without Git](automatic-updates.md) — distribute signed builds with enough source history to review
  migrations for a notebook that skipped releases.
- [Roles and agents](roles-and-agents.md) — isolated SmolVM agents, host model sharing, shared collections, and direct
  Chat/Work assignments are built; standing initiative, external Slack/email intake, scheduled browser/research tools,
  delegated external coordination, cross-project prioritization, and role learning remain before the unattended
  press-release trial.
- [The client build's retry leaves with Bun's resolver fix](bundle-retry-leaves-with-bun-fix.md) — `src/web/bundle.ts`
  retries once when a build fails only on unresolved files, around a `bun test` bug (oven-sh/bun#22941); on Bun 1.4.4
  (macOS), removing the retry passed 41/41 scan-mode runs with 0 failures, so it is ready to remove once confirmed on
  Linux CI.
- [Chat context improvements](chat-context-improvements.md) — better retrieval decisions, clearer activity, and smaller
  context where useful.
- [Machine-bound commands move to sky-extras](commands-to-sky-extras.md) — `util:desktop:rename` and its kin leave the
  public CLI for a repo of optional commands that does not exist yet.
- [The browser owns the chat turn](browser-owned-turn.md) — the web chat's model call moves out of the service process,
  the way voice's WebRTC audio session already runs.
- [The turn in a worker process](turn-in-a-worker.md) — the other way to make a reply outlive a service restart, keeping
  the current shape.
- [A waiting import survives a restart](import-survives-a-restart.md) — an import stopped to ask the person is re-asked
  after a restart, not failed.
- [Voice tool calls wait through a restart](voice-tools-retry.md) — gentle reloads already hold active voice calls, but
  surviving a forced restart or crash under GPT-Live requires re-acquiring the chat lease, reattaching the server
  `SidebandWS`, and tolerating restart gaps on `/tools`, `/continue`, `/keepalive`, and `/turn`.

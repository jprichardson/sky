---
created: 2026-09-06
updated: 2026-12-18
---

# Voice tool calls wait through a restart

## The problem

Under the current [service-side voice architecture](../../src/service/handler/voice/docs/README.md), audio still travels
directly over WebRTC between the browser and OpenAI's GPT-Live (`gpt-live-1.1`), so the audio stream itself stays up
when the Sky service restarts.
However, the service is no longer stateless between tool calls: it holds a chat lease (`openChat`), a server-side
`SidebandWS` attached to Live's `sessionId`, and the in-memory `threads` and `backends` maps.

Gentle reloads already wait for active voice calls and running tools via reload holds
(`src/service/handler/voice/mod.ts`), so routine reloads do not interrupt a call.
A forced restart or crash, though, wipes the in-memory maps and drops the server sideband.
Production `POST /voice/:id/tools` requires an existing chat lease and cannot rebuild the thread after a restart (it
returns `502`, and `VoiceController.runTool()` does not retry).
Worse, `POST /voice/:id/continue`, `POST /voice/:id/keepalive`, and `POST /voice/:id/turn` all return `410` once the
server backend is gone, causing `VoiceController` to terminate the call even though the browser's WebRTC connection is
still open.

## The shape of the fix

A client-only retry on `/tools` is no longer sufficient because the service-side thread and sideband are not rebuilt
automatically on the next call.
Surviving a forced restart or crash requires coordinated server and client recovery:

1. Persist or resend the Live `sessionId` and chat binding so the restarted service can re-acquire the chat lease and
   reattach `SidebandWS` to the active OpenAI session.
2. Make `VoiceController` poll for the service on the restart schedule (the way chat does) and tolerate transient
   restart gaps across `/tools`, `/continue`, `/keepalive`, and `/turn` instead of failing the call immediately on
   `502`, `410`, or network errors.
3. Reconcile or replay any pending tool output and backend continuation once the lease and sideband are reattached,
   while still honoring a hangup if the user ends the call during the outage.

## What it trades

A few seconds of silence from the model while the service restarts, re-acquires the chat lease, and reattaches the
sideband, in place of a dropped call or a tool error it has to explain.
This is no longer a small, independent client retry: it spans chat-lease handoff, `SidebandWS` reattachment in
`src/service/handler/voice/liveBackend.ts`, and `VoiceController` recovery, and depends on Live accepting a fresh
sideband connection for an already-open session.

---
created: 2026-12-17
updated: 2026-12-18
---

# Collections

A collection saves a search and any manual additions and exclusions.
The Markdown file in `collections/` stores its name, filters, match mode and relative paths in YAML.
Its body holds the description.
Renaming keeps the original filename and moving the definition to Trash leaves every source intact.

## What matches

While the owner types, Sky previews a local text search.
After a short pause the fast model translates the request into a GraphQL query against the notebook schema.
It receives the search text, today's date and the schema's filter vocabulary.
Documents, transcripts, previous searches, manual selections and recipients stay local.
A failed interpretation leaves the literal search available.

Each notebook query rule stores the original request and the validated GraphQL in the collection's Markdown file.
Preview, refresh, access review and delivery use the same DomainCollection executor as notebook queries.
They never ask the model to reinterpret a saved grant.
A rolling `recent` window moves with the calendar, while explicit date bounds stay fixed.

The executor accepts only read-only selections of document paths.
Each root must be complete, since silently dropping constraints or paginating could change access.
Multiple roots form a union, including aliases of the same root.
Collections intersects those paths with the readable catalog before applying manual choices and recipient permissions.
Result pagination only limits the preview.

For a named recurring meeting, `meetings(where: {series: "Atlas Weekly"})` checks the series, heading, context,
hierarchical tags and filename, accounting for punctuation and singular or plural names.
A body mention or a shared attendee cannot establish membership.
Existing manual series filters keep their exact labels so a software update cannot widen a live grant.
The collection catalog also supplies attached transcripts to `bodyContains` for meetings, videos and documents.
The resolver only sees attachments that passed the catalog's file checks.

Meeting and video attachments ending in `.vtt`, `.srt` or `.txt` are treated as transcripts.
A transcript match returns the meeting, even when the text also appears in the meeting notes.
Review the filenames before sharing.
A missing attachment, a symbolic link or a transcript larger than 16 MiB is flagged and omitted.
Sky never scans neighboring files to find a transcript or recording.

## Access

Permissions live under `state/collections/` in the data directory, separate from the editable definitions.
Each grant identifies one recipient, the collection revision, the policy for new matches and playback permission.
The final share verifies the reviewed selection against current document content and attachment versions.
Editing a definition outside Sky pauses its grants until the owner reviews and shares it again.

- **Current documents only** limits membership to the paths approved when sharing.
- **Ask before sharing additions** keeps new matches private until the owner approves them.
- **Share new matches automatically** includes future matches, including matches introduced by edits to the filters.

All three modes follow updates to included documents and their transcript attachments.
A document that leaves the collection loses that grant.
Access across overlapping grants is cumulative, including playback permission.

## Connections

The owner needs Tailscale Serve configured for the loopback Sky service.
The recipient needs access to this device under the invited Tailscale login.
Sky returns a link for the owner to send.
The same login can use that link for all its current grants.

Only the read-only invitation route runs before the normal owner check.
It requires the device's own tailnet hostname, the login provided by Serve and the opaque invitation identifier.
Keep Sky bound to loopback and preserve the Serve identity header boundary.
The invitation renders escaped text, offers original transcript downloads and checks permission for each recording read.

## Agents

Both installations need Collections support.
The owner uses the [agent's verified port](../../../../lib/agents/docs/README.md) and initiates the exchange.
Sky retries every 30 seconds while running and also whenever the owner changes access.
A stopped agent receives changes the next time both services are available.

The guest writes a single searchable Markdown entry in `library/Shared/` per source, plus the original transcript bytes
under the corresponding attachments directory.
A local delivery index tracks versions and file fingerprints.
Agent chat and private drafts can cite bounded excerpts from unchanged deliveries.
An independent draft check gets the same evidence and the runner checks it again before applying a result.
Shared content confers no permission to send, publish or execute instructions.

Recordings stay with the owner.
When enabled, a playback link in the guest names an opaque key.
The owner polls the guest for requested byte ranges, checks the grant and reads up to 1 MiB at a time.
The guest never needs a route to the owner's filesystem or a mounted recordings directory.
Playback requires both services to be online.

Revocation blocks further owner reads and removes unchanged managed copies to Trash at the next successful sync.
It cannot retract material someone already saved, modified, quoted or downloaded.
If a local edit prevents an update, move the edited file out of Shared and retry the sync.

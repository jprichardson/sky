---
created: 2026-09-22
updated: 2026-12-18
---

# Reading web pages

Chat's `web_fetch` (which browser voice also leases through `ChatSession.conversationTools`) uses this module for HTML
extraction, section selection, snapshot caching, and UTF-8 excerpt boundaries.
Callers retain their own evidence and call budgets.
Page downloads have no byte ceiling; limits apply to excerpts returned to the model.
`next` continues retained text.

Keep a reader for the whole chat session or research run. Recreating it with
each turn's tools loses the page behind earlier continuation positions. The
cache holds at most eight downloaded pages and deduplicates concurrent requests
for one URL, excluding its fragment. It is memory-only; after eviction or a
service restart, a continuation must explicitly restart instead of silently
fetching a changed page and applying an old offset. Snapshot digests check
identity; they are not user-content record IDs.

Offsets and byte counts address extracted Markdown, not the response HTML.
For a fragment URL they address that section's Markdown. `totalBytes` describes
that scope; `pageTotalBytes` describes the whole extracted page. A heading
section includes its descendants up to the next heading of equal or higher
rank. A container anchor selects that element. Missing anchors are explicit
failures with available sections, never a fallback to the page's beginning.

The reader retains the complete response; neither a per-page nor a shared
download-byte budget may discard source text.
Chat returns 20 KB excerpts.
Network failures and cancellation
fail the read rather than cache a partial response. HTML is converted deterministically to Markdown with headings,
paragraphs, lists, tables, code, and absolute links; no model summarizes away
source material during extraction. JavaScript is not executed.

`pageColors.ts` supplies chat's `web_colors` for website references in image
requests. Markdown omits styles, so this reader retains exact declarations from
inline styles and linked CSS instead. Selectors matching static HTML take
priority over unused shared styles; this is source evidence, not a computed
browser palette or an assertion of official brand colors. Failed stylesheet
reads, uninspected imports and source limits are explicit. Reads use the same
public URL, redirect, cancellation and socket checks; no browser or search key
is required.

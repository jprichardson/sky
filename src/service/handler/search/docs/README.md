---
created: 2026-09-08
updated: 2026-12-18
---

# Notebook search

`GET /search/_api` searches the loaded markdown stores. It does not walk the
notebook or create records. Names and aliases lead, followed by titles,
metadata, and body text. Type filters and sorting apply before pagination;
the total describes the filtered result set. Every result is restricted to
the notebook root and the configured readable directories.

The derived text cache follows `MarkdownStore.version`, so edits and deletions
invalidate it. A rebuild reuses each document's entry by object identity: the
store parses a new `Document` only for a file that changed, so the first search
after one edit rebuilds that entry alone (milliseconds, not the second-plus a
full rebuild takes, which a voice call paid on every turn it saved). This relies
on the store replacing a document when its file changes, never editing one in
place. The query has no per-type candidate cap: stopping early can
hide an exact match or make a type filter incorrectly appear empty.

A file in a day's `journal/` folder is a journal; older notebooks name entries
`journal_<part>.md`.

Date queries resolve on the server using notebook time. A time document's
partition date takes precedence over its last edit date. Day results open
`/<YYYY-MM-DD>`. A recognized day can be opened even without a day file, but
that navigation shortcut does not count as an existing document.

People, organizations, places, meetings (`meetingHref`), and messages or conversations (`messageHref`) open on their
dedicated pages; other records open in Explorer.
A profile's address is the slug People & Orgs reserves for it, so the route asks that store; when it cannot answer,
profiles open as files and search still works.
A place opens at its ref, unless another record claims the same ref: the page cannot tell them apart, so both open in
Explorer.

`web/client/search/search.tsx` owns the persistent header and `/search` page.
Below the 900px narrow layout the header stays hidden until the phone bar's search button calls `openSearch()`.
Quick search then opens full screen. The header is shown before the field takes focus, inside the same tap,
which is what lets a phone raise its keyboard.
The query, filter, ordering, and page offset live in the URL so Back and
reload restore the search. Requests cancel on query changes; results for
an old query never remain selectable while a new one loads.

Quick search leaves the page and its existing rail mounted. Its Escape
handler runs before the rail's, so dismissing search does not also close
the rail. The full results page replaces that surface with a results list
and one preview column; phones show that preview as a separate step.
Previews use the existing Explorer and backlink APIs and the shared
`RenderedHtml` component so unrelated renders preserve text selection.

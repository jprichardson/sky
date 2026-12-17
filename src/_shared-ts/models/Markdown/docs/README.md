---
created: 2026-08-29
updated: 2026-12-17
---

# Markdown models

Design notes for `src/_shared-ts/models/Markdown/`.

The frontmatter splitter's whitespace performance constraint is explained in
[chat recovery](../../../../service/handler/chat/docs/2026-09-10-chat-recovery-blocked-server.md).

## Notebook relationships

`rel` accepts plain references and objects with a `ref` and an optional `reason` in the same list.
Older semicolon-separated strings still work.

```yaml
rel:
  - Jane Doe
  - ref: projects/Atlas
    reason: The team approved the launch budget.
```

Only the reference identifies the target.
`Document.rel` supplies strings to resolution, backlinks and existing callers.
`Document.relationships` keeps the first position and first nonblank explanation for each exact reference.
When editing links, preserve reasons on retained references with `setRel` or `relWithReasons`.
Use `setRelationships` to explicitly replace the explanations too.

GraphQL exposes both views as `rel` and `relationships { ref reason }`.
`relContains` matches references and `relReasonContains` searches explanations.
Together they must match the same link, so a discussion of two projects cannot put one's rationale on the other.
Chat can use the explanation to locate evidence and follow the reference back to its target.

## Reference links: two maps, one key

A reference link has a text and a label. In `Review [the deck][deck]` the
text is `the deck` and the label is `deck`; the definition line
`[deck]: https://…` turns the label into a URL. The collapsed form `[deck][]`
uses one word for both. Sky's own writers (`day:todo:add`, schedule and
recurring extraction) emit the collapsed form; the full form appears in
hand-written items.

Two link maps exist, and both are keyed by the **label**:

| Map | Built by | Scope |
|---|---|---|
| `Document.links` | `fetchLinksFromTokensList` from marked's definition table | the whole file |
| `ItemList.links` | `fetchLinksFromTokens` from each item's inline link tokens | one list |

`Document.extractReferenceLabels(item)` reads the labels off an item's text
(`match[2] || match[1]`). `ItemList.filter` and `ItemList.remove` use those
labels to carry the right definitions with a subset of items, and
`ListDocument.replaceList` / `addList` merge a list's map back into the
document's. A label with no definition — a dangling reference — has no
entry in either map and is skipped, never stored as `undefined`.

**Moving an item between lists.** `replaceList` drops a definition from the
document once no item in the list references it, and `addItem` cannot restore
an href it was never given. So `removeItem` + `addItem` loses the link unless
the caller carries it: `doc.referenceLinks(item)` before the remove, passed
to `addItem` as `opts.links` (`ItemList.remove` returns the same map). This
holds for both link forms. The full form used to survive that sequence by
accident; see the narrative.

Shortcut references (`[site]` alone) are outside both collectors on purpose;
neither `fetchLinksFromTokens` nor `extractReferenceLabels` matches a single
bracket pair.

## replaceList uses the parsed list boundaries

Every item mutation on a `ListDocument` — `addItem`, `insertItem`,
`removeItem` — lands in `replaceList`, which swaps one list's markdown for
its replacement. It used to do that with a substring replace of
`ItemList.toMarkdown()`, which renders no blank line after the heading — so
a file spelled the ordinary hand-written way made the replace find nothing
and return the document unchanged, with no error. Callers wrote the
unchanged text back and reported success; `day:items:done` answered "Done"
over an unwritten file.

`locateList` uses the same heading and list tokens as the reader.
A list can contain paragraphs, blank lines and nested bullets inside a single item.
Marked removes the parent bullet's indentation from `item.text`, so `ItemList.toMarkdown` reuses unchanged blocks
and restores that indentation when writing new or changed items.

`replaceList`, `removeList` and `insertList` splice the document at those boundaries to preserve surrounding prose.
A missing region or a replacement that fails to parse as intended raises an error before the caller can save it.
`ListDocument/items_test.ts` covers these cases.

## Import graph: siblings import each other directly, never the barrel

`Markdown/mod.ts` is the barrel for callers outside the family. It re-exports
`MarkdownStore`, whose stores reach `Day`, and `DayDocument extends
ListDocument`. A module inside the family that imports the barrel at runtime
therefore closes a cycle, and the cycle bites whenever a process enters the
graph from `ListDocument` — a `bun test` subset, a command whose first
import is a list document — with "Cannot access 'ListDocument' before
initialization". `ItemList` and `Store` import `Document/mod.ts` directly
for that reason; a `type` import of the barrel is erased and is fine.
`ListDocument/_regressions/import-cycle-tdz_test.ts` loads the failing
order in its own process.

Narratives: [2026-08-29 — list links keyed by text](2026-08-29-list-links-keyed-by-text.md),
[2026-08-29 — ListDocument import cycle](2026-08-29-listdocument-import-cycle.md),
[2026-08-31 — replaceList locates by region](2026-08-31-replacelist-locates-by-region.md).

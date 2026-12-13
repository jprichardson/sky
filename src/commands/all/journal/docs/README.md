---
created: 2026-09-28
updated: 2026-12-13
---

# Recorded journals

Audio and video journals share `lib/recordedJournal.ts` after the existing
`audio:transcript:clean` pipeline finishes transcription and names review.
Type detection must use the corrected recording; the import's opening preview
only chooses the kind of record. The web importer starts `journal:new` with
`--from-audio --split`, `--from-video --split` or `--from-zoom-vtt --split`,
then renders the command's journal-type multiselect.
A transcript has nothing to transcribe: the clean pass reads its cues, the `.vtt` is the retained source,
and its entries carry `Journal/Transcript` where recordings carry `Journal/Audio` or `Journal/Video`.
Video journals review suggested types by default
on the CLI too, after extracting and cleaning their audio.
Suggestions are checked, existing custom types and new-notebook defaults are
available, and unchecking a suggested topic merges it into another checked type
(defaulting to the preceding checked topic) or routes it to a separate `Misc`
journal. Selecting no types keeps one complete `Misc` entry.

`recordedSections.ts` asks for section boundaries as exact opening phrases and
slices the corrected text in code. A boundary that cannot be located fails
before filing. The video split's grouping functions allocate every section
exactly once and reunite returns to a topic. After types are chosen,
`polishSections.ts` lightly copy-edits each section in parallel on the balanced
model into natural first-person prose while preserving facts and voice, falling
back to the original cleaned text for any section that fails or fails length
guards (the original recording remains attached). Each entry gets its own short
body summary, plus a specific title from the naming helper shared with
`journal:rename`. Naming failure retains a descriptive fallback. Imported
journal filenames use `Type_Summary.md` with case-preserved slugs: the day
directory supplies the date. Names are allocated once with atomic collision
handling and numeric suffixes; their filing day is the chosen recording day.

The type review also shows when the entries are filed, with its weekday and where the time came from,
and takes a correction.
A video journal's time comes first from the phone's own capture date (`com.apple.quicktime.creationdate`).
AirDrop and Photos exports reset `creation_time` and the file's modified time to the moment of the copy,
which once filed a recording from days earlier on the day it was imported.
Until a journal or the recording is saved, a retry files at the time it states,
and a time the person chose at review wins over a later proposal.
Summaries and titles leave out the recording's own date: the entry's heading carries it, a date said aloud can be wrong,
and a date handed to the model would go stale when the time changes at review.

One copy of the source recording is retained in that day's attachments and
referenced by every entry. Retention must succeed before filing. It uses the
shared attachment copier's atomic publication and content deduplication; an
import retry must not overwrite a namesake or leave journals pointing at an
upload that the import sweeper will delete.

The transcript run's `journal` checkpoint keeps sections, suggestions, accepted
types, the filing time and whether the person chose it, names, the attachment,
and each allocated document and its filing state.
A partially filed retry preserves previously saved entries and their edits.
The command returns every saved path, including partial results on failure.
The import host persists those paths and applies the Links selection to each.
Only the browser tab that started or accepted the import attempts to open the
Explorer pages on completion; replayed events and polling must not reopen them.
The service uses the OS opener for one browser tab per saved journal, bypassing
browser popup restrictions. Open journals explicitly opens the full set again,
and individual result links remain available if the OS opener fails.

The web transport and import lifecycle are documented in
[the import README](../../../../service/handler/import/docs/README.md).

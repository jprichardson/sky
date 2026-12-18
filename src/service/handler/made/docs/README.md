---
created: 2026-12-06
updated: 2026-12-18
---

# Sky Made — one place for what Sky makes

`/made` lists the things Sky has made: Google Docs, Sheets and Slides, PDFs, images, podcasts and Notion pages.
Each thing shows with the words that asked for it, the chat it came from, what it was made from,
and where it is kept.
The page is a view, and writes nothing to the notebook.
It changes no file; it moves one only when the person deletes a thing, and then to the Trash.

The routes are in `mod.ts`, mounted at `/made/_api`; `createMadeHost.ts` builds what they serve.
The rules that decide what counts as made live in `src/lib/made/`.
The page is `src/web/client/made/`.

## Where the list comes from

The list joins two sources, because Sky made things long before this page kept track.

- **Sky's own records.**
  When a chat's tool finishes, the chat service tells `observeMade` (`lib/made/observe.ts`),
  and each thing the run made gets one small JSON record under Sky's state: `<state>/made/<id>.json`.
  A record holds the kind, the title, the notebook time, the thread, the tool call,
  the person's message the turn was answering, and the file path or the address.
  Ids follow the user-content form, `YYYY-MM-DD_HHMMSS_Title`, claimed by creating the file.
- **The notes makers leave in the days.**
  `ai:image` writes `actions/images/…` and `google:agent` writes `actions/google-docs/…`.
  `lib/made/dayNotes.ts` reads those notes from the notebook the service already holds in memory.
  They are how the page knows what was made before it had records, and what the command line makes still.

A record that names its day note stands for it, so a thing is listed once (`lib/made/list.ts`).
The same merge folds every make of one Google file or Notion page into one line with a history,
and a PDF or a podcast made again in the same chat under the same title into a revision of the first.

The records are bookkeeping for a page, so they live in state and never in a day folder:
a person's notebook holds what they wrote and what was captured for them, not a feature's index.
The day notes stay as they were; nothing here adds a note or a field to the notebook.

## What counts as made

`lib/made/makers.ts` reads a finished tool run's own result.

- `markdown_pdf`: the PDF, unless the run was a draft. A draft is the model checking its own pages.
- `ai_image`: one thing per run, with every image it saved. The chat's copies with the day are preferred,
  since they outlast a tidied Desktop.
- `google_agent`: one thing per file the mission created or changed. Files it only read are what the thing was made from.
- `notion_new` and `notion_table_new` create a page. `notion_edit` adds a revision at the same address.
- `ai_podcast`: the episode, with how long it plays and where each of its parts starts.

A new maker is one more branch there, and one more kind in `web/client/made/kinds.ts`.
A kind the page does not know yet still shows, as a plain file.

Only a tool whose whole job is to make one thing shows as "Making now" while it runs.
A Google mission does not: only its result says whether it made a file or merely read one.
What is being made, and what stopped, is kept in the service's memory (`lib/made/attempts.ts`).
A stopped make stays listed until it is dismissed, or until the same chat makes a thing of that kind to the end.
A tool run ends with the service, so there is nothing to carry across a restart.

## The chat a thing came from

A record keeps the thread's id.
The page links to the thread while it is live, and afterwards to the file the thread was saved as,
which the chat service already remembers by thread id (`chat/sourceLinks.ts`).
A thing known only from a day note finds its chat by the file's address in the chat's `rel`.
A chat that was not kept has no link, and the page says so.

A saved chat can be deleted later, from the Explorer.
The page checks that the file is still in the notebook before it offers the link,
and otherwise says the chat was deleted: a link that leads nowhere is worse than none.

A chat's own tool run points the other way: `/made?call=<tool call id>` opens the page on what that call made.
The call id is known when the run ends, before the record has a name.

## Where made things are kept

What a web chat makes is kept with its day, in the day's own folder for it:
`<user data>/attachments/YYYY/MM/DD/sky-made/` (`lib/made/place.ts`).
PDFs, images and podcasts land there instead of on the Desktop, so tidying the Desktop cannot lose them,
and they sit apart from what came in that day.

- **One rule, at the chat's tool boundary.**
  The chat host passes the folder as `keepIn`, and `runToolCommand` points each maker at it:
  a folder for `ai:image` and `ai:podcast`, a whole path for `markdown:pdf`.
  A place the call names stands, and a draft PDF stays in scratch.
  The commands themselves are unchanged: run from a terminal they still save to the Desktop.
- **New things only.**
  Nothing made before moves. A moved file is uploaded again by the sync the user data lives under,
  and hundreds of gigabytes of day files sit there.
  For the same reason the folder goes inside the existing day folder, not beside a renamed one.
- **The day is the chat's day.**
  The folder is the one the chat's other files go to, so a chat that runs past midnight keeps its things together.
  The page names the day a file is with, and links to that folder of the day's Files page.
- **An image has two files in its day.**
  The image itself is in `sky-made`, with the working folder the image tool leaves beside it.
  The copy a chat shows in its reply is still at the top of the day, as before.
  A record lists the image's own file; a result that names only the chat's copy falls back to that.

"Copy to the Desktop" puts a copy there for sending, under the next free name. The thing stays with its day.

## Deleting a thing

Delete asks nothing first and is undone from the notice it leaves, the way a day file's delete is.
It is offered in two places: the × a hover shows after a row's title, so nothing has to be opened first,
and a button at the foot of a thing's details, which is also the way on a phone.
The row's title is its control, stretched over the whole row, so the × and a podcast's play tile can be pressed
for themselves while a press anywhere else still opens the thing.

- **Files go to the Trash**, through the same helper the day's Files page uses. Nothing is unlinked.
  An image takes its working folder with it. The copy a chat shows in its reply stays with that chat.
- **A thing is every time it was made.** A file changed by later missions, or a PDF revised in its chat,
  goes as one: the latest make and its history.
- **A record is set aside, not destroyed**: `<state>/made/removed/<id>.json`, so Undo can put it back.
- **A thing known only from a day note is hidden.**
  Its note stays in the notebook, since the page writes nothing there.
  `<state>/made/hidden.json` lists the thing's id, or `note:<path>` for the note a removed record stood for,
  which would otherwise list the thing again.
- **A Google file or a Notion page only leaves the list.**
  Sky does not delete from the person's accounts. The control says "Remove from Sky Made" and the notice says the
  thing is still where it lives.
- **Undo** puts the files back from the Trash, the records back on the list, and unhides what was hidden.
  It is kept in the service's memory for ten minutes; after that, what moved is still in the Trash.
  A place taken by something else since is left alone, and the page says only part came back.

## Files and pictures

`/made/_api/file/<id>` serves a thing's file by the path Sky recorded, and only pictures, PDFs and sound.
The client never sends a path.
A PDF is looked at as a picture of its first page, which macOS draws (`lib/made/firstPage.ts`, `sips`),
cached under `<state>/made/previews/` by the PDF's path, size and modified time.
A PDF in a frame shows differently in every browser, and not at all in some.
"Show in Finder" asks the Mac to reveal the file; a phone's sheet does not offer it.

A picture a day note lists that has left the Desktop is looked for with its day's files,
where a chat keeps its own copy of every image it makes.
A file that has been moved or deleted and has no such copy stays listed, and the page says it is gone.
Such a thing can be taken off the list with "Remove from Sky Made".

## Podcasts and the player

A podcast is played where it is listed. How one is recorded is in the
[podcast design](../../../../lib/podcast/docs/README.md).

- **One player for the whole app.**
  `PlayerProvider` sits above the pages and owns the one sound element.
  A row's tile, the details, a chat's run and the docked bar all work it through `usePlayer`,
  so an episode started on one page carries on while the person moves to another.
  A page reload ends it: nothing about what was playing is kept.
- **Two names for one episode.**
  The list knows an episode by its id.
  A chat knows it only by the tool call that recorded it, and plays it from `/made/_api/call/<call>`,
  which leads to the episode's file.
  The address is known in the click itself, with nothing to look up first:
  a browser lets sound start only inside the press that asked for it.
  `sameTrack` treats a shared call as the same episode, so the list shows Pause for what a chat started.
- **Sound is sent in ranges.**
  A player jumps to a part by asking for the bytes from there, and Safari plays nothing it cannot ask for that way.
  The file route answers sound through the same static helper the day's videos use.
- **What changes many times a second is kept apart.**
  The time played has its own context, read only by the bar and the list of parts.
  Rows read the player's standing, which changes on a press.
- **Where the bar sits.**
  Low over the page, above a message box where the page has one, and just above the bar on a phone.
  Beside an open rail it centres under the column, not across the rail.

A podcast whose file has left the Desktop stays listed with no way to play it, and says it is gone.

## What is new

The mark is per browser: the newest making time the page has shown, kept in `localStorage`.
Anything made after it counts as new in the sidebar row and beside its title, until the page is opened again.
A browser that has never opened the page has nothing new; its first visit sets the mark.

## Where it sits

Sky Made is the first row of Chat's group in the sidebar, above the live chats,
and the first row of a phone's Chat page once Sky has made something.
The row asks only for a count, and only while the tab is in view, since every open tab would otherwise ask.

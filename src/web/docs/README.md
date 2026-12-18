---
created: 2026-09-03
updated: 2026-12-18
---

# The web app's shell and client

Notes for `src/web/`: the web app's React client and the bundler that
builds it and serves the page's HTML. The HTTP routes the client talks to
live one folder per feature under `src/service/handler/`, with the browser
tests beside them; this folder holds everything that runs in the browser.

## What lives here

- `bundle.ts` holds two things. `renderAppHtml` is the one HTML shell every
  page shares: a root element, the bundled script and stylesheet, and the
  18px base size the theme is drawn at. `getThemeAsset` bundles
  `client/main.tsx` with Bun on the first request and keeps the result in
  memory. No build step, no artifacts.
- The client sources are build entrypoints, not imports. The service's
  restart gate leaves `web/client/` alone (`service/reload.ts`). Their
  mtimes are checked on each asset request instead, and the bundle rebuilds
  when one is newer. Editing the client and reloading the page is enough.
- `client/` is the React client, laid out by feature. `main.tsx` at its
  root is the entrypoint: it turns the path into a page — a day, a note
  written on a day, a thread, an import, a document in the explorer,
  settings, voice, automations, tracking, streaks, a week. Each feature folder holds that page's
  components, hooks, stylesheets, and unit tests, under the name its routes
  carry on the server: `client/chat/` with `service/handler/chat/`,
  `client/day/` with `service/handler/day/`, and so on.
- `client/shell/` is the frame every page shares: `theme.ts` (the Mantine
  theme), `shell.css` (the CSS entrypoint), the layout, dialog, and token
  stylesheets, the sidebar, the phone's bar and More panel, the Details
  rail's fold, the service's restart notice. `client/editor/` is the one Markdown editor every page mounts,
  with the `wysiwyg/` engine under it and `proofread/` marking spelling and grammar in every input
  ([design](../../lib/proofread/docs/README.md)); `client/frontmatter/` is the
  properties panel; `client/writing/` the drafts chat and outbox share;
  `client/lib/` the few pieces more than one feature uses, such as
  `renderedHtml.tsx` and the effort control.
- `src/service/handler/http.ts` mounts the shell at `/`, at a day's date,
  and at the page paths. `/_assets/:name` serves the bundle.

A new file goes in the folder of the feature it serves. A piece two
features share goes in `client/lib/`; a piece every page shows goes in
`client/shell/`.

The Map/Timeline surface and its persistent work, Sky, Today, and Outbox contracts
are described in the [workstream design](../../../docs/topics/workstreams/README.md).

## Stylesheet ownership

`client/shell/shell.css` is the CSS entrypoint imported by `main.tsx`, after
Mantine's styles. It contains an explicit, ordered list of imports. Bun
bundles these into the existing `/_assets/main.css`; the browser still
loads one stylesheet.

Keep changes with the feature they affect, including its responsive rules:

| File in `client/` | Owns |
| --- | --- |
| `shell/tokens.css` | Shared colors, spacing, dialog and card values, content sizes, dark and narrow overrides |
| `shell/layout.css` | App frame, sidebar, navigation, headers, columns; the sidebar's place in the narrow layout |
| `shell/components.css` | Shared action shapes and focus states, cards, section labels, counters, chips, activity rows, disclosure links, grouped lists |
| `shell/dialogs.css` | Modal and Drawer surfaces, headers, titles, bodies, action rows, fixed footers, mobile sheets |
| `chat/chat.css` | Conversation turns, replies, branch actions |
| `chat/composer.css` | Message input, composer controls |
| `chat/chat-tools.css` | Tool activity, output, usage, approval prompts |
| `chat/context.css` | Chat context panel, files in context, turn timeline |
| `explorer/explorer.css` | File tree, directory listings, document headers, breadcrumbs |
| `editor/document.css` | Reader/editor typography, markdown blocks, code highlighting |
| `editor/editor.css` | Editing status, visible markdown syntax, editable blocks, table tools |
| `editor/proofread/proofread.css` | Spelling and grammar marks, and the menu a marked word opens |
| `frontmatter/frontmatter.css` | Properties, completion, YAML, identity, property overrides in Details |
| `shell/details.css` | Shared Details rail, attachments, backlinks, document outline |
| `day/day.css` | Today tasks, reminders, record, swipe deletion, undo |
| `streaks/streaks.css` | Streak check-ins, details, and month, quarter, and year history |
| `day/day-rail.css` | Today's meetings, chats, work in progress, attachment footer |
| `week/week.css` | Week days, priorities, goals, check-ins, scheduling controls |

A feature's other stylesheets — `automations/automations.css`,
`clock/clock.css`, `import/import.css`, `settings/settings.css`,
`voice/voice.css`, and their kin — are imported by their components and
join the same bundle.

Clock place labels and timezone metadata follow the [clock design](../../service/handler/clock/docs/README.md).
The scheduling page and its mobile layout follow the
[meeting composer design](../../service/handler/meetings/docs/README.md).
The shared link picker follows the [record-link design](../../service/handler/links/docs/README.md).
The persistent search header and its preview column follow the
[notebook search contract](../../service/handler/search/docs/README.md).
Tracking's check-ins, history, capture review, and file mutations follow the
[tracking workflow](../../lib/tracking/docs/README.md).
A note written on the day follows the
[day's note design](../../service/handler/day/docs/README.md#a-note-written-on-the-day).
Streaks opens from the day's **View all streaks** link. Its history and day-file
writes follow the [streaks contract](../../service/handler/streaks/docs/README.md).
More opens Projects, Agents, Collections, People, Organizations, Places, and Recurring.
The underlying records follow the [profile contract](../../service/handler/people/docs/README.md),
[places contract](../../lib/places/docs/README.md#web-management-and-maps),
and [recurring contract](../../service/handler/recurring/docs/README.md).

Shared foundations load before feature styles. Keep the import order
explicit and check overlapping selectors when changing it. Properties in
the Details rail live with their base property rules in `frontmatter.css`;
reader and editor prose share `document.css`. Avoid adding another copy
of shared rules to make a local change.

## Shared UI toolkit

`theme.ts` owns Mantine defaults and action roles. `tokens.css` owns shared
CSS values; `components.css` and `dialogs.css` turn them into reusable
styles. Feature styles own the content and layout particular to that feature.

Use Mantine's `Button` and `ActionIcon` with an action role:

| `variant` | Use |
| --- | --- |
| `primary` | The main action: save, add, submit, continue |
| `secondary` (default) | Cancel, navigation, and supporting actions |
| `primary-quiet` | A quiet text action that picks up the accent on hover |
| `danger` / `danger-quiet` | Destructive actions, or a quiet stop action |
| `warning` | Proceeding with a known issue, such as a scheduling conflict |
| `delivery` | Outbox's deliberate, filled delivery action |

Choose the role at the call site, without a `color` prop. The theme's
`actionColors` resolves ordinary actions through shared CSS tokens. Primary
actions have a matte slate-blue fill and pill shape; secondary actions are
quiet text with a hover surface. `danger` is a soft red commitment and
`danger-quiet` is an inline destructive action. Status and delivery palettes
retain their meaning. Mantine still owns sizes, disabled/loading behavior,
polymorphic links, and keyboard handling; `components.css` supplies the shared
shapes and focus ring. Built-in variants remain available for selected
navigation and canvas tools, which should not look like primary actions.

`--sky-action-primary`, `--sky-action-primary-hover`, and
`--sky-action-primary-text` tune the button and icon-button family in both
themes. These are separate from `skyTheme.primaryColor`: the existing blue
links, selection states, and custom-control accents still use `--sky-accent`
and `--sky-accent-soft`. This keeps a primary-action color change from
recoloring the rest of the workspace.

Every Mantine `Modal` and `Drawer` receives shared classes from the theme,
including content rendered in portals. Tune `--sky-dialog-padding`,
`--sky-dialog-title-size`, `--sky-dialog-radius`, `--sky-dialog-bg`, and the other
dialog tokens in `tokens.css`. Use `.sky-dialog-actions` for an action row and
`.sky-dialog-footer` for a fixed composer footer. The shared stylesheet owns
sheet stacking, maximum height and safe-area spacing. Dialogs still choose
their size and dismissal behavior; a bottom Drawer with `size="auto"` fits its
content, while an explicit size supports a taller chooser.

Dialogs use a continuous surface with generous titles and spacing instead of
header and footer rules. Their footer stays fixed when the body scrolls.
Full-screen composers retain square screen edges; bottom sheets keep only
their top corners rounded. Feature content can add a separator where it
clarifies the information, without rebuilding the dialog chrome.

The meeting composer intentionally keeps `padding={0}` on its Modal: its
scrolling inner body and fixed footer consume the same dialog padding token.
It keeps its full-screen phone layout. Avoid adding local copies of shared
header, title, padding, radius or sheet rules; an intentional exception should
describe the layout need it serves.

See [2026-09-07 — Shared actions and dialog styling](2026-09-07-shared-ui-toolkit.md)
for the consolidation's rationale and verification.

## Outbox

`/outbox` is the list and `/outbox/<id>` is an item's page. The id is the
item's file name, readable or legacy hash; `client/outbox/outboxRoutes.ts` reads
and writes both. A row is a link to its page, so any item can be shared and
returned to. The retired `/outbox?item=<id>` link still opens its item.
Unknown `/outbox/_api/*` paths answer a JSON 404, never the app shell.

The client is split by job in `client/outbox/`. `outbox.tsx` loads the
report and routes. `outboxList.tsx` is the list. `outboxItem.tsx` is an
item's page. `outboxConversation.tsx` is the saved conversation under the
reply. `outboxRail.tsx` is the shared Details rail. `outboxCheck.tsx` is the
check line. `outboxPresentation.ts` names the state token, who, and where.
`outboxTime.ts` turns the notebook's `YYYY-MM-DD HH:MM` stamps into the
asked and waiting labels by calendar arithmetic, never the clock.

The list starts with a quiet check line: how far Sky has read, Check again,
and Change range for the From and Through fields. Tabs are Needs review,
Ready, and Done, plus Awaiting check while there is one. Rows sit longest
waiting first. A row is a glyph, a facts line, one state token, a heading,
and a two-line summary. Dismiss appears on hover or keyboard focus.

An item's page opens with the facts line and token, then the heading, then
one banner at a time: a conflict, a context error, new messages, or Sky
revising. A draft being placed and a failed follow-up keep their own notice,
since each carries something the person must do. The brief follows. A decision shows its
questions, the ways to reply, Sky's suggestion, and a line for direction. A
prepared reply shows the words with Shorter, Warmer, and revision. The
actions come next, then the conversation in full: every saved message, with
a link to the app and to the saved file. The rail holds why this needs you,
the ask, every request, linked work, and voice questions.

## Today and date navigation

Today is a primary sidebar destination above Future, Chat, Outbox (when enabled), Projects, and Agents.
It always opens the notebook's current day at `/`. Tomorrow, recent days, This week,
and Next week appear beneath it only on day, week, streaks, and day-files pages.
Tomorrow shares the indented date group with Yesterday and the other dates.
Subdued blue text and a divider separate it from **Past days**, with no extra
heading or primary navigation icon. Its date is the day after the notebook's
current day. Today appears once. The current
day or week keeps its selected state, including direct date URLs and a
day's files. Chat and other sections keep the date list hidden. On a phone
the same days open from the day's date; see [Phones](#phones).

Chat follows Today's date group as a standard navigation row with no badge outside Chat.
On chat pages, open live chats expand beneath it in the same indented style as Today's dates, nesting live branches
under their live parent and surfacing active, waiting, failed, and temporary states.
An unsent new chat highlights Chat itself; an active live chat highlights its row and shows a quiet `+` action on Chat
for starting a new thread.
Sky Made leads that group, above the live chats, and keeps it open while it is the page;
see the [Sky Made design](../../service/handler/made/docs/README.md).
A podcast Sky made plays through the app's one player, which sits above the pages so the sound carries on across them;
see [Podcasts and the player](../../service/handler/made/docs/README.md#podcasts-and-the-player).

The primary rows (Today, Future, Chat, Outbox when enabled, Projects, and Agents) pair their labels with 22px outline
icons from `client/shell/sidebarIcon.tsx`: a sun, sunrise, speech bubble, outgoing tray, briefcase, and agent badge.
Their rounded 1.6px strokes match the footer; inactive icons use the secondary text color and the selected icon uses the
primary accent in both themes.
The nested dates align with the primary labels.
Icons are decorative; the labels and `aria-current` identify each destination and its selected state.

## Sidebar utilities

A faint one-pixel border separates the shared sidebar from the page on every
screen. It uses `--sky-border-soft` in both themes.

Voice lives in the chat composer, immediately after Send; its conversation
handoff and lifecycle are described in the [chat design](../../service/handler/chat/docs/README.md#voice-in-the-conversation).
The main sidebar has no Talk destination.

Three shortcuts and More share the sidebar footer, with Whiteboard, Automations, and Explorer as the defaults.
More opens above the footer and lists the other destinations by name.
Edit shortcuts saves a selection to this browser. Selecting an existing shortcut exchanges the two positions.
The phone and desktop use the same destination list. The phone shows every entry because its bar has its own tabs.
Projects opens the notebook's open project folders, including those without an overview, and links into Explorer.

The sidebar's content scrolls inside `sky-side-scroll`, keeping the footer
visible in short windows and long Explorer trees. New automation stays just
above the icons in the Automations section.

## Phones

Below the 900px narrow layout the sidebar gives way to a bar at the bottom, in reach of a thumb.
`client/shell/BottomBar.tsx` holds Today, Future, Chat and More, with search as a round button of its own beside them.
Pages end above the bar, so nothing they show sits behind it.
A chat with turns hides the bar: its `data-conversation` mark gives the messages and the message box the whole screen.
`client/shell/useNarrowLayout.ts` gives the shell's code the same 900px line the stylesheets use.

A chat opens with the keyboard down, and a tap on its message box raises it.
While the keyboard is up, the frame ends where the keys begin and the bar steps aside
(`client/shell/useKeyboardFrame.ts`, called by the chat page only).
A long message stops growing while the conversation still has a strip, and scrolls its own text from there
(`client/chat/useComposerRoom.ts`).
The note `2026-12-13-the-keyboard-hid-the-message-box.md` tells what a phone does to a page under its keyboard,
and why the page takes its shape at the tap.

More (`client/shell/MorePanel.tsx`) floats above the bar.
It shows the wordmark, clock, and pending restart or import above the navigation.
Projects, Agents, Collections, People, Organizations, and Places come first.
Tools and installed extension pages follow, with Settings last.
Tapping outside, More again, Escape, or going anywhere closes it.

The rest of the sidebar has a place on the page it belongs to:

- The day's date opens Tomorrow, the past days and the weeks in a sheet (`client/shell/DaysSheet.tsx`).
  It shares `client/shell/DayNav.tsx` with the sidebar.
- `/settings` lists every section (`client/settings/SettingsHome.tsx`, ordered by `homeSections.ts`).
  A wide screen still shows Appearance there, beside the sidebar's list.
  A section's back button returns to the list, which takes the place of the trail.
- An empty chat lists the live chats above its message box.
  Sky Made's row leads that list once Sky has made something.
  A chat opened from that list carries `returnTo=chat`, so its back button returns there.
  A chat opened from a day still returns to that day.
- Each folder in an Explorer path is a link: the way up without the tree.

Search's header stays hidden until the bar's button opens it full screen; see the
[notebook search contract](../../service/handler/search/docs/README.md).
The note `2026-11-26-the-phone-gets-a-bar.md` tells why the drawer went.

## Opening without the Mac

A phone, or a second computer, opens Sky from the Mac that runs it.
On a plane, or with the Mac asleep, nothing answers, and without a saved copy the app does not open at all.
A service worker keeps one complete app and the last answers from the Mac.
`client/offline/worker.ts` owns browser storage and `savedApp.ts` decides when to use it.
See the [host upgrade protocol](../../lib/upgrade/docs/README.md) for the checks before a server switch.

- **The app is kept.** The shell at `/` and the two files it loads.
  Every page starts from the same shell, so that one copy stands in for any page's address, and the client routes as usual.
  A test in `bundle_test.ts` fails when the shell loads a file the worker does not keep.
- **What pages read is kept.** Every read a page makes with `fetch` is kept as the Mac last answered it, by its
  address with its query: the day, a document, a report.
  Only page data is kept: an answer that is JSON, not an error, and not longer than a page's data ever is.
  An answer that has not changed since it was last kept is not written again, since pages ask over and over.
  A screen this device never opened has nothing saved, and shows its own failure.
- **What is not kept.** Reads that are only true the moment they are made: the clock, the service's state, the day
  review's prompt, and the lists of running chats and imports.
  A copy of one would be wrong.
  Reads whose address says they are about how an account signs in.
  Pictures, sound, streams of events and parts of files, which the worker leaves to the browser.
- **A first visit is enough.** The worker reads the open day once as it starts, and a page that a worker has just
  taken over asks again for the reads it had already made (`register.ts`), because none of them passed the worker.
- **The app changes as a unit.** The shell, script, stylesheet and service worker share a build ID.
  Installing a worker stages the files under its own cache name and checks that every reply has that build ID.
  A failed download leaves the active cache in place.
  Deep links use the active worker's shell, while other HTML responses pass through.
  The browser activates the replacement once every old page closes.
  Only then can Sky retire the old app cache.
- **Notebook reads prefer the Mac's answer.** A saved answer stands in when a request fails, the Mac remains silent,
  or the service temporarily pauses requests for an upgrade.
- **Slow is not gone.** A time limit on the request itself cannot tell a sleeping Mac from one that is rebuilding the
  script or writing a long document.
  Past that second the worker sends a small request beside the real one, for the manifest, and gives up only when
  three seconds have gone by with no answer to either.
  An answer of any kind means the real one is worth waiting for.
  That word is kept for five seconds, so the requests of one page load wait out a silent Mac once.
  A request that fails outright is not remembered: the next one fails as fast, and a Mac that is back is heard at once.
- **Only away from the Mac.** `client/offline/register.ts` starts the worker when the page's address is not one of the
  Mac's own loopback names.
  On the Mac the service is next door, and a saved copy there would only hide a restart behind an older app.
- **Two places.** The app's own files stay in the browser's store for a site's pages and scripts.
  What comes from the notebook is kept as files in the browser's private file system (OPFS), under `answers/`:
  one file per address, named for it, `answers/day_2030-04-08~<print>.answer`.
  A file opens with its address on a line of its own, and is read back only for that address.
  Past 1,500 answers, the ones not refreshed for the longest make room.
  Writing there from a worker needs Safari 26 or later on an iPhone; on an older one nothing is kept and the app
  still opens.
- **Every screen says so.** The worker tells a page, once, when what it reads stops coming from the Mac, and once
  when it does again (`client/offline/reach.ts`).
  A page opened later is told at its own first read.
  The shell shows "Can't reach your Mac · showing what was saved" above every screen
  (`client/shell/OutOfReachStrip.tsx`), through the workspace's `notice` slot.
  A read the page itself gave up on says nothing about the Mac.
  Changes made on those screens still go to the Mac and fail without it; only the day keeps them for later.
- **A saved day says it itself.** The worker marks every saved answer it hands back (`x-sky-saved`).
  `client/day/dayState.ts` carries the mark as `saved`, and the day page shows "Can't reach your Mac · saved 14:40"
  (`OutOfReachLine.tsx`) in place of the shell's line, with everything that needs the Mac turned off: editing or
  deleting a row, organizing, ranking, Most important, Needs response, the Next lists.
  The time is the Mac's: each day answer carries `asOf`, the notebook clock when it was built, so the page does no
  clock arithmetic of its own.
  A day the Mac itself gave the page stays on screen when it is at least as new as the copy, and takes the mark.
  The page hears the Mac again through the notebook-changes connection and reads the day afresh; the mark goes
  with that answer.

The worker is a second entry of the same Bun build: a plain script with nothing exported, which is how a browser
loads a worker by default.
It is served at `/sw.js`, because a worker may answer only for pages at or below its own address.
`service/handler/http-offline-open-e2e_test.ts` opens the app and Today through an address that passes, refuses,
or swallows connections; `http-offline-changes-e2e_test.ts` ticks and adds through it, and
`http-offline-screens-e2e_test.ts` opens a document and other screens.

### A tick or a new row made out of reach

On a saved day a box can still be ticked, a reminder cleared, and a to-do, a reminder or a done entry added.
The Mac stays the only writer of the notebook: the change is kept on the device as what the person did, shown at
once, and sent through the day's own routes when the Mac answers.
There is no copy of the notebook to merge, and no second place that knows how a day file is written.

- **Kept.** `client/offline/waiting.ts` holds the list as one file in OPFS, `changes/waiting.json`.
  A change is written before the page shows it as kept, and the list is read again under a lock before each write,
  so two tabs do not lose each other's.
  Writing a file from a page needs Safari 26 or later on an iPhone; without it a saved day stays read-only.
- **Shown.** `client/day/waitingDay.ts` lays the waiting changes over the day each time one is drawn.
  The Mac's answer, or its saved copy, is never edited, so a change that is sent, taken back or refused simply stops
  being laid over.
  A row that waits says so, the header line counts them, and Undo takes a change back by dropping it from the list.
- **Delivery.** `client/day/sendWaiting.ts` retries when a live day arrives, on page return and on reconnection.
  Where supported, Background Sync can also send changes with the page closed.
  One sender at a time runs across pages and workers.
  It checks the server API and supported queue versions, then uses the original request ID for every retry.
  Legacy entries without version information are version 1.
  A tick on a new row follows the confirmed addition as a separate operation.
- **Confirmation.** The day write lock protects a durable receipt for each operation and request ID.
  A repeat with the same payload gets the latest day without applying the change twice.
  Only a matching acknowledgment and day can retire the sent version of a change.
  If another tab edited the pending change, its newer version stays queued.
- **Review.** Connection failures leave changes waiting.
  A refusal, conflicting request ID or interrupted receipt stays available to its owner.
  `WaitingProblems.tsx` shows refused changes.
  `SavedChangesProblem.tsx` offers a copy of a damaged or unsupported queue.
  App cache rotation never touches the queue, drafts or attachments.

## Typography

Today and Explorer share `--sky-content-font-size`: 19px on desktop, 18px
at the existing 900px narrow layout. Reminders are one pixel smaller.
Document prose, headings, and table headings inherit the app's system
sans-serif family in both reading and editing. Code and markdown syntax
retain their monospace font.

The sidebar centers a 40px sky wordmark above a muted 12px clock. Both use
the app's sans-serif family. The clock keeps tabular digits so changing
the time does not shift the digits around, with the system-time warning
on a second centered line when it differs from notebook time.

The shell's 18px UI base stays separate so navigation, buttons, metadata,
and the user's appearance setting keep their existing scale. Explorer's
text-size control multiplies the content size and keeps its saved preference.

## Text selection and rendered HTML

Chat draft presentation and delivery formatting follow the
[chat design](../../service/handler/chat/docs/README.md#text-chat-and-thread-controls).

`client/lib/renderedHtml.tsx` owns `RenderedHtml`, the shared component for
read-only HTML in chat replies, approval previews, automation descriptions
and proposals, notebook link previews, and workstream prose and reports.
Use it with an HTML string and the feature's existing class names.

The component memoizes the `dangerouslySetInnerHTML` prop object by its
HTML string. A new object on every render makes React replace unchanged
text nodes and clears the browser's selection; memoizing just the string
does not prevent this. Background polling and unrelated controls must
leave those nodes intact. Changed HTML must still update normally.

Explorer and import readers manage their HTML through effects that depend
only on the HTML string; Explorer also applies syntax highlighting. They
follow the same rule: unchanged content keeps its existing DOM.

`AGENTS.md` requires the shared component and a browser check covering
selection through polling, a drag across a refresh, selections spanning
paragraphs, and changed content. See
[2026-09-07 — Shared HTML keeps selections](2026-09-07-shared-html-keeps-selections.md).

## Today's hierarchy

The sidebar keeps Today and Yesterday as relative labels; older days use
full weekday names. Each row shows `MM-DD` in aligned digits, with the
full `YYYY-MM-DD` available on hover and in its semantic `time` element.
The compact display comes directly from the day key, without converting
it through a timezone. Navigation still uses the full date.

Below the day's heading, a muted task count uses the existing Done today
record for completed work and adds open Most important, Commitments, and
To-dos to the total. Reminders and streaks stay separate. The count follows
the saved view after completion, deletion, or Undo, and is hidden when the
day has no tasks. A summarized day keeps a neutral **Summarized** badge here,
including when there are no tasks. See the [day's read-only rules](../../service/handler/day/docs/README.md#the-days-items).
The same line offers the day's review, after the count.
Today's page says `Yesterday not reviewed · Review` until yesterday's summary is saved.
A past day's page says `Not reviewed · Review`, or `Open review` once its summary exists.
The day view's `yesterday` carries that fact for today's page; a past day reads its own `summarized`.
The return prompt that appears on its own after time away is a separate, idle-driven signal.

The header lives inside the day column and shares its 1000px maximum width
and side padding. The date and progress align with the content's left edge.
At the right sit only Organize and, while the rail is folded, the rail's chevron after it.
A day with a summary adds the Summary / Day record switch.
Journal, New note and the import picker live with their results instead:
the first line of Reflections, the first line of Notes, and the Meetings heading in Details.
On phones the date and Organize share the row; only the summary's switch takes a row of its own above the date.
The note `2026-10-29-the-header-keeps-organize.md` tells why the three actions left.

A small page icon right after the date opens the day file. The words "Day
file" stay as its hover hint and accessible name. The note
`2026-09-05-the-day-file-becomes-an-icon.md` tells why the link left the
button row.

The rail has no button. It folds from the chevron in its top-left corner;
folded, the same chevron waits at the header's end, pointing back, and
brings it back. A document's rail folds the same way. The note
`2026-09-05-the-rail-folds-from-its-corner.md` tells why the Details
button went.

Most important is the day's one filled card, including its all-done state.
The plan starts directly below the header, with 24px of top padding on
desktop and 12px on narrow screens, without an extra introductory heading.
The other plan sections and the day record sit directly on the page, with
less padding and subtle dividers between neighboring sections. The plan and
record flow directly into one another without an introductory heading.

Videos and Chats remain in the main column when Details is closed; both
chat lists follow the [day's hierarchy rules](../../service/handler/day/docs/README.md#videos-and-chats-in-the-days-record).

`day.css` scopes these rules to the day's own blocks. `sky-day-priority`
marks Most important explicitly, so an absent priority list never makes
another section look like the priority. Shared cards elsewhere retain
their existing appearance.

## Explorer's document header

The header uses the same 1000px maximum width and side padding as the
reader and editor. Breadcrumbs align with the document's left edge and
the controls with its right edge, with the save status vertically centered
beside them. Long status messages and conflict actions can wrap. On phones,
the controls leave room for the menu button, with the path on a full-width
line below, aligned with the document text.

## There is no reference page

The app is its own reference. A `/theme` page once held the concept mock
the theme was drawn from, with sample days, horizons and topics. It fell
behind the app it was meant to guide and was retired on 2026-09-03. See
`2026-09-03-the-reference-page-retires.md`.

The prompt page is in `client/settings/settingsPrompts.tsx`, with styles in
`settingsPrompts.css`. It reuses the Markdown editor in a local mode with explicit
Save. See the [prompt library design](../../_shared-ts/prompts/docs/README.md).

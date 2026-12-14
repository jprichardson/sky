---
created: 2026-09-11
updated: 2026-12-13
---

# Research context limits

Research searches by the chat's own query rules: the shared
[`query-rules` prompt](../../context/prompts/query-rules.prompt.md) renders
into its system prompt with the entity block and the learned vocabulary (see
[ai:context](../../context/docs/README.md#one-set-of-query-rules)), and a
capped `notebook_query` result is ranked by the chat's scorer — the question's
words and the query's selectivity — rather than by date alone.

In web and terminal chats, each search and the final report use the thread's selected model and reasoning effort.
ChatSession passes the resolved model through ToolHooks so resumed chats use their saved settings, including custom
presets.
Voice calls use GPT 6.1 Sol Ultrafast, including calls placed from a chat using another model.
Standalone `sky ai:research` also defaults to Sol Ultrafast, with a 300k reading budget.

A chat's research keeps the chat model's own output limit and sets none of its own.
An output limit counts the model's thinking as well as its words.
When research capped a chat's model at the 16k reply reserve, a chat at a high effort spent the whole limit thinking
in the merge and wrote no report, so the run failed after every search had finished.
Voice and standalone runs keep the 16k limit, which their low and medium effort stay far below.
A merge that still reaches a limit with nothing written fails with a message that names the limit.

Both chat hosts pass the standing instructions and reading budget through the command boundary using AsyncLocalStorage.
Retrieved documents and conversation history stay with the parent.
Task-specific scope and user corrections belong in the question or purpose.
A zero budget disables research before any notebook reads or model calls.

## One agent per part, then a merge

One agent took 20 to 47 seconds, so research runs one agent per part of the notebook at once, then one tool-less call
merges their reports (`lib/fanOut.ts`).
`notebook_query` is the only tool that searches, and it reads the notebook by GraphQL root field, so the parts split the
roots (`lib/sources.ts`): people, orgs, projects and places; meetings, videos and recaps; messages; journals, days,
tracking and streaks; decisions, goals, ideas, notes, documents and saved chats.
A test holds the split to the schema, so a new root has to join a part.
A query on a root outside the agent's part is refused as a validation error, which the agent repairs.
Reads and person lookups are not split.

Every agent gets the same instructions and byte-identical tool definitions, so their requests share one prompt-cache
prefix; the agent's part goes in its mission, after the question. The five first requests go out together, so each
may write that prefix itself; the agents' later steps read it.
A query that strays into another part's roots runs without them, and the result names what was left out; one wholly
outside the agent's part is refused as a validation error. The merge gets the caller's standing instructions and the
notebook's date, as the single report-writing agent had them.
The agents share one trace, so the report's sources are the union of what each surfaced, and one notebook store, built
once.
Only the evidence is split: each agent reads an even share of the reading budget, so a run reads no more of the notebook
than one agent did.
The request cap is not split, because the instructions are the same size for every agent: `researchBudget(share)`
would shrink the cap too, and could refuse a mission one agent ran fine.

A query whose meetings do not all fit in its result returns each as a digest (`lib/meetingDigest.ts`): the head and
closing sections of Sky's meeting template (summary, decisions, action items, important questions, loose ends), with
the discussion it leaves out named for `notebook_read`.
Whole pages had held only a few of a week's meetings, so the meetings agent walked the week a day at a time and ran out
of steps before reaching the rest; on a question about a week's decisions, its report was cut short and missed the
biggest one.
Meetings that fit, and every other document, still come back as pages.

For voice and standalone research, the agents search at low effort and the merge writes at medium effort.
The merge (`lib/merge.ts`, `prompts/merge.prompt.md`) keeps the single agent's report rules.
Its Coverage line names the parts that found nothing, were cut short, stopped or failed, and it cites only paths the
reports cite.
Voice speaks only the first paragraph of the report, so that paragraph has to be the answer: the prompt forbids
anything before it, and a leading heading is dropped.

A Stop ends every agent and the merge and returns `Research stopped.`, never a partial report.
When every agent fails, research fails with the first failure's message.
When some fail, the others are merged and Coverage names the failed parts.
Each failed agent is logged with the stage `turn:<part>`, and a failed merge with `merge`.

The parent budget is fitted to the research model's declared context window
using the shared reading-budget policy. The fit keeps 16k tokens of the window
for the reply; that is room in the window, not a limit on what a chat's model may write.
Before every SDK request, a research-only model middleware measures the whole
serialized prompt and tool definitions against the fitted input budget, and
accumulated tool evidence against the agent's share of the reading budget. This
uses the shared token estimate and model-window headroom, not a provider token
counter. Instructions, the mission, and tool call/result pairs are preserved.
If those cannot fit, the request fails locally instead of sending an oversized
prompt.

A result is fitted once, when it arrives, and is sent the same way on every later step.
A result that does not fit what is left of the agent's share is cut there, and one that arrives after the share is
used up is withheld.
Either notice tells the agent to write its report and to name in its Coverage line what it could not read.
A withheld result's notice does not count as reading.

Providers bill the unchanged opening of a request at a fraction of the price, and everything after the first change
in full.
Research used to make room by shortening its oldest results again on every step, so each step changed the start of
the agent's conversation and its whole reading was billed again.
That also dropped what the agent found first, which is usually what matched its question best.
Earlier results now give way only when the request would not fit the model at all, and then far enough below the
model's limit that the next steps fit as sent.
The chat follows the same rule: see
[what a request may change](../../../../../_shared-ts/models/Chat/docs/README.md#what-a-request-may-change).

ContextAssembler is a relevance selector with a **soft** budget: it keeps one
eligible document even if that document alone exceeds the budget. Research
must therefore bound the actual serialized tool output after selection.

Document text never comes from the files. Every page a research tool shows the
model is served by the service's document endpoint, which strips the machine
comments (a saved chat's context log is most of its bytes) and defines the
offsets; see [the service](../../../../../service/docs/README.md#document-text-for-models-comes-from-the-service).
The query tool scores and pages the first page of each match, `notebook_read`
continues at `nextOffset` or jumps to literal text with `find`, and the person
lookup lists files locally but pages their text the same way. Counts and
truncation flags describe partial coverage. Only emitted documents enter the
run's source list. Changing the assembler's global admission rule would affect
other callers and would not bound accumulated tool history.

## A part that is stopped with something left hands back

An agent's share of the reading and its six steps are fixed, so a part with a great deal to say is stopped before it
has read everything it found.
The caller is the one who can tell whether the rest matters, so the run hands the question back instead of reading on.

- Every agent's report ends with an `Unread:` line: what it was stopped before reading, or `nothing`.
  The research prompt asks for it, and the notice on a result the agent did not get asks for it again.
- A part is handed back when its agent was stopped and names something left, when it ran out of room and wrote no
  `Unread:` line, and when it failed.
  The result lists it under `unfinished` by part id, with how it ended and the agent's own words for what is left.
- `parts` runs research on the named parts only (`--parts messages,journal` from the terminal).
  The tool description tells a chat to ask about what is left and to name those parts.

An agent that used all its steps and names nothing left counts as finished, and reaches the merge as `complete`.
Nearly every agent uses all its steps, so listing each of those as unfinished marked every part of every run:
the caller learned nothing from the list, started no follow-up, and each run read as a failure.
The agent is the one that knows whether it was stopped mid-search or was only looking further because it could.

A follow-up agent gets the share a part always gets, a fifth of the reading budget, and starts with it empty.
A larger share for a single part would let one agent's conversation grow toward the model's whole window, and the
question about what is left is what moves the search on: the same question would read the same top results again.
A run of some parts tells its agents which parts are searched, and a stray root nobody searches is named as
unsearched, so a report never counts the rest of the notebook as covered.

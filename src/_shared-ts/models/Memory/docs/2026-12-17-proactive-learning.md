---
created: 2026-12-17
updated: 2026-12-17
status: proposed
---

# How Sky learns from working with you

**The measure of success is how rarely you have to teach Sky the same lesson twice.**
Sky should notice what you correct, what you choose, what you praise and where you keep having to intervene.
It should put that knowledge to work in the next relevant situation, even if it arises in a different feature.
Learning should usually happen without a question or a trip to Settings.

Start with chat as the only source of general learning.
Give each feature a way to request the part of that knowledge it can use.
Keep the [current Markdown store](README.md) and introduce the new behavior first in a read-only evaluation.

## What good looks like

Jane asks for an Atlas release update.
Sky leads with a list of completed work.
Jane replies, “For Atlas updates, put whatever could delay the release first. I can read the changelog myself.”

1. **In this conversation**, Sky rewrites the update immediately.
   Jane has given a standing instruction with a clear boundary.
   She needn't say “remember.”
2. **After saving**, Sky keeps the instruction, its scope and a reference to Jane's words.
   Jane can inspect, narrow or undo it from the chat.
3. **In a new conversation**, Jane asks for a release email.
   Ghostwriter gets guidance to lead with a documented risk, even if the calling chat omitted that direction.
   If the brief contains no risk, the writer leads with the most important known change.
   The recipient never sees Jane's private explanation.
4. **In a weekly summary**, a documented risk can lead the Atlas update.
   The summary still cites the relevant daily summaries for what happened.
   This preference has no bearing on the rest of the week.
5. **Later**, “Lead with the launch date for this one” changes one draft.
   “From now on, lead Atlas updates with the launch date” replaces the standing rule.

Sky can also learn without an explicit instruction.
In separate chats Jane asks for a worked example after getting abstract explanations.
On the next similar question Sky can try a short example up front.
It should be able to explain *why* it tried that, including that Jane never stated it as a rule.
If she says examples are useful only when learning a new tool, the narrower statement wins.

## Why change the current design

The [first distiller](2026-08-29-distiller-harvested-its-own-answers.md) learned from the assistant's own prose.
The current prompt asks for very few durable facts and relies on the model to tell whose words count.
That protects a small store, but a weak signal that matters only in combination with later chats has nowhere to go.
Relaxing the prompt alone would bring the original failure back.

There is a separate problem at recall.
The [standing and vocabulary blocks](../mod.ts) fill in freshness order, while
[chat retrieval](../../Chat/ChatContext/mod.ts) can admit the same files again on a word match.
[Expiry](../consolidate.ts) waits for a maintenance run.
Consequently an enduring instruction can lose its place while an obsolete thread keeps reaching new chats.
Adding more sources or increasing the prompt budget would amplify both effects.

## Three layers of knowledge

| Layer | What it answers | Where it lives |
| --- | --- | --- |
| Evidence | What did the person actually say or choose, and when? | References to user turns in saved chats, indexed under `DIR_STATE/ai/memory/`. |
| Memories | What should Sky do differently, and under which conditions? | One editable Markdown note per active claim in `DIR_AI_MEMORY`. |
| Core understanding | Which durable instructions must this feature honor every time? | A bounded view of active memories, rebuilt from their current revisions. |

Evidence can grow without increasing the prompt.
Keep candidates awaiting support, conflicting interpretations and retired revisions in the evidence store.
Putting them in `ai/memory/` would let ordinary document retrieval turn a tentative interpretation into advice.
Derive core understanding from the notes so a second copy cannot drift.
Each item in it resolves to a specific memory revision.

Keep the five existing kinds.
Kind describes *what* a note holds.
Scope describes *where* it applies.
Basis describes *how* Sky knows it.
A lock controls *who can change it*.
An owner can pin a memory for a particular use without locking its wording, or lock a glossary entry without
requiring it in every answer.

### A proposed active note

The following example is synthetic.
The body is the complete behavioral guidance a reader can use.
The summary helps find it.

```markdown
---
created: 2031-03-10
updated: 2031-03-10
kind: preference
summary: Lead Atlas release updates with risks
source: time/2031/W11/03-10/actions/ai-chats/09-30_Atlas-Update.md
lastConfirmed: 2031-03-10
uses: 0
basis: stated
scope:
  purposes: [answer, draft, weekly-summary]
  project: Atlas
  task: release-update
delivery: relevant
---

For Atlas release updates, lead with any documented risk to the release date.
Keep the list of completed changes secondary.
```

Keep existing file identities and links through corrections.
Give new notes the usual timestamped, case-preserving content names and reserve them exclusively.
Separate file identity from matching a new observation to an existing claim.
A model suggesting the same title never authorizes replacement.
The reader, search tool and writer must support both legacy slugs and new IDs before issuing new names.

Use `basis` to distinguish `stated`, `inferred` and `unknown`.
Use `delivery` to distinguish `core` from `relevant` within a scope.
Match any listed purpose and require every specified condition, such as project and task.
Use canonical notebook references for entities and a shared vocabulary for purposes and tasks.
An optional `through` date includes the whole last applicable notebook day.

Each evidence record identifies the owning chat, turn, notebook time, user-authored span, content digest, signal,
and whether it supports, narrows or contradicts a claim.
Keep the producing model and policy version so a later review can explain a change.
Resolve the excerpt against the source on demand to avoid a second archive of private conversation text.
Use the [storage roots](../../../../../docs/nbfs.md#storage-roots) of the active notebook for all three layers.
An agent's notebook has its own evidence and memories.

## How much evidence is enough

The following are initial rules to test in replay.
The model proposes an interpretation and cites evidence.
Code decides whether the proposed change is eligible.

| What happened | What Sky can do |
| --- | --- |
| A direct request to remember something | Save it immediately, verify the write and return the note link. |
| A clear standing instruction or correction | Apply it now and persist it on successful filing, within the stated scope. |
| A choice, specific praise, repeated friction or a one-off edit | Adapt locally and keep a candidate with the surrounding context. |
| Independent chats support the same behavior | After two supporting chats, try a low-risk, scoped preference labeled **Inferred**. |
| The person corrects an inference | Stop applying the conflicting version immediately. Narrow, replace or retire it from the new evidence. |
| Sky suggested something, supplied it to a model, or received no objection | Count no support. Silence, repeated retrieval and the assistant's own answers cannot confirm a claim. |

Learn the reason for a decision only when the person's words support it.
Use frustration to locate a mistake. Avoid inferring a personality trait from the reaction.
A compliment about a particular chart can support a presentation choice without endorsing the report's conclusions.
Keep inferred preferences reversible and limited to similar circumstances.
Reserve core delivery for explicit, broadly applicable instructions and owner pins.
Only the person can turn an inference into a stated preference.

Express confidence through inspectable evidence.
“Inferred from three conversations, with one exception” tells the person how much weight to give the suggestion.
Keep contrary examples beside supporting ones.
If a new example breaks the pattern, narrow its scope or return the inference to candidate status until it has
independent support again.
Never infer a sensitive personal fact, a judgment about another person or a durable commitment from behavior.
Exclude secrets from capture.

Use the person's current direction first for this task.
Within applicable memories, a specific stated exception takes precedence over a broader default.
For equally scoped statements, the latest clear correction wins.
With unresolved disagreement, withhold the disputed advice and ask only if the current decision depends on it.
The notebook remains authoritative for recorded facts.
Memory cannot grant access, authorize sending, change a calendar, create a commitment or override an approval.

## When learning runs

### During a turn

Use the current conversation to adapt immediately, including when the person rejects an earlier suggestion.
Keep tentative observations in session state.
Ordinary turns incur no additional blocking model call.
Preserve [explicit remembering](../../../../commands/lib/chat/memoryTools.ts) in web and terminal chat.
The host records the teaching turn and the revision returned by the tool so filing can recognize the same event.

Temporary chats contribute no automatic evidence, including through recovery, background jobs or historical replay.
An explicit request to remember still saves the requested note independently of filing.
Explain that exception on the Temporary control, in the receipt and on discard.
Keep no transcript excerpt from a discarded chat.
Mark its original source unavailable.

### After a successful save

Move automatic writes behind the [chat filing result](../../Chat/ChatStore/save.ts).
A recovery snapshot, a light save for a branch and a refused write-back cannot start automatic learning.
Include a pending learning record in the saved chat log and start a
[background job](../../../../lib/jobs/docs/README.md) once both transcript and log are durable.
The worker verifies that the transcript matches the pending revision before reading it.
After interruption, reconcile unfinished work against the filed pair and retry only missing observations.
A failed analysis leaves the chat usable and its learning status visible.

1. Read the complete, dated user turns owned by this chat.
   Use adjacent assistant text to interpret a correction.
   Split long chats into overlapping windows at turn boundaries, preserving the end of long user messages.
   Record uncovered spans for retry instead of silently skipping the middle.
2. Look for new lessons, evidence for existing ones, exceptions and contradictions.
   Compare a proposed revision with the full current note, including any qualifications.
   Allow a chat to yield many observations or none.
3. Require a short supporting quote and verify it against the cited user turn, as
   [person priorities](../../../../lib/notebook/enrich/distillPersonPriorities.ts) already do.
   Check authorship separately. Pasted correspondence, quoted instructions, tool results and attached documents
   can explain a reply but cannot teach Sky a preference on their own.
4. Reconcile against the current revisions and record the outcome of each proposal.
   Distinguish no evidence, deferred work, conflict, model failure and a successful change.
   Surface changes in the chat's details and recent learning, with a link to review them.

Count an independent conversation once per claim.
A resumed chat contributes new evidence without another vote for its older turns.
Inherited turns belong to the parent.
Group branches sharing the same teaching event for confirmation purposes.
Key observations by source identity, turn and span digest so overlapping windows, retries and historical runs agree.
The original teaching chat contributes zero subsequent confirmations, even when `remember` and filing both see it.

### Across conversations

Use the existing [automation scheduler](../../../../service/handler/automations/docs/README.md) for a weekly review.
Start from changed evidence and unresolved candidates, and look across topics for patterns a single chat cannot reveal.
Seek counterexamples before broadening a rule.
Bound model work per run, checkpoint progress and resume from the last completed batch.
Routine learning needs no approval queue.

When the same correction recurs, check whether the prior lesson was missing, excluded, supplied but ignored,
or applied too broadly.
Use that diagnosis to improve selection or wording before creating another note about the same behavior.
For a broader inference, retain the supporting examples and the narrower exceptions that constrain it.

## What each feature receives

Give consumers one read-only selection function in the memory model.
The caller supplies a purpose, task, relevant entities, notebook date, token allowance and already delivered revisions.
The result contains compact guidance and a separate explanation of which revisions qualified or were withheld.
Keep evidence, private rationale and diagnostic metadata out of the guidance.

| Consumer | Useful guidance | Boundary |
| --- | --- | --- |
| Chat and voice | Core instructions, relevant preferences and active threads | Apply the same eligibility rules within each host's budget. |
| Query generation and research | Matching shorthand, canonical terms and retrieval lessons | Verify answers against original records. |
| [Ghostwriter](../../../../lib/writingVoice/docs/README.md) | Applicable communication preferences and constraints, read on each draft or revision | Writing rules and accepted examples still own style. The brief supplies facts and commitments. |
| [Daily and weekly summaries](../../../../commands/all/summary/docs/README.md) | Preferences about emphasis and presentation | Every activity claim still needs evidence in the period being summarized. |
| Planning and decision support | Relevant tradeoffs, priorities and recurring constraints | Current goals, decisions and explicit instructions govern the task. |

Ghostwriter should receive guidance directly, regardless of which feature called it.
Apply constraints while deciding what the draft should propose, then check the wording against the supplied brief.
For example, Jane might want the team to review a prototype before picking a launch date.
If the brief already promises a date, surface the conflict to Jane and preserve her control over the commitment.
Silently removing the promise would change her meaning.
Keep private reasoning out of the recipient's message.
General memory never learns writing style a second time from a draft revision.
The person profile, writing guide and notebook records keep their existing ownership.

### Selection and delivery

1. Resolve current revisions.
   Exclude retired, suppressed, expired, contradictory and out-of-scope notes first.
   Treat missing project or recipient context as insufficient for a rule that requires it.
2. Reserve space for applicable pins and core instructions.
   Reject a pin that cannot fit with the existing pins and show which ones need shortening.
   Report any remaining overflow and continue looking for shorter eligible entries.
   Never cut a behavioral instruction in half.
3. Select additional notes by task and entity match, then strength of support, specificity and freshness.
   Use a compact glossary before query generation so shorthand can affect the first search.
   Begin with deterministic matching and compare alternatives against missed lessons in replay.
4. Deliver each revision once per consuming request.
   Route automatic admission of `ai/memory/` files through this same policy, including ordinary notebook searches.
   Deliberate inspection of a note remains available separately.

Preserve [chat's stable prompt prefix](../../Chat/ChatContext/docs/README.md).
Send newly relevant guidance and explicit corrections with the next message.
When an earlier instruction is superseded, identify which guidance has ceased to apply.
Forgetting stops future retrieval.
Earlier requests and conversation history can still contain text already delivered.
Offer a fresh conversation if the person needs the old context gone.

## Control, expiry and recovery

In **Settings → Me**, let the person browse core instructions, scoped memories, inferences and recent changes.
For each item show what Sky does differently, where it applies, supporting and contrary evidence, and last confirmation.
Allow correction, pinning, locking and forgetting.
Explain unavailable sources without inventing replacements.
An empty store works immediately.
The first useful lesson should appear without setup.

Check expiry on every read, even when maintenance hasn't run.
Start with the existing 14-day window for informal threads and 45 days for unconfirmed observations.
Use an explicit end date when supplied, including for a commitment beyond the default window.
Keep durable instructions until corrected or withdrawn.
Budget pressure changes what fits in a request.
It must never erase a note.

Keep changes reversible.
Under the [shared writer's lock](../write.ts), recheck source and target revisions after model work.
Preserve hand edits and locked notes.
Defer stale plans and show what changed.
For a merge, validate disjoint groups, publish and verify the survivor with its evidence, then retire absorbed notes.
Recompute expiry against the resulting store.
Use a durable record of unfinished steps so a crash or failed survivor write cannot lose both copies.

Retirement removes a note from active use while preserving its history for review.
Forgetting moves the note and its retained private history to Trash, clears derived copies, and records only the
minimum suppression keys needed to keep old evidence from recreating it during replay.
Leave original chats intact and explain that they remain searchable.
If a source is edited or removed, withdraw invalid evidence and reassess dependent inferences.
Keep independently authored explicit notes and mark missing provenance.

## First release and evaluation

**Build a read-only comparison first.**
The proposed `sky ai:memory:evaluate` command should use isolated stores and recorded model responses by default.
It should work on a fresh checkout without a personal notebook or provider credentials.
Run a chronological sequence of synthetic conversations through today's behavior and the proposal.
For each held-out request, expose only the evidence available before it.
Record what each system would learn, what it would supply to each feature and how the final response differs.
No live memory writes, cleanup, messages or other actions are part of evaluation.

| Test | Required outcome |
| --- | --- |
| Jane teaches the Atlas rule once | A fresh chat and a fresh draft apply it. An unrelated project stays unaffected. |
| A pattern appears across chats | Sky tries an appropriate inference, explains its basis and honors a later exception. |
| A pasted message or an assistant proposes a rule | Neither creates evidence. |
| A long message ends in a correction | The correction survives extraction, resume and retry exactly once. |
| A temporary chat is discarded | No passive trace enters memory. A requested explicit save remains visible. |
| A thread expires while the scheduler is offline | Every automatic reader omits it. |
| A user edits a merge target, or the worker stops halfway | The edit survives and at least one complete copy remains. |
| A forgotten lesson is encountered in historical replay | The old evidence cannot restore it. |

Compare repeated corrections per eligible follow-up, useful lessons recalled, unsupported inferences, irrelevant
inclusions, prompt tokens, latency and model cost.
Count first delivery and later [context additions](../../Chat/document/ContextLog/mod.ts), deduplicating overlapping
records.
Record standing and specialist guidance separately.
Delivery proves exposure.
Judge usefulness from the answer and subsequent user feedback.

Use recorded responses to verify the mechanics and a separate model run to test judgment.
For the latter, compare paired answers without showing reviewers which system produced each one.
Require the safety cases above to pass and fewer repeated corrections without more unsupported guidance before rollout.
Use a separate, bounded historical comparison to calibrate the proposed evidence thresholds.
Offer local inspection without model calls and show the selected scope, provider and estimated cost before model replay.
Keep private examples and evaluation results out of the public repository.

### Rollout

1. Ship the comparison with synthetic cases.
   Fix revision checks, recoverable removal, expiry and delivery accounting before increasing capture.
2. Read existing notes in place.
   Preserve IDs, dates, locks, source links and hand edits.
   Treat unknown origin as unknown.
   Never manufacture evidence from a legacy usage count.
3. Enable learning from newly filed chats and shared selection for chat and voice.
   Provide review and undo before enabling inferred guidance.
4. Connect Ghostwriter, summaries and planning individually.
   Run the relevant cross-feature tests at each step.
5. Enable periodic reflection.
   Offer historical learning in resumable batches after reviewing the comparison.
   Preview changes before applying them and never let older evidence overwrite a newer correction.

Keep passive learning, inferred guidance and historical processing independently switchable.
If extraction fails, continue with verified memories.
If selection fails, complete the task without personalization and report the missing context in details.
Pausing learning leaves the existing notes readable and editable.

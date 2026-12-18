---
created: 2026-11-04
updated: 2026-12-18
status: proposed
---

# Roles and agents

Imagine asking Sky in Slack, “Please have the Atlas press release ready for review by Friday.”
Sky takes responsibility for the deadline, tracks down a missing quote, checks the claims against the launch brief,
keeps the requester informed and brings the finished release to a person for one final review.
At any point that person can open Sky's notebook and see what it has promised, decided and done.

**First prove that one autonomous Sky can own that responsibility across days and restarts.**
Run an ordinary installation in a persistent Linux guest with its own notebook, email address, Slack account and
browser sessions.
Use [one press release in SmolVM](#first-trial-in-smolvm) as the first test.
Keep coordination between agents, changes to notebook ownership and packaging a VM separate from this trial.

## What a role gives an agent

| Concept | Responsibility |
| --- | --- |
| Role | A reusable description of the work, what success means, professional methods and working style. |
| Agent | A running Sky with its own identity, accounts, notebook, history and outstanding commitments. |
| Skill | A method for a particular kind of work, supported by references, examples, tools, and quality standards. |
| Project | A specific outcome, current understanding, activities, decisions, sources and results. The code calls it a workstream. |
| Assignment | The part of a project entrusted to an agent, with its scope, expected contribution and authority. |
| Personality | How the agent collaborates, from a direct critique to an encouraging coaching conversation. |

Press relations is a role.
The Sky answering its mailbox is the agent.
The Atlas release is a project.
Reusing a role should carry over its methods and examples.
The agent keeps its own private history, credentials and permissions.
One agent can handle several releases without losing track of which facts, deadlines and approvals belong to each.

Someone should be able to begin in conversation, before organizing any projects.
For “Act as my COO and help me understand what needs my attention,” Sky could clarify the responsibility, propose a
short, editable Markdown brief and start working with the person.
As ongoing objectives emerge, Sky can suggest projects and carry the relevant context forward.
An organization chart, a roster of agents and a predefined workflow can all wait.

## Let the definition of success guide initiative

A first press relations brief might read like this.

> Prepare releases when asked by the launch team.
> Deliver a reviewable draft by the agreed deadline.
> Support every material claim with a source, confirm quotations with their owners and flag unresolved facts early.
> Keep the requester informed without making them manage the work.
> A person approves the final wording before publication.

The brief can link to skills, examples, critique criteria, audience guidance and lessons from earlier work.
Give Sky room to choose how to meet the outcome.
It may need to interview a contributor for one release and have everything it needs for the next.

| What the person comes to rely on | What Sky initiates |
| --- | --- |
| Respond to explicit requests | Own a requested release through review. Leave unrelated launch chatter alone. |
| Identify worthwhile announcements | Watch agreed sources and suggest a release with evidence, audience and timing. Wait for a decision to proceed. |
| Own press releases for agreed launches | Initiate qualifying releases, coordinate contributors, report progress and bring each final release for one human check. |

Initiative and execution authority can vary independently.
Even a reactive agent can follow through on a request without repeated prompting.
An agent invited to suggest announcements may still lack permission to contact anyone.
Sky can adapt its methods and propose a broader remit based on results.
The person decides when to change expectations or grant new authority.
An editable brief, a message, a successful run or a signed-in browser cannot confer permission to send or publish.

## Capability assessment

Sky already advances [projects](../topics/workstreams/README.md) entrusted to it, and isolated SmolVM agents can now
accept direct Chat/Work assignments.
The main remaining gap is taking responsibility for external work that arrives between conversations (Slack, email,
browser research, and external follow-up) and seeing it through end to end.
This assessment describes the current implementation as of 2026-12-18.

| Capability | Status | What works today | Next step |
| --- | --- | --- | --- |
| Wake independently | Available | The heartbeat runs scheduled work and catches up same-day missed runs. | Catch up after multi-day guest downtime. |
| Maintain its own notebook | Available | SmolVM provisioning creates an isolated guest with persistent `/home/sky/Sky` and `/home/sky/Sky-Data` mounts, persistent VM disk and browser profile, loopback relay, and explicit timezone inheritance. | Keep isolation and multi-root backup/restore verified as external accounts and tools are added. |
| Remember ongoing work | Available | Projects retain objectives, dependencies, and results; direct owner Chat links turns to an assignment and grounds chat and drafts in shared collection excerpts. | Link external Slack and email threads to that history. |
| Decide what to do next | Partial | Reviews select eligible work within a project. | Prioritize commitments across projects and add standing initiative scans. |
| Create its own work | Partial | Projects add activities and decisions linked to Today; direct owner Chat handoffs can create assignments automatically. | Add standing initiative proposals and manage agent goals, standalone daily todos, and reminders. |
| Execute independently | Partial | Reviews prepare and independently verify local drafts using shared collections and the host-metered model relay; Chat supports detached private image generation and edits. | Give scheduled runs notebook search, research, and browser tools. |
| Receive assignments | Partial | Direct owner Chat/Work handoffs accept deduplicated assignments with verbatim briefs. | Accept explicit Slack and email requests once and retain the source conversation. |
| Follow up when blocked | Partial | Sky records waits, resumes on owner reply, detects shared collection changes on waiting assignments, and schedules revisit dates. | Ask external contributors, track their replies, and escalate deadline risks. |
| Communicate externally | Partial | Sky's general `SendPermissions` supports reviewed Gmail, Slack, and Beeper sending plus delegated auto-replies; workstream Slack reports can send to approved destinations, while workstream email reports remain draft-only and agent assignments stay local. | Delegate routine contributor questions and updates in a named thread and verify delivery. |
| Audit actions | Available | Projects record runs, decisions, `me/about.md` role snapshots, artifacts, exact-revision approval digests, and report delivery receipts. | Trace an external request through to publication evidence. |
| Recover after interruption | Partial | Detached jobs, save-before-apply Chat decisions, report delivery reconciliation, and automatic retry of interrupted local assignment drafts survive restarts; non-assignment runs can still require review. | Reconcile uncertain non-report external actions before resuming. |
| Learn from performance | Missing for roles | Writing Voice learns from accepted edits, and scoped chat memory storage exists but is not yet wired to live chat or agents. | Evaluate outcomes across assignments and reuse role lessons. |
| Understand an ongoing role | Partial | New-agent setup seeds `me/about.md` from a role brief; Chat and assignments snapshot and apply that brief when handling owner requests and drafting. | Apply the standing role across scheduled initiative, external intake, cross-project prioritization, and multi-assignment review. |

## What needs to happen

The editable role-brief foundation is in place: new-agent setup seeds `me/about.md` in the agent's notebook, Chat reads
it when evaluating owner requests, and each assignment snapshots the role version that informed it.
Grants stay separate on the host and executor, letting us test one role without moving existing projects or adding an
agent identifier to every notebook record.

### 1. Turn an incoming request into a commitment

*Built:* direct owner requests in [Chat and Work](../../src/lib/agents/docs/README.md#chat-and-work) already create
deduplicated assignments with verbatim briefs and role snapshots.
*Still open:* standing initiative intake, external Slack and email request intake, provider thread/message-ID linkage,
pre-authorized intake rules for external messages, and capture-gap reporting.

[Needs response](../../src/lib/needsResponse/docs/README.md) identifies conversations awaiting a reply.
[Outbox](../../src/lib/outbox/docs/README.md) can identify several requests in one saved conversation and prepare
responses.
Replying “I'll have it ready Friday” leaves the actual release unfinished.

Start with one designated Slack channel and explicit requests from people the owner has named.
Check the request against the brief, find the relevant project or create one, and record the expected result, deadline,
source and next action.

Today a new project needs a separate grant for ongoing work.
Let the owner specify in advance which external work Sky may accept and what it may do on those assignments.
Route exceptions, unclear scope and conflicting deadlines to the owner with the request and the decision needed.

Link the provider's conversation and message identifiers to each distinct request.
Repeated scans should find the same assignment, a correction should update it and a second request in the same thread
should be able to start separate work.
Report gaps in capture so Sky can distinguish a quiet inbox from a disconnected account.
Apply the same rules to email once the Slack flow works.

### 2. Run the agent's day

*Built:* accepted assignments link to Today, the five-minute project scan (`workstreams:scan`) can resume drafting after
restarts, waiting drafts detect shared collection changes, and reviews schedule revisit dates.
*Still open:* a standing agent initiative loop, cross-project prioritization, agent-managed goals, standalone todos and
reminders, and external follow-up or deadline escalation.

Reuse the [service heartbeat](../../src/service/run.ts) and
[Automations](../../src/service/handler/automations/docs/README.md).
Ongoing project responsibility installs a [five-minute scan](../../src/lib/workstreams/setup.ts).
Each project has its own review cadence, selected sources, effort limits and next check.
The [runner](../../src/lib/workstreams/runner.ts) still considers projects in inventory order and normally attempts up
to three per pass; there is still no agent-wide choice about which commitment matters most.

At the start of the day and when relevant evidence changes, review outstanding commitments, deadlines and reminders.
Choose work that advances the role's goals, record why it takes priority and set the next check.
Give Sky its own goals, todos and reminders in the notebook.
When a todo already exists as a project activity, link to it from [the day](../../src/commands/all/day/docs/README.md)
so completing it in either place resolves the same commitment.

If a quote is missing, record who can supply it, when to follow up and when to escalate.
Continue independent work while waiting.
When nothing changed and nothing is due, stay quiet.

### 3. Give scheduled work the tools it needs

*Still open:* scheduled project runs still have no notebook search, research, or browser tool-calling loop, even though
SmolVM guests now install headless Chromium with a persistent private profile and Chat supports private image generation
over the host model relay.

The [project review](../../src/lib/workstreams/ai.ts) returns structured proposals.
Its executor can prepare one local artifact or Outbox communication per review, check a deliverable against success
criteria and resolve individually delegated decisions.
[Chat](../../src/service/handler/chat/docs/README.md) can use a broader set of tools, including the
[browser](../../src/lib/browser/docs/README.md).
The scheduled reviewer has no way to invoke that browser today, even when Chromium is installed in the guest.

Start with a concrete need, such as verifying a release claim against an approved source in the agent's browser.
Reuse the existing tool and return the source, finding and any uncertainty to the assignment.
Before each action, check the current assignment, account, permissions, effort remaining and whether the person paused
or changed the work.
If a login needs help, preserve the session and explain what will unblock the task.

### 4. Coordinate with people and keep an audit trail

*Built:* exact-revision approval hashing (`approvedDigest` invalidating approval when text changes) and authorized Slack
workstream reports are in place.
*Still open:* Outbox drafting and delegated contributor questions from agent assignments (the assignment runner strips
Outbox and delivery tools today), end-to-end external source-to-delivery lineage, and separate publication evidence.

Today a [Slack report](../../src/lib/workstreams/deliveryTransport.ts) can go to an explicitly approved destination.
Across Sky generally, [SendPermissions](../../src/lib/messaging/permissions.ts) now supports reviewed sending for Gmail,
Slack, and Beeper as well as delegated auto-replies for selected Gmail senders and Slack DMs
([Needs response](../../src/lib/needsResponse/docs/README.md), [Writing Voice](../../src/lib/writingVoice/docs/README.md)).
Workstream email reports remain draft-only, however, and agent assignments stay local with no Outbox or external
delivery tools.

Asking a contributor for a quote is a different action from sending a status report.
Start by drafting that request in Outbox.
To reach one final human check, allow a person to delegate routine questions and updates within a named conversation,
under the agent's own identity, with a clear way to revoke that permission.
Keep workstream email reports draft-only and agent assignments local until explicit per-assignment sending grants exist.

Link the original request, goal, todos, source versions, decisions and rationale, draft revisions, approvals and actual
delivery evidence.
The history should show why Sky used a particular date, who confirmed a quote and who received each version.
Tie final approval to the exact release revision.
Changing the text returns it to review.
Record publication separately and only with evidence that it happened.

### 5. Resume safely

*Built:* [detached jobs](../../src/lib/jobs/docs/README.md), save-before-apply persistence for Chat commands, report
delivery receipt reconciliation, and automatic retry of interrupted local assignment drafts are in place.
*Still open:* reconciling uncertain non-report external actions and non-assignment interrupted runs after a guest
reboot.

A guest reboot still kills the worker, and an interrupted non-assignment project attempt can block further scheduled
reviews.
Keep a durable record of the intended action, attempt, observed result and next step.
On restart, resume safe reads and local preparation, reconcile external actions against provider evidence and surface
ambiguous outcomes before another attempt.
If a message was sent just before the crash, the next run should find the receipt or request review.
It must never send a second copy on the strength of a timeout.

### 6. Learn from feedback and results

*Still open for roles:* [Writing Voice](../../src/lib/writingVoice/docs/README.md) learns from edits when writing in the
owner's name, and scoped [Chat memory](../../src/_shared-ts/models/Memory/docs/README.md) storage exists, but memory is
not yet wired to live chat or agents and there is no cross-assignment evaluation or lesson-reuse loop.

After each release, compare the result with the brief.
Was it ready on time?
Which claims needed correction?
Who had to chase whom?
If two releases stalled on quotations, Sky could ask for quotes earlier next time and check whether that helped.
Record the evidence, the scope of the lesson and the outcome of trying it.
Let the person inspect, correct or retire a lesson.

Keep launch facts and decisions with their project.
An edit to tone, a factual correction and a release that reaches its intended audience teach different things.
Keep the agent's conversational style separate from the voice of whoever signs the work.

When Sky proposes taking more initiative, show specific examples of good judgment, missed opportunities and unwanted
interruptions so the person can weigh the tradeoff.

## First trial in SmolVM

The guest infrastructure is built in [Agent setup](../../src/lib/agents/docs/README.md): SmolVM provisioning isolates
each guest with `--block-private`, persistent `/home/sky/Sky` and `/home/sky/Sky-Data` mounts, a persistent VM disk with
headless Chromium, `supervisord`, a loopback-only relay, and explicit timezone inheritance.
New-agent setup seeds a press relations brief in `me/about.md`, and the host provides metered
[model sharing](../../src/lib/agents/docs/README.md#sharing-model-access) (or independent SmolVM credential bindings),
shared [Collections](../../src/service/handler/collections/docs/README.md), and direct
[Chat and Work](../../src/lib/agents/docs/README.md#chat-and-work) assignments.
Use [headless Sky on Linux](../INSTALL.md#headless-linux) and dedicated test accounts inside the guest before adding
Slack intake or delivery.
Check that an ordinary question stays in Chat, a request for a draft appears in Work, and the guest cannot reach the
owner's services, browser sessions, or other agents' directories.

Keep the guest's notebook path stable and preserve [project state](../../src/lib/workstreams/storagePaths.ts).
Sky stores project records, run history and the project automation outside the notebook, keyed by its path.
A copy of the notebook alone cannot restore the agent.
A new installation needs its own grants.

Check 1 is code-ready today, and Check 4 is partially code-ready (exact-revision approval hashing is built; send
interruption and revocation exist for workstream reports, not yet for agent assignment delivery).
Checks 2, 3, and 5 still wait on Slack/email intake, delegated thread Q&A, and cross-assignment learning.

1. **Establish a baseline.** Give Sky one active project, a selected launch brief, a drafting activity assigned to
   Sky and ongoing responsibility.
   Close the chat.
   Check whether the scheduled runner produces a sourced draft, identifies a missing fact and revisits the work when the
   brief or shared collection changes.
2. **Remove manual setup for each release.** Send one explicit request alongside unrelated chatter.
   Repeat the capture.
   Expect one assignment, a deadline, a next action and no work on the unrelated messages.
3. **Exercise follow-through.** Omit a quote and preauthorize routine questions in the test thread.
   Restart the guest while Sky waits.
   Supply the quote later in the same thread.
   Expect one question, one updated assignment, a revised draft and a progress update.
4. **Check the human decision.** Bring the finished release and its sources to the reviewer.
   Change a claim after approval and verify that the old approval cannot authorize the revised text.
   Also interrupt a send and revoke permission while work is pending.
   Check for duplicate or unauthorized messages.
5. **Repeat with another release.** Apply relevant feedback, keep facts from the two launches separate and compare
   the number of reminders, corrections and interventions the person had to supply.

For a routine request, Sky should deliver an accurate release on time for one final human review, without reminders
from the owner.
The owner should be able to trace every commitment and external action.
Escalating a genuine conflict early is a successful outcome too.
The existing [project integration tests](../topics/workstreams/README.md#implementation-and-responsibilities) exercise
parts of this flow with synthetic data.
The full unattended trial with live providers remains to be run.

## How this extends to other roles

| Role | Example responsibility |
| --- | --- |
| GTM specialist | Develop positioning, identify audiences, and plan and assess launch experiments. |
| COO | Coordinate execution, identify bottlenecks, and track commitments across projects. |
| Brand director | Develop positioning and voice, maintain a content practice, and coach the person's judgment. |

The same GTM specialist could advise on one launch and run agreed experiments for another.
A COO could identify conflicting deadlines and missing ownership across both.
Keep each contribution and decision with the assignment that requested it.

A brand director could interview the person, develop an idea for a specific audience and medium, critique a draft,
coordinate a recording, publish under explicit authority and measure the result.
Each step needs its own capability and evidence.
A script, a finished video and a published post are three distinct results.
For coaching, judge success by the person's growing ability to make those choices independently too.

## Open questions

- Which requests should the agent accept immediately, and when does an ambiguous request merit a question?
- How should the owner review the agent's day, change its priorities or pause it from conversation and Projects?
- Which lessons belong to the role, the person, a business context or a single assignment?
- What evidence would justify asking the person to expand or narrow the role?
- If several agents eventually contribute to one project, who owns the outcome and what can each see?

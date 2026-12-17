---
created: 2026-11-04
updated: 2026-12-17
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
Defer managing multiple agents, changing notebook ownership and packaging a VM until we know what one agent needs.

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

Sky already advances [projects](../topics/workstreams/README.md) entrusted to it.
The main gap is taking responsibility for work that arrives between conversations and seeing it through.
This assessment describes the current implementation as of 2026-12-13.

| Capability | Status | What works today | Next step |
| --- | --- | --- | --- |
| Wake independently | Available | The heartbeat runs scheduled work. | Check for missed work after downtime. |
| Maintain its own notebook | Available | Each installation has its own notebook and settings. | Preserve the notebook, its data and the agent's private sessions across restarts. |
| Remember ongoing work | Available | Projects retain objectives, dependencies and results. | Link incoming requests and replies to that history. |
| Decide what to do next | Partial | Reviews select eligible work within a project. | Prioritize commitments across projects. |
| Create its own work | Partial | Sky can add activities and decisions. Today can link to them. | Manage goals, daily todos and reminders. |
| Execute independently | Partial | Reviews can prepare and verify local deliverables. | Use notebook, research and browser tools across runs. |
| Receive assignments | Partial | Sky can identify requests and draft replies. | Take ownership once and retain the source conversation. |
| Follow up when blocked | Partial | Sky can record a wait, schedule a check and notice changes. | Ask, track responses and escalate deadline risks. |
| Communicate externally | Partial | Sky can send authorized Slack reports. Ordinary messages need review. Gmail is draft-only. | Delegate routine coordination and verify delivery. |
| Audit actions | Available | Projects record runs, decisions, artifacts and delivery evidence. | Trace the whole request through to its outcome. |
| Recover after interruption | Partial | Records survive restarts. Interrupted runs can require review. | Reconcile uncertain actions before resuming. |
| Learn from performance | Missing for roles | Writing Voice learns from accepted edits. | Evaluate outcomes across assignments and reuse lessons. |
| Understand an ongoing role | Missing | Responsibility is granted per project. | Apply a standing definition of success to new and existing work. |

## What needs to happen

Start with a single editable role brief in the agent's notebook.
Read it when assessing new requests, planning the day and reviewing project results.
Record which version informed each decision so a later edit leaves past commitments understandable.
Keep the person's grants separate and enforce them in the executor.
This lets us test one role without moving existing projects or adding an agent identifier to every notebook record.

### 1. Turn an incoming request into a commitment

[Needs response](../../src/lib/needsResponse/docs/README.md) identifies conversations awaiting a reply.
[Outbox](../../src/lib/outbox/docs/README.md) can identify several requests in one saved conversation and prepare
responses.
Replying “I'll have it ready Friday” leaves the actual release unfinished.

Start with one designated Slack channel and explicit requests from people the owner has named.
Check the request against the brief, find the relevant project or create one, and record the expected result, deadline,
source and next action.

Today a new project needs a separate grant for ongoing work.
Let the owner specify in advance which work Sky may accept and what it may do on those assignments.
Route exceptions, unclear scope and conflicting deadlines to the owner with the request and the decision needed.

Link the provider's conversation and message identifiers to each distinct request.
Repeated scans should find the same assignment, a correction should update it and a second request in the same thread
should be able to start separate work.
Report gaps in capture so Sky can distinguish a quiet inbox from a disconnected account.
Apply the same rules to email once the Slack flow works.

### 2. Run the agent's day

Reuse the [service heartbeat](../../src/service/run.ts) and
[Automations](../../src/service/handler/automations/docs/README.md).
Ongoing project responsibility installs a [five-minute scan](../../src/lib/workstreams/setup.ts).
Each project has its own review cadence, selected sources, effort limits and next check.
The [runner](../../src/lib/workstreams/runner.ts) considers projects in inventory order and normally attempts up to
three per pass.
There is no agent-wide choice about which commitment matters most.

At the start of the day and when relevant evidence changes, review outstanding commitments, deadlines and reminders.
Choose work that advances the role's goals, record why it takes priority and set the next check.
Give Sky its own goals, todos and reminders in the notebook.
When a todo already exists as a project activity, link to it from [the day](../../src/commands/all/day/docs/README.md)
so completing it in either place resolves the same commitment.

If a quote is missing, record who can supply it, when to follow up and when to escalate.
Continue independent work while waiting.
When nothing changed and nothing is due, stay quiet.

### 3. Give scheduled work the tools it needs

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

Today a [Slack report](../../src/lib/workstreams/deliveryTransport.ts) can go to an explicitly approved destination.
Asking a contributor for a quote is a different action.
Start by drafting that request in Outbox.
To reach one final human check, allow a person to delegate routine questions and updates within a named conversation,
under the agent's own identity, with a clear way to revoke that permission.
Keep email draft-only under the current Gmail policy.

Link the original request, goal, todos, source versions, decisions and rationale, draft revisions, approvals and actual
delivery evidence.
The history should show why Sky used a particular date, who confirmed a quote and who received each version.
Tie final approval to the exact release revision.
Changing the text returns it to review.
Record publication separately and only with evidence that it happened.

### 5. Resume safely

[Detached jobs](../../src/lib/jobs/docs/README.md) can outlive a service restart.
A guest reboot kills the worker, and an interrupted project attempt can block further scheduled reviews.
Keep a durable record of the intended action, attempt, observed result and next step.
On restart, resume safe reads and local preparation, reconcile external actions against provider evidence and surface
ambiguous outcomes before another attempt.
If a message was sent just before the crash, the next run should find the receipt or request review.
It must never send a second copy on the strength of a timeout.

### 6. Learn from feedback and results

After each release, compare the result with the brief.
Was it ready on time? Which claims needed correction? Who had to chase whom?
If two releases stalled on quotations, Sky could ask for quotes earlier next time and check whether that helped.
Record the evidence, the scope of the lesson and the outcome of trying it.
Let the person inspect, correct or retire a lesson.

Keep launch facts and decisions with their project.
[Chat memory](../../src/_shared-ts/models/Memory/docs/README.md) already holds preferences the person has taught Sky.
[Writing Voice](../../src/lib/writingVoice/docs/README.md) learns from edits when writing in that person's name.
An edit to tone, a factual correction and a release that reaches its intended audience teach different things.
Keep the agent's conversational style separate from the voice of whoever signs the work.

When Sky proposes taking more initiative, show specific examples of good judgment, missed opportunities and unwanted
interruptions so the person can weigh the tradeoff.

## First trial in SmolVM

Use a development checkout of [headless Sky on Linux](../INSTALL.md#headless-linux).
Choose the notebook timezone explicitly so deadlines and day rollover agree.
Run the service under supervision, use a persistent headless Chromium profile and give Sky dedicated test accounts.
Expose the web app to the owner through a loopback-only connection.
Verify the guest can reach only the directories explicitly shared with that agent.
Keep the owner's services, browser sessions and other agents' directories out of reach.

The trial can run entirely inside the guest.
For a host-managed installation, `agentRoots(key)` resolves the agent's [three directories](../nbfs.md#agent-directories).
Give the guest read/write access to just its notebook and data directories.
Keep the VM disk and runtime in the agent's machine-local directory, outside synchronized storage.
The guest runs an ordinary Sky with its own `~/.sky/`, browser profile and accounts.
The path helper creates no VM, mounts or permissions.

Keep the guest's notebook path stable and preserve [project state](../../src/lib/workstreams/storagePaths.ts).
Sky stores project records, run history and the project automation outside the notebook, keyed by its path.
A copy of the notebook alone cannot restore the agent.
A new installation needs its own grants.

The first check uses existing project functionality.
The remaining checks are acceptance tests for the proposed work.

1. **Establish a baseline.** Give Sky one active project, a selected launch brief, a drafting activity assigned to
   Sky and ongoing responsibility. Close the chat. Check whether the scheduled runner produces a sourced draft,
   identifies a missing fact and revisits the work when the brief changes.
2. **Remove manual setup for each release.** Send one explicit request alongside unrelated chatter.
   Repeat the capture. Expect one assignment, a deadline, a next action and no work on the unrelated messages.
3. **Exercise follow-through.** Omit a quote and preauthorize routine questions in the test thread.
   Restart the guest while Sky waits. Supply the quote later in the same thread.
   Expect one question, one updated assignment, a revised draft and a progress update.
4. **Check the human decision.** Bring the finished release and its sources to the reviewer.
   Change a claim after approval and verify that the old approval cannot authorize the revised text.
   Also interrupt a send and revoke permission while work is pending. Check for duplicate or unauthorized messages.
5. **Repeat with another release.** Apply relevant feedback, keep facts from the two launches separate and compare
   the number of reminders, corrections and interventions the person had to supply.

For a routine request, Sky should deliver an accurate release on time for one final human review, without reminders
from the owner. The owner should be able to trace every commitment and external action.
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

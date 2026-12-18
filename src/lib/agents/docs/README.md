---
created: 2026-12-17
updated: 2026-12-17
---

# Agent setup

Open **Agents → New agent** on a host with SmolVM available on the service's PATH or in `~/.local/bin`.
Sky uses the SmolVM 1.41.1 CLI with private network blocking and a separate state directory per agent.
The first installation downloads Ubuntu, a fresh public Sky checkout, its pinned Bun and headless Chromium.
The guest uses the host notebook's timezone, falling back to the host system timezone and then UTC.

The starting brief seeds `me/about.md` in a new notebook.
The host keeps the original brief so the owner can see exactly what they provided.
Subsequent edits in the guest's **Settings → About me** belong to that Sky.
The brief describes the role and success criteria. It grants no credentials and enforces no action policy.
Configure dedicated accounts inside the guest before trying the [press release workflow](../../../../docs/todo/roles-and-agents.md#first-trial-in-smolvm).

## Agent mode

The optional `agent` object in the installation's `~/.sky/config.jsonc` identifies the notebook in the sidebar and
the phone's More menu. It is independent of headless operation, update settings and permission to act.
Only the name and role are required.

```json
{
  "agent": { "name": "Atlas", "role": "Press relations" }
}
```

On setup and subsequent starts the host supplies those two fields from the registration and copies its optional
`portrait.png` to the guest's own `~/.sky/portrait.png`.
The guest renders its local copy or the agent's initial. It never needs access to the host's registration directory.
Click the identity to open **About me**. The Sky wordmark still opens **About Sky**.

## Chat and work

Both installations need agent chat support.
Configure the agent's **Balanced** model in its own notebook, then open the agent in the owner's **Agents** page.
**Chat** opens a direct conversation with that agent.
Ask for advice, or ask for a private draft and paste the facts, sources and any deadline into the message.
**Work** lists the assignments and their status. Open one to inspect its brief, answer a question or review a draft.

The owner initiates each exchange.
The host checks the saved VM mappings and the recipient's identity before forwarding a message on its loopback port.
The shared chat editor sends text and an optional reference to the specific version under discussion.
The owner’s chat session and tools stay out of the exchange.
Guest prose is inert text. Embedded links and image markup cannot trigger requests on the owner’s machine.

The guest keeps one conversation in `agent-chat.json` beside its project state.
Its model sees the role, recent messages and the work being discussed.
Ordinary replies stay in the conversation.
For a new draft, the guest copies the relevant owner messages verbatim into the brief.
For a revision it applies the owner's exact feedback to the referenced project and checks the version again.
The guest records the command before applying it so a retry can reuse the same request ID and decision.
Chat can only initiate private drafting or supply feedback.
Only explicit controls can approve, cancel or retry work.

The assignment protocol owns the commitment.
The guest snapshots its current `me/about.md` and creates a [project](../../../../docs/topics/workstreams/README.md)
with one assigned activity linked to Today.
The project stores the grant, progress, draft versions and decisions.
The first run uses the same lock and effort limits as the scheduled scan, which can resume drafting after a restart.
Closing the chat leaves accepted work running.

An independent check can return a draft for revision.
Questions and drafts appear in Chat and Work. Answering a question or requesting changes resumes the same project.
Approval records the exact draft content hash and closes the project. A later edit needs fresh review.
Approval never authorizes sending or publication. This runner has no delivery or Outbox tools.

## Ownership and recovery

The normalized name reserves [three directories](../../../../docs/nbfs.md#agent-directories) under a creation lock.
Only the agent's notebook and data directories are mounted read/write at `/home/sky/Sky` and `/home/sky/Sky-Data`.
The guest has public internet access with `--block-private` and no host SSH agent, browser profile or home directory.
Its service uses loopback inside the VM. A supervised relay forwards the web app to one loopback port on the host.
Opening the notebook requires a browser on that host.

The machine-local directory holds the registration, [background job](../../jobs/docs/README.md), installation progress
and SmolVM state. The VM disk holds the guest's settings and browser sessions.
Every machine is named `sky-agent` within its own state directory.
To inspect an agent named Atlas, run the following on the host.

```sh
smolvm --state-dir "$HOME/.sky/agents/atlas/vm" machine ls
```

Retries skip completed installation steps.
Starting the VM again launches its installed supervisor.
Sky checks the saved port and both folder mappings before restarting a machine.
The host checks the guest's `/health` endpoint before offering **Open notebook**.
Stopping an agent preserves its files and disk. Keep all three roots when moving an installation.

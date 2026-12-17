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

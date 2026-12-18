---
created: 2026-07-28
updated: 2026-12-18
---

# Installing Sky

> **Installing for someone else?** Check `uname` first.
> On Linux, follow [Headless Linux](#headless-linux).
> On macOS, follow the numbered steps in order and verify each one.
> Step 2 on a fresh Mac may require the person to accept a system dialog.
> Never overwrite an existing `~/.sky/config.jsonc` or notebook directory without asking.

Sky is **not published to npm**. There is no `npm i -g sky`. It runs from a git clone on
[Bun](https://bun.sh), and `bin/sky` is a shell launcher you put on your `PATH`. This is
deliberate: Sky reads and writes your entire notebook, and you should be able to read every
line of what does that.

## Headless Linux

To provision a separate Sky from an existing installation, install SmolVM on the host and open **Agents → New agent**.
[Agent setup](../src/lib/agents/docs/README.md) covers the private workspace and its lifecycle.

For manual installation, use a dedicated Linux user or VM to give Sky its own notebook, accounts and settings.
The CLI, web app, file watcher and scheduled commands run without a desktop session.
Commands that depend on Apple apps, Mac idle detection or interactive editing still need a desktop.

For an isolated test in SmolVM, open a guest shell without sharing the host's home directory.
Install a full Git checkout inside the guest so the updater can compare the guest's own history.

On Ubuntu 24.04, install the runtime and use a separate directory for the code.
If you already have the source, use that checkout in place of the clone.

```bash
sudo apt-get update
sudo apt-get install -y curl git unzip
curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4"
export PATH="$HOME/.bun/bin:$HOME/sky-app/bin:$PATH"
if [ ! -d ~/sky-app ]; then git clone https://github.com/skywrite/sky.git ~/sky-app; fi
cd ~/sky-app
test "$(bun --version)" = "$(cat .bun-version)" || exit 1
(cd src && bun install --frozen-lockfile)
bun install --frozen-lockfile
```

Keep the `PATH` line in your shell profile for future sessions.
For a new notebook, choose the timezone whose midnight should start the next day.
Use a different port from any Sky already running on the Mac.

```bash
sky init --headless --timezone America/Chicago --port 10000
sky services sky-service --load
sky services
sky util:now
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:10000/clock/_api/now
```

The service should show as running, and the two clocks should agree.
Open [Today](http://127.0.0.1:10000/) through a forwarded port or an SSH tunnel.
Sky listens on loopback.
Without a systemd user session, run `~/sky-app/bin/sky-service` in the foreground in place of the two service commands.

- Omitting `--timezone` follows the Linux system timezone, which may be UTC even on a local VM.
  Use `--timezone UTC` to pin UTC. The default port is 9999.
  Each day starts at local midnight without waiting for user activity.
  After downtime, Sky starts the current day and leaves skipped dates alone.
- `sky init --headless` skips prompts and refuses to replace an existing configuration.
  To use an existing notebook, set `"headless": true` and optionally `"timezone": "America/Chicago"`
  in `~/.sky/config.jsonc`. Keep any custom `commands.day.start` list compatible with the guest.
  Run `sky services sky-service --load` to install a missing user unit.
- To start at boot and continue after logout, enable lingering with `sudo loginctl enable-linger "$USER"`.
  The VM must be running for scheduled commands to execute.
  Use `sky services sky-service --restart` after config changes.
  Run `sky services sky-service --unload` to stop and disable the service.
- View logs with `journalctl --user -u sky-service`.
  If the guest restricts access to its journal, use
  `sudo journalctl _SYSTEMD_USER_UNIT=sky-service.service _UID="$(id -u)"`.
- For AI features, put the relevant provider keys in the guest's private `src/.env` as described in
  [step 6](#6-prepare-the-ai-connections). Both launchers read it.
  Keep account credentials and browser profiles separate from your personal notebook.
- For browser tasks, run `bunx --no-install playwright install --with-deps chromium` from `src/`.
  Sky uses a persistent profile. Keep the Chromium sandbox enabled.
  If Ubuntu restricts user namespaces, grant access to the Playwright Chromium executable
  as shown in the [browser CI job](../.github/workflows/tests.yml).

## macOS

Budget about five minutes — plus the Command Line Tools download in step 2 if the Mac has
never had them, which is the one slow part.

## Before you start

| Requirement | Why | Check |
|---|---|---|
| macOS | Desktop integrations and launchd | `uname` → `Darwin` |
| [Bun](https://bun.sh) 1.4.4 (pinned) | Runtime, package manager, test runner | `bun --version` → `1.4.4` |
| git | Cloning and updating the repo | step 2 — on a fresh Mac, do not run `git` blind |
| API keys for AI features | Chat, drafting, journal questions, and summaries | see steps 6 and 9 |

Individual features need extra tools — ffmpeg for audio conversion, `agent-slack` for
Slack, `device-location` for location, and a handful of others. None are needed to
install or to start journaling. [Dependencies](dependencies.md) lists what each one
unlocks and what happens without it.

---

## 1. Install Bun

Sky's exact tested/default Bun version is **1.4.4**.
The root [`.bun-version`](../.bun-version) pins the runtime, and the root
[`package.json`](../package.json) mirrors it with `"packageManager": "bun@1.4.4"`.
CI reads `.bun-version`; local installs should use the same version.
These declarations do not switch the installed runtime: Sky's launchers use `bun` on `PATH`.
Version bumps must keep both declarations and these install instructions in sync, after comparing startup performance
against the current pin.

```bash
curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4"
```

Restart your shell, then verify:

```bash
bun --version
```

**Must print** `1.4.4`, matching the repository pin.
Sky's date layer uses the standard `Temporal` API, which Bun ships enabled from 1.4.
If `bun: command not found`, add `~/.bun/bin` to your `PATH` and re-check.

## 2. Install git

Sky is cloned and updated with git, so it has to exist before the next step. What
"install git" means depends on the machine.

**macOS.** Every Mac ships a `/usr/bin/git`, but it is a stub until Apple's **Command Line
Tools** are installed. Until then *any* git command — `git --version` included — does not
run git. It opens a system dialog on the person's screen ("The 'git' command requires the
command line developer tools. Would you like to install the tools now?"), prints this to
stderr, and exits 1:

```
xcode-select: note: No developer tools were found, requesting install.
Choose an option in the dialog to download the command line developer tools.
```

An agent cannot see or click that dialog. So check for the tools without triggering it:

```bash
xcode-select -p
```

- Prints a path (`/Library/Developer/CommandLineTools`, or an `Xcode.app/…/Developer`
  path): the tools are installed. Skip to **Verify**.
- Prints `xcode-select: error: unable to get active developer directory` (exit 2): not
  installed. Continue.

Start the install:

```bash
xcode-select --install
```

This returns immediately with `xcode-select: note: install requested for command line
developer tools`. The actual work happens in the dialog it opened. **Agent: stop here and
tell the person, in these words or close to them:**

> A macOS dialog has opened asking to install the command line developer tools. Click
> **Install** (not "Get Xcode" — full Xcode is many gigabytes and unnecessary), accept the
> license, and let it finish. The download is around a gigabyte and usually takes five to
> twenty minutes. Tell me when it says the software was installed.

Then wait for the person's word. Do not try to work around the dialog — Homebrew needs the
same tools, so there is no other route — and do not run any `git` command while it is
open, since each one opens another dialog. Do not block in a `sleep` loop either; long
sleeps time out in most agent shells. When the person says it finished, re-run
`xcode-select -p` and expect a path.

If `xcode-select --install` instead prints `Can't install the software because it is not
currently available from the Software Update server`, Apple is not serving the tools for
this macOS version. The person signs in at <https://developer.apple.com/download/all/>,
downloads "Command Line Tools for Xcode" matching their macOS, and runs the `.pkg`. Then
re-run `xcode-select -p`.

**Verify:**

```bash
git --version
```

**Must print** `git version 2.` followed by a version — on macOS it looks like
`git version 2.50.1 (Apple Git-155)`. If it prints the `xcode-select: note:` text instead,
the tools are not installed yet: the dialog is still open or the install has not finished.
Do not proceed.

## 3. Clone the repo

Any location works — Sky finds its own code directory from the launcher's real path, so
you are not locked to a particular folder. This guide uses `~/sky-app`.

> **Do not clone to `~/sky`.** macOS filesystems are case-insensitive by default, so
> `~/sky` is the same folder as `~/Sky` — the default notebook directory offered in
> step 7 — and `sky init` would create your notebook inside the clone.

```bash
git clone https://github.com/skywrite/sky.git ~/sky-app
cd ~/sky-app
```

**Verify:**

```bash
ls bin/sky src/package.json
```

**Must print** both paths with no error.

## 4. Install dependencies — twice

There are two independent installs, and the one that matters is `src/`. Installing only at
the repo root does **not** install the app; the root is a thin workspace with no
third-party dependencies.

```bash
cd ~/sky-app/src && bun install --frozen-lockfile
cd ~/sky-app     && bun install --frozen-lockfile
```

`--frozen-lockfile` installs exactly what `bun.lock` pins and fails rather than rewriting
it. It still installs missing packages, so it is also the right command after a partial
sync or a machine move.

**Verify:**

```bash
ls ~/sky-app/src/node_modules/ai ~/sky-app/src/node_modules/graphql-yoga
```

**Must print** both paths with no error.

## 5. Put `sky` on your PATH

Symlink the launcher. Do not copy it — it locates the repo by resolving its own symlink,
so a copy elsewhere breaks.

```bash
mkdir -p ~/.local/bin
ln -sf ~/sky-app/bin/sky ~/.local/bin/sky
```

If `~/.local/bin` is not already on your `PATH`, add it (zsh shown):

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
```

**Verify:**

```bash
sky test:hello
```

**Must print** `Hello from the task runner!`. If you get `bun could not be found`, revisit
step 1. If you get `command not found: sky`, your `PATH` change did not take effect.

## 6. Prepare the AI connections

Both launchers load `src/.env`.
Create it from the template if it doesn't already exist.

```bash
cp -n ~/sky-app/src/.env.example ~/sky-app/src/.env
```

**Verify** that the file exists without printing its contents.

```bash
test -f ~/sky-app/src/.env && echo "Ready"
```

**Must print** `Ready`.
You can add your keys in **Settings → Connections** after opening the app in step 9.
Sky stores those keys in the macOS Keychain.
If you prefer to configure them here, fill in `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` in `src/.env`.
Sky uses those values when it has no Keychain entry for that provider.

> **Agents:** never write a real key you were not explicitly given, and never echo the
> contents of `.env` back into a transcript or commit it. `src/.env` is gitignored — keep
> it that way.

## 7. Initialize the notebook

```bash
sky init
```

This is interactive. It asks three questions and defaults are fine for all of them:

| Prompt | Default | What it sets |
|---|---|---|
| Where should Sky store your notebook? | `~/Sky` | `dir` — your markdown lives here |
| Where should Sky store data files? | `~/Sky-Data` | `userDataDir` — attachments, files and saved application state |
| Preferred editor? | `code` | `editor` — what opens files after they're created |

If you choose a custom notebook folder, interactive setup suggests the same path with `-Data` appended.
Back up those two folders together.
Keep `~/.sky/` local to this machine for settings, browser profiles, process locks and upgrades.
See [storage roots](nbfs.md#storage-roots) for details.

On macOS, setup creates the notebook directory skeleton, writes `~/.sky/config.jsonc`, installs the
launchd service templates to `~/Library/LaunchAgents`, and builds the command manifest.

If `~/.sky/config.jsonc` already exists it asks before overwriting, and preserves your `commands.dirs`,
`commands.day.start`, and `slack.workspace` settings if you say yes.

**Verify:**

```bash
cat ~/.sky/config.jsonc
ls ~/Sky
```

**Must print** a JSONC config, and a directory listing containing `time`, `journal`,
`people`, `projects`, `goals`.

## 8. Start your first day

New installations start with the built-in recurring task update.
Older configurations may try to run `prices:all:fetch` or `util:weather` without the required tools or location.
If these prevent startup, use the following list in `~/.sky/config.jsonc`.

```jsonc
"commands": {
  "day": { "start": ["day:sr:update"] }
}
```

Add this property inside the top-level object, with a comma between properties.
If `commands` already exists, add `day` inside it and preserve the other settings.
Keep any existing custom startup list.

Start the day with recurring tasks, scheduled items, and reminders.
Skip the optional location lookup on this first run.

```bash
sky day:start --skip-location
```

**Verify** that Sky recorded a start time in the new notebook.
Substitute your notebook directory if you changed it in step 7.

```bash
find ~/Sky/time -name day.md -exec grep -H -E '^started: +[0-9]' {} + | sort | tail -1
```

**Must show** today's `day.md` and its `started` time.
You can also open it in your editor with `sky day:open`.

## 9. Open Sky in your browser

The local service runs the web app, watches your notebook for changes, and indexes it for search and chat.
`sky init` installed the launchd configuration.
Load and start the service.

```bash
sky services sky-service --load
sky services sky-service --start
```

**Verify:**

```bash
sky services
```

**Must show** `sky-service` as loaded and running.
Open [Today](http://127.0.0.1:9999/) on this Mac.
If you set a custom `server.port` in your config, use that port instead.
The first request builds the web app and may take a few seconds.

```bash
open http://127.0.0.1:9999/
```

**Verify** that Today shows the date and an **Add a to-do** action.
For AI features, open **More → Settings → Connections** and add any keys you skipped in step 6.
The default chat model uses OpenAI and the default writing and reasoning models use Anthropic.
Review the assignments in **Settings → AI → Models** if you use a different provider.

Try [your first task in Sky](../README.md#getting-started).

### Managing the service

Logs land in `/tmp/sky-service/` with a timestamped file per session.

```bash
tail -f "/tmp/sky-service/$(ls -t /tmp/sky-service/*.stdout.log | head -1 | xargs basename)"
```

Management verbs: `--start`, `--stop`, `--restart`, `--load`, `--unload`, `--reload`.

> Do **not** symlink `services/local.sky-service.plist` into `~/Library/LaunchAgents`. The
> file in the repo is a template with `{{HOME}}`-style placeholders; launchd silently
> refuses it and you get `loaded: false` with no logs. The installed plist must be the
> rendered copy `sky init` writes.

## Optional: the VS Code extension

Entity completions for people, projects, orgs, places and tags; day-file gutter handlers
for todos, reminders and checkboxes; and AI summarize commands. It runs unbundled straight
from TypeScript, so there is no build step.

```bash
ln -s ~/sky-app/extensions/vscode ~/.vscode/extensions/sky-ext
cd ~/sky-app/extensions/vscode && npm install
```

Then **fully restart** VS Code — a window reload is not enough, because the extension
scanner only reads the folder at startup. Details and troubleshooting in
[`extensions/vscode/README.md`](../extensions/vscode/README.md).

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `command not found: sky` | `~/.local/bin` not on `PATH` | Re-do step 5, open a new shell |
| `bun could not be found. Exiting.` | Bun missing or not on `PATH` | Step 1; check `~/.bun/bin` is on `PATH` |
| Any `git` command prints `xcode-select: note: No developer tools were found` and a dialog appears | Apple's Command Line Tools are not installed | Step 2: click **Install** in the dialog, wait for it to finish, re-run `git --version` |
| `Can't install the software because it is not currently available from the Software Update server` | Apple is not serving the tools for this macOS | Step 2: manual download from developer.apple.com |
| `Cannot find module 'ai'` / missing deps at runtime | Only the root install ran | `cd ~/sky-app/src && bun install --frozen-lockfile` |
| A command isn't found but the file exists | Stale command manifest | `sky cli:commands --rebuild` |
| `sky` runs but writes to the wrong folder | `SKY_DIR` env var overriding config | `echo $SKY_DIR` — unset it, or fix `dir` in the config |
| Service shows `loaded: false`, no logs | An un-rendered plist got installed | `sky init` again, or re-render; never symlink the template |
| AI commands fail with an auth error | Missing or rejected provider key | Check Settings → Connections or the fallback key in `src/.env` |

## Updating

Click the Sky icon to compare your checkout with `origin/main` and choose automatic update permissions.
You can also check and preview the changes from a terminal.

```bash
sky upgrade:check
sky upgrade:plan
```

The [upgrade guide](upgrade.md) covers first-time setup, execution, recovery and updating without the service.
Choose overnight updates for a personal Mac and updates between assignments for a dedicated headless installation.
Each notebook has its own verification history.

## Uninstalling

```bash
sky services sky-service --stop && sky services sky-service --unload
rm ~/Library/LaunchAgents/local.sky-service.plist
rm ~/.local/bin/sky
```

These commands leave your notebook (`~/Sky`), data (`~/Sky-Data`) and local settings (`~/.sky`) intact.
Review `~/.sky` for saved sessions and recovery files and `~/sky-app` for local changes.
Move those folders to the Trash only if you no longer need their contents.

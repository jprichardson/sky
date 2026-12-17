#!/usr/bin/env bash
# Executed inside the agent's Ubuntu image. The identity step also receives the display name and role as JSON.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export HOME=/home/sky
export PATH="$HOME/.bun/bin:$HOME/sky-app/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"
export TZ="$2"
app="$HOME/sky-app"
as_sky() {
  runuser -u sky -- env HOME="$HOME" PATH="$PATH" TZ="$TZ" "$@"
}
case "$1" in
  system)
    test -d "$HOME/Sky"
    test -d "$HOME/Sky-Data"
    if ! id sky >/dev/null 2>&1; then
      uid=$(stat -c %u "$HOME/Sky")
      if [ "$uid" = 0 ]; then
        useradd --no-create-home --shell /bin/bash sky
      else
        useradd --no-create-home --non-unique --uid "$uid" --shell /bin/bash sky
      fi
    fi
    chown sky:sky "$HOME"
    as_sky test -w "$HOME/Sky"
    as_sky test -w "$HOME/Sky-Data"
    apt-get -qq -o Acquire::Retries=3 update
    apt-get -qy -o Acquire::Retries=3 install --no-install-recommends ca-certificates curl git unzip socat supervisor tzdata
    ;;
  sky)
    if [ ! -d "$app/.git" ]; then
      as_sky git clone -q https://github.com/skywrite/sky.git "$app"
    fi
    cd "$app"
    pin=$(cat .bun-version)
    if [ "$(as_sky bun --version 2>/dev/null || true)" != "$pin" ]; then
      case "$(uname -m)" in
        aarch64) arch=aarch64 ;;
        x86_64) arch=x64 ;;
        *) echo "Unsupported Bun architecture" >&2; exit 1 ;;
      esac
      as_sky mkdir -p "$HOME/.bun/bin"
      as_sky curl -fsSL --retry 3 "https://github.com/oven-sh/bun/releases/download/bun-v$pin/bun-linux-$arch.zip" -o "$HOME/.bun/bun.zip"
      as_sky unzip -oqj "$HOME/.bun/bun.zip" "bun-linux-$arch/bun" -d "$HOME/.bun/bin"
    fi
    test "$(as_sky bun --version)" = "$pin"
    (cd src && as_sky bun install --frozen-lockfile)
    as_sky bun install --frozen-lockfile
    if [ ! -f "$HOME/.sky/config.jsonc" ]; then
      as_sky "$app/bin/sky" init --headless --timezone "$TZ" --port 9999
    fi
    ;;
  identity)
    cd "$app/src"
    as_sky bun -e '
      import { readSkyConfigFile } from "./_shared-ts/config/loader.ts"
      import { setConfigValues } from "./_shared-ts/config/write.ts"
      const { name, role } = JSON.parse(process.argv[1])
      const current = readSkyConfigFile()?.parsed.agent
      if (current?.name !== name || current?.role !== role)
        setConfigValues([{ path: ["agent", "name"], value: name }, { path: ["agent", "role"], value: role }])
    ' "$3"
    ;;
  browser)
    cd "$app/src"
    bun node_modules/playwright/cli.js install-deps chromium
    as_sky bun node_modules/playwright/cli.js install chromium
    as_sky mkdir -p -m 700 "$HOME/.sky/browser/private-profile"
    ;;
  service)
    mkdir -p /var/log/sky
    cat >/etc/sky-agent.conf <<'CONF'
[supervisord]
nodaemon=true
logfile=/var/log/sky/supervisor.log
pidfile=/run/sky-agent.pid
[program:sky]
command=/home/sky/sky-app/bin/sky-service
directory=/home/sky/sky-app
user=sky
autorestart=true
stdout_logfile=/var/log/sky/service.log
redirect_stderr=true
[program:web]
command=/usr/bin/socat TCP4-LISTEN:18332,reuseaddr,fork TCP4:127.0.0.1:9999
user=sky
autorestart=true
stdout_logfile=/var/log/sky/forward.log
redirect_stderr=true
CONF
    cat >/usr/local/bin/sky-boot <<'BOOT'
#!/bin/bash
export HOME=/home/sky USER=sky LOGNAME=sky
export PATH="$HOME/.bun/bin:$HOME/sky-app/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"
exec /usr/bin/supervisord -n -c /etc/sky-agent.conf
BOOT
    chmod 755 /usr/local/bin/sky-boot
    ;;
  *) exit 2 ;;
esac

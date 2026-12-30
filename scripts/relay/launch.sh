#!/bin/bash
# Also called by older installations after installing a desktop update.
set -euo pipefail
umask 077
app="$(cd "$(dirname "$0")" && pwd -P)"
server="$app/Runtime/t3"
state="$HOME/Library/Application Support/Relay"
project="$1"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
export DO_NOT_TRACK=1
unset VITE_DEV_SERVER_URL

if [[ -z "${RELAY_NATIVE_BUILD:-}" ]]; then
  if [[ "${2:-}" == --reconnect ]]; then
    "$server" pair --base-dir "$state" --label "Relay" >/dev/null 2>&1 || exit 1
  fi
  # A legacy launcher already checked for updates or selected an explicit rollback.
  exec /usr/bin/open "$app/Relay.app" --args --installed "$project"
fi

if [[ "${2:-}" == --reconnect ]]; then
  address=$("$server" pair --base-dir "$state" --label "Relay" 2>/dev/null |
    sed -n 's/^Pairing URL: //p') || exit 1
  [[ -n "$address" ]] || exit 1
  printf 'Relay reconnect: %s\n' "$address"
  exit
fi

build=$(cat "$app/BUILD")
if [[ "$build" != "$RELAY_NATIVE_BUILD" ]]; then
  # Relaunch the entire verified app, including its native window and menu code.
  test -x "$app/Relay.app/Contents/MacOS/Relay"
  printf 'Relay upgrade: %s\n' "$build"
  exit
fi

exec "$server" --base-dir "$state" --host 127.0.0.1 --port 39073 \
  --no-browser --auto-bootstrap-project-from-cwd "$project"

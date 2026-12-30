#!/bin/bash
# Launch the private Relay build next to this file. Compatible with the system Bash on macOS.
set -euo pipefail
umask 077

app="$(cd "$(dirname "$0")" && pwd -P)"
server="$app/Runtime/t3"
state="$HOME/Library/Application Support/Relay"
project="$HOME/Code/X Style Coding Harness"
if [[ "$#" -gt 0 ]]; then project="$1"; fi
port=39073
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
export DO_NOT_TRACK=1
unset VITE_DEV_SERVER_URL

if [[ ! -d "$project" ]]; then
  printf 'The project folder was not found.\n%s\n' "$project" >&2
  printf 'Run this launcher with the path to an existing project folder.\n' >&2
  exit 1
fi
if [[ ! -x "$server" || ! -f "$app/Runtime/client/index.html" ]]; then
  printf 'Extract the complete Relay folder before launching it.\n' >&2
  exit 1
fi
if [[ "$(uname -s)" == Darwin && "$(uname -m)" != arm64 ]] && [[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ]]; then
  printf 'This Relay build requires an Apple silicon Mac.\n' >&2
  exit 1
fi

open_relay() {
  local address="$1"
  # Only open the fixed loopback origin. Use stdin so the one-time URL stays out of process arguments.
  if [[ ! "$address" =~ ^http://127\.0\.0\.1:39073/pair#token=[a-zA-Z0-9._~%+-]+$ ]]; then
    printf 'Unexpected local pairing address. Please restart Relay.\n' >&2
    return 1
  fi
  if [[ -x /usr/bin/osascript ]] && printf 'open location "%s"\n' "$address" | /usr/bin/osascript >/dev/null; then
    printf 'Relay opened in your browser. Keep the server terminal open.\n'
  else
    printf 'Open this one-time link in your browser. Keep it private.\n%s\n' "$address"
  fi
}

# A second launch reconnects to our existing instance without stopping any running work.
if [[ -f "$state/userdata/server-runtime.json" ]]; then
  address=$("$server" pair --base-dir "$state" --label "Relay on this Mac" 2>/dev/null |
    sed -n 's/^Pairing URL: //p') || address=''
  if [[ -n "$address" ]]; then
    open_relay "$address"
    exit 0
  fi
fi

printf 'Starting Relay for %s\n' "$project"
printf 'On first use, choose Codex and sign in with ChatGPT in the browser.\n'
printf 'Keep this window open. Press Control-C here to stop Relay.\n'
mkdir -p "$state"
show_startup() {
  local line
  while IFS= read -r line; do
    case "$line" in
      *"pairingUrl: "*) open_relay "$(printf '%s' "$line" | sed 's/^.*pairingUrl: //')" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done
}
exec "$server" --base-dir "$state" --host 127.0.0.1 --port "$port" \
  --no-browser --auto-bootstrap-project-from-cwd "$project" > >(show_startup)

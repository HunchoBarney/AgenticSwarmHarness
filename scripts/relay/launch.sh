#!/bin/bash
set -euo pipefail
umask 077
app="$(cd "$(dirname "$0")" && pwd -P)"
server="$app/Runtime/t3"
state="$HOME/Library/Application Support/Relay"
project="$1"
port=39073
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
export DO_NOT_TRACK=1
unset VITE_DEV_SERVER_URL

open_relay() {
  local address="$1"
  # Keep one-time pairing links out of command arguments and off the network.
  if [[ ! "$address" =~ ^http://127\.0\.0\.1:39073/pair#token=[a-zA-Z0-9._~%+-]+$ ]]; then
    printf 'Unexpected local pairing address. Please restart Relay.\n' >&2
    return 1
  fi
  if [[ -x /usr/bin/osascript ]] && printf 'open location "%s"\n' "$address" | /usr/bin/osascript >/dev/null; then
    printf 'Relay opened in your browser. Keep this window open.\n'
  else
    printf 'Open this one-time link in your browser. Keep it private.\n%s\n' "$address"
  fi
}

if [[ "${2:-}" == --reconnect ]]; then
  address=$("$server" pair --base-dir "$state" --label "Relay on this Mac" 2>/dev/null |
    sed -n 's/^Pairing URL: //p') || exit 1
  [[ -n "$address" ]] || exit 1
  open_relay "$address"
  exit
fi

printf 'Starting Relay for %s\n' "$project"
printf 'Use Settings → Providers → Codex to sign in with ChatGPT.\n'
printf 'Keep this window open. Press Control-C when work has finished to stop Relay.\n'
show_startup() {
  local line
  while IFS= read -r line; do
    case "$line" in
      *"pairingUrl: "*) open_relay "${line##*pairingUrl: }" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done
}
exec "$server" --base-dir "$state" --host 127.0.0.1 --port "$port" \
  --no-browser --auto-bootstrap-project-from-cwd "$project" > >(show_startup)

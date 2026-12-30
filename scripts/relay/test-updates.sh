#!/bin/bash
# Offline black-box tests use a disposable home, a local curl fixture and a fake server.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export HOME="$temp/Test User" FIXTURES="$temp/fixtures" PATH="$temp/bin:$PATH"
store="$HOME/Library/Application Support/Relay"
mkdir -p "$HOME/Code/X Style Coding Harness" "$store/userdata" "$temp/bin" "$FIXTURES"
printf 'private usage history' > "$store/userdata/test-history"
printf 'my files' > "$HOME/Code/X Style Coding Harness/project"
sha=0123456789012345678901234567890123456789
cat > "$temp/bin/curl" <<'SH'
#!/bin/bash
set -eu
while [[ "$1" != --output ]]; do shift; done
echo "$3" >> "$FIXTURES/requests"
case "$3" in
  https://github.com/HunchoBarney/AgenticSwarmHarness/releases/latest/download/relay-mac.txt) cp "$FIXTURES/feed" "$2" ;;
  https://github.com/HunchoBarney/AgenticSwarmHarness/releases/download/relay-mac-*/Relay-Mac.zip) cp "$FIXTURES/live.zip" "$2" ;;
  *) exit 99 ;;
esac
SH
chmod +x "$temp/bin/curl"
make_app() {
  mkdir -p "$1/Runtime/client"
  cp "$here"/{update.sh,'Open Relay.command','Previous build.command'} "$1/"
  printf '%s\n' "$2" > "$1/BUILD"
  echo "$sha" > "$1/REVISION"
  echo page > "$1/Runtime/client/index.html"
  printf '#!/bin/bash\nexit %s\n' "${3:-0}" > "$1/Runtime/t3"
  chmod +x "$1/Runtime/t3"
  cat > "$1/launch.sh" <<'SH'
#!/bin/bash
set -eu
if [[ "${2:-}" == --reconnect ]]; then
  [[ -f "$FIXTURES/running" ]] || exit 1
  echo reconnect > "$FIXTURES/chosen"
  exit 0
fi
[[ "$1" == "$HOME/Code/X Style Coding Harness" ]]
cat "$(dirname "$0")/BUILD" > "$FIXTURES/chosen"
SH
}
offer() {
  make_app "$FIXTURES/Relay" "$@"
  (cd "$FIXTURES" && zip -qr "build-$1.zip" Relay && cp "build-$1.zip" live.zip)
  printf '%s %s %s\n' "$1" "$sha" "$(shasum -a 256 "$FIXTURES/live.zip" | cut -d' ' -f1)" > "$FIXTURES/feed"
}
check() {
  local expected=$1
  shift
  /bin/bash "$temp/My Relay/Open Relay.command" "$@"
  [[ "$(cat "$FIXTURES/chosen")" == "$expected" ]] || { echo "Expected $expected" >&2; exit 1; }
}
make_app "$temp/My Relay" 1
check 1 --offline
[[ ! -e "$FIXTURES/requests" ]]
offer 2
check 2
check 2
[[ "$(grep -c 'Relay-Mac.zip' "$FIXTURES/requests")" == 1 ]]
offer 3
echo bad >> "$FIXTURES/live.zip"
check 2
offer 4 1
check 2
offer 5
touch "$store/userdata/server-runtime.json" "$FIXTURES/running"
check reconnect
[[ "$(cat "$store/updates/current")" == 2 ]]
rm "$FIXTURES/running"
check 5
check 2 --previous
offer 6
check 6
check 5 --previous
# A launcher that is still running after a download may check a second time.
# A staged upgrade must keep the rollback target and avoid a second download.
requests=$(wc -l < "$FIXTURES/requests")
/bin/bash "$temp/My Relay/update.sh" "$store/updates" 5
[[ $(wc -l < "$FIXTURES/requests") == "$requests" ]]
check 6 --offline
check 5 --previous
[[ ! -d "$store/updates/2" ]]
printf 'invalid manifest\n' > "$FIXTURES/feed"
check 6
cp "$FIXTURES/build-3.zip" "$FIXTURES/live.zip"
offer 3
check 6
rm "$FIXTURES/feed"
check 6
[[ "$(cat "$store/userdata/test-history")" == "private usage history" ]]
[[ "$(cat "$HOME/Code/X Style Coding Harness/project")" == "my files" ]]
echo 'PASS: upgrade, reconnect, stale build, failed preflight, corrupt download, rollback, offline, history and project retention.'

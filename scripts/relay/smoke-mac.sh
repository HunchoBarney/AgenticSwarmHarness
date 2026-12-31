#!/bin/bash
# Run on an Apple silicon runner, with no personal workspace or provider sign-in.
set -euo pipefail
cd "$(dirname "$0")/../.."
test "$(uname -sm)" = 'Darwin arm64'
temp=$(mktemp -d)
pid=
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  rm -rf "$temp"
}
trap cleanup EXIT
read -r build sha checksum < release/relay-mac.txt
[[ "$sha" == "$(git rev-parse HEAD)" ]]
printf '%s  release/Relay-Mac.zip\n' "$checksum" | shasum -a 256 -c -
unzip -q release/Relay-Mac.zip -d "$temp"
app="$temp/Relay"
test -x "$app/Open Relay.command"
test -x "$app/Runtime/t3"
test "$(cat "$app/BUILD")" = "$build"
export HOME="$temp/Test Home" DO_NOT_TRACK=1
mkdir -p "$HOME/project"
# Apply the exact packaged ZIP through the Mac updater before starting the server.
# Substitute only the HTTP transport so no draft needs to be made public.
mkdir "$temp/bin" "$temp/versions"
cat > "$temp/bin/curl" <<'STUB'
#!/bin/bash
set -eu
while [[ "$1" != --output ]]; do shift; done
case "$3" in
  */relay-mac.txt) cp release/relay-mac.txt "$2" ;;
  */Relay-Mac.zip) cp release/Relay-Mac.zip "$2" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$temp/bin/curl"
PATH="$temp/bin:$PATH" /bin/bash "$app/update.sh" "$temp/versions" 1
test "$(cat "$temp/versions/current")" = "$build"
app="$temp/versions/$build"
codesign --verify --strict "$app/Relay.app"
test -L "$app/Runtime"
mkdir -p "$HOME/Code/X Style Coding Harness"
# Move the app out of its download folder to prove it is self-contained.
mv "$temp/Relay/Relay.app" "$temp/Relay.app"
swarm="$temp/Relay.app/Contents/Resources/Runtime/SwarmChat"
"$swarm/python/bin/python3" -I -B scripts/relay/test-swarm.py "$swarm/swarm.py"
"$swarm/python/bin/python3" -I -B scripts/relay/test-review.py
"$temp/Relay.app/Contents/MacOS/Relay" --relay-smoke
"$app/Runtime/t3" --version
"$app/Runtime/t3" --base-dir "$HOME/state" --host 127.0.0.1 --port 39158 \
  --no-browser --auto-bootstrap-project-from-cwd "$HOME/project" > "$temp/server.log" 2>&1 &
pid=$!
for i in {1..60}; do
  if curl -fs http://127.0.0.1:39158/ > "$temp/index" && grep -q '<title>Relay' "$temp/index"; then
    echo 'Relay served its web client on macOS.'
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
echo 'The packaged server did not serve Relay within one minute.' >&2
exit 1

#!/bin/bash
# The public release channel is trusted to distribute code. No GitHub token,
# provider profile, project path or machine identifier is sent to it.
set -euo pipefail
umask 077
store="$1"
installed="$2"
origin=https://github.com/HunchoBarney/AgenticSwarmHarness/releases
[[ "$installed" =~ ^[1-9][0-9]{0,9}$ ]] || exit 1
stage="$(mktemp -d "$store/.download.XXXXXXXX")"
locked=false
cleanup() {
  if [[ "$locked" == true ]]; then
    rm -f "$store/.publishing/pid"
    rmdir "$store/.publishing" || true
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

fetch() {
  curl --disable --fail --silent --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 4 --max-time "$1" --max-filesize "$2" --output "$3" "$4"
}
# A staged upgrade may already be waiting while an older app is still open.
current=$(cat "$store/current" 2>/dev/null || echo 0)
if [[ "$current" =~ ^[1-9][0-9]*$ ]] && (( current > installed )) &&
   [[ -x "$store/$current/Runtime/t3" && -s "$store/$current/Runtime/client/index.html" ]]; then
  exit 0
fi
printf 'Checking for Relay updates…\n'
fetch 8 512 "$stage/manifest" "$origin/latest/download/relay-mac.txt"
read -r build sha checksum extra < "$stage/manifest"
[[ "$build" =~ ^[1-9][0-9]{0,9}$ && "$sha" =~ ^[a-f0-9]{40}$ &&
   "$checksum" =~ ^[a-f0-9]{64}$ && -z "$extra" ]] || exit 1
if (( build <= installed )); then exit 0; fi

# A tag-specific URL keeps a release published mid-download from mixing builds.
printf 'Downloading Relay build %s…\n' "$build"
fetch 600 536870912 "$stage/app.zip" "$origin/download/relay-mac-$build/Relay-Mac.zip"
printf '%s  %s\n' "$checksum" "$stage/app.zip" | shasum -a 256 -c - >/dev/null
unzip -q "$stage/app.zip" -d "$stage/unpacked"
candidate="$stage/unpacked/Relay"
[[ -d "$candidate" && ! -L "$candidate" &&
   "$(cat "$candidate/BUILD")" == "$build" && "$(cat "$candidate/REVISION")" == "$sha" &&
   -x "$candidate/Runtime/t3" && -s "$candidate/Runtime/client/index.html" ]] || exit 1
for script in launch.sh update.sh 'Open Relay.command'; do
  [[ -s "$candidate/$script" ]] && /bin/bash -n "$candidate/$script" || exit 1
done
# Use a throwaway profile for preflight. Never touch the real database in this step.
mkdir "$stage/home"
HOME="$stage/home" "$candidate/Runtime/t3" --version >/dev/null

# Publish a complete directory before advancing the current pointer. The lock
# serializes two simultaneous launches and is held only during local renames.
if ! mkdir "$store/.publishing" 2>/dev/null; then
  pid=$(cat "$store/.publishing/pid" 2>/dev/null) || exit 0
  if [[ "$pid" =~ ^[0-9]+$ ]] && ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$store/.publishing/pid"
    rmdir "$store/.publishing" && mkdir "$store/.publishing" || exit 0
  else
    exit 0
  fi
fi
locked=true
echo "$$" > "$store/.publishing/pid"
current=$(cat "$store/current" 2>/dev/null || echo 0)
if [[ "$current" =~ ^[1-9][0-9]{0,9}$ ]] && (( current > installed )); then exit 0; fi
# A previous process may have been interrupted just before the pointer change.
if [[ -e "$store/$build" ]]; then mv "$store/$build" "$stage/incomplete"; fi
mv "$candidate" "$store/$build"
older=$(cat "$store/previous" 2>/dev/null || echo 0)
echo "$installed" > "$stage/previous"
echo "$build" > "$stage/current"
mv -f "$stage/previous" "$store/previous"
mv -f "$stage/current" "$store/current"
if [[ "$older" =~ ^[1-9][0-9]{0,9}$ ]] && (( older < installed )) &&
   [[ -f "$store/$older/REVISION" && -f "$store/$older/BUILD" && "$(cat "$store/$older/BUILD")" == "$older" ]]; then
  rm -rf "$store/$older"
fi
printf 'Verified and installed Relay build %s. Your workspace uses the same data folder.\n' "$build"

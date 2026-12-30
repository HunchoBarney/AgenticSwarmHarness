#!/bin/bash
# Keep this bootstrap small. Each downloaded version supplies its own launcher.
# Compatible with the Bash 3.2 supplied on macOS.
set -euo pipefail
umask 077
bundle="$(cd "$(dirname "$0")" && pwd -P)"
state="$HOME/Library/Application Support/Relay"
updates="$state/updates"
project="$HOME/Code/X Style Coding Harness"
mode=auto
case "${1:-}" in
  --installed) mode=installed; shift ;;
  --previous) mode=previous; shift ;;
  --offline) mode=offline; shift ;;
esac
if [[ $# -gt 0 ]]; then project="$1"; fi
if [[ ! -d "$project" ]]; then
  printf 'Choose the project you want to open in Relay.\n'
  if [[ -x /usr/bin/osascript ]]; then
    project=$(/usr/bin/osascript -e 'POSIX path of (choose folder with prompt "Choose a project for Relay")') || exit 1
  fi
  [[ -d "$project" ]] || { printf 'Project folder missing: %s\n' "$project" >&2; exit 1; }
fi
if [[ "$(uname -s)" == Darwin && "$(uname -m)" != arm64 ]] && [[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ]]; then
  printf 'This build requires an Apple silicon Mac.\n' >&2
  exit 1
fi
mkdir -p "$updates"
read_number() {
  local n
  n=$(head -n 1 "$1" 2>/dev/null) || n=0
  if [[ "$n" =~ ^[1-9][0-9]{0,9}$ ]]; then echo "$n"; else echo 0; fi
}
valid() {
  [[ -x "$1/Runtime/t3" && -s "$1/Runtime/client/index.html" &&
     -f "$1/launch.sh" && "$(read_number "$1/BUILD")" == "$2" && "$2" != 0 ]]
}
base=$(read_number "$bundle/BUILD")
if ! valid "$bundle" "$base"; then
  printf 'Extract the complete Relay folder before launching it.\n' >&2
  exit 1
fi
best=$(read_number "$updates/current")
if (( best < base )) || ! valid "$updates/$best" "$best"; then best=$base; fi
selected="$bundle"
if [[ "$mode" != installed ]] && (( best > base )); then selected="$updates/$best"; fi

# A second launch opens the existing workspace. It never replaces a live runtime.
if [[ -f "$state/userdata/server-runtime.json" ]]; then
  if /bin/bash "$selected/launch.sh" "$project" --reconnect; then exit 0; fi
fi
if [[ "$mode" == previous ]]; then
  old=$(read_number "$updates/previous")
  if (( old > base && old < best )) && valid "$updates/$old" "$old"; then
    selected="$updates/$old"
  else
    selected="$bundle"
  fi
elif [[ "$mode" == auto ]]; then
  # update.sh is isolated so network or disk failures cannot prevent offline startup.
  if ! /bin/bash "$selected/update.sh" "$updates" "$best"; then
    printf 'Update unavailable. Continuing with the installed copy.\n' >&2
  fi
  next=$(read_number "$updates/current")
  if (( next > best )) && valid "$updates/$next" "$next"; then selected="$updates/$next"; fi
fi
printf 'Opening Relay build %s\n' "$(read_number "$selected/BUILD")"
exec /bin/bash "$selected/launch.sh" "$project"

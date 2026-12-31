#!/bin/bash
# Package only release inputs. Local T3 state and user projects never enter the staging tree.
set -euo pipefail
cd "$(dirname "$0")/../.."
test -s apps/web/dist/index.html || { echo 'Build apps/web first.' >&2; exit 1; }
if [[ "$(git rev-parse --is-shallow-repository)" != false ]]; then
  echo 'Build numbers need the full main history.' >&2; exit 1
fi
build=$(git rev-list --first-parent --count HEAD)
commit=$(git rev-parse HEAD)
out="$PWD/release"
mkdir -p "$out"
stage=$(mktemp -d "$out/package.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
runtime="${1:-$stage/t3.tar.gz}"
if [[ $# == 0 ]]; then
  curl --fail --location --retry 3 --proto '=https' --proto-redir '=https' \
    --output "$runtime" https://github.com/pingdotgg/t3code/releases/download/v0.1.18/t3-0.1.18-darwin-arm64.tar.gz
fi
printf '87f84d2fcce6ddc3bada3373bb32fac216892310a6b7e8891f6f2cbe4090f26d  %s\n' "$runtime" | shasum -a 256 -c -
app="$stage/Relay"
mkdir -p "$app/Runtime/client"
tar -xzf "$runtime" --strip-components=1 --exclude='*/client' -C "$app/Runtime"
# Keep the pinned platform libraries but run this revision's orchestration code.
# The downloaded server executable would silently omit local fixes.
(cd apps/server && node scripts/cli.ts build-exe --target darwin-arm64)
install -m 755 apps/server/dist-exe/t3-darwin-arm64 "$app/Runtime/t3"
# Preserve all runtime modules and licenses. Source maps are developer artifacts.
cp -R apps/web/dist/. "$app/Runtime/client/"
# Display the same build as the updater without changing the T3 protocol version.
index="$app/Runtime/client/index.html"
sed "s|<head>|<head><meta name=\"relay-build\" content=\"$build\">|" "$index" > "$stage/index.html"
grep -Fq "name=\"relay-build\" content=\"$build\"" "$stage/index.html"
mv "$stage/index.html" "$index"
bash scripts/relay/package-swarm.sh "$app/Runtime/SwarmChat"
find "$app/Runtime/client" -type f -name '*.map' -delete
rm -rf "$app/Runtime/client/.vite"
test -s "$app/Runtime/client/third-party-licenses.json"
test -x "$app/Runtime/t3"
file "$app/Runtime/t3" | grep -q 'Mach-O.*arm64'
cp LICENSE TRADEMARK.md scripts/relay/{launch.sh,update.sh,'Open Relay.command','Previous build.command','Read Me.txt'} "$app/"
chmod 755 "$app"/*.command "$app"/*.sh "$app/Runtime/t3"
echo "$build" > "$app/BUILD"
echo "$commit" > "$app/REVISION"
(cd "$stage" && zip -qry -6 Relay-Mac.zip Relay)
unzip -tq "$stage/Relay-Mac.zip"
checksum=$(shasum -a 256 "$stage/Relay-Mac.zip" | cut -d' ' -f1)
printf '%s %s %s\n' "$build" "$commit" "$checksum" > "$stage/relay-mac.txt"
mv "$stage/Relay-Mac.zip" "$stage/relay-mac.txt" "$out/"
echo "Packaged Relay build $build at $commit."

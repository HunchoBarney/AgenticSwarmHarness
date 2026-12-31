#!/bin/bash
# Assemble on macOS. Legacy launchers still require the outer Runtime entry.
set -euo pipefail
cd "$(dirname "$0")/../.."
test "$(uname -sm)" = 'Darwin arm64'
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
read -r build revision checksum < release/relay-mac.txt
[[ "$revision" == "$(git rev-parse HEAD)" && "$build" =~ ^[1-9][0-9]*$ ]]
printf '%s  release/Relay-Mac.zip\n' "$checksum" | shasum -a 256 -c -
unzip -q release/Relay-Mac.zip -d "$tmp"
root="$tmp/Relay"
app="$root/Relay.app"
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources" "$tmp/Relay.iconset"
xcrun swiftc -parse-as-library -swift-version 5 -O -target arm64-apple-macosx14.0 \
  -framework AppKit -framework WebKit scripts/relay/Relay.swift scripts/relay/SwarmChat.swift -o "$contents/MacOS/Relay"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Relay</string>
<key>CFBundleName</key><string>Relay</string>
<key>CFBundleIdentifier</key><string>com.hunchobarney.relay</string>
<key>CFBundleVersion</key><string>$build</string>
<key>CFBundleShortVersionString</key><string>1.0.$build</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>Relay</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
plutil -lint "$contents/Info.plist"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    px=$((size * scale))
    suffix=""
    if [[ "$scale" == 2 ]]; then suffix="@2x"; fi
    sips -z "$px" "$px" apps/web/public/icon-512x512.png \
      --out "$tmp/Relay.iconset/icon_${size}x${size}${suffix}.png" >/dev/null
  done
done
iconutil -c icns "$tmp/Relay.iconset" -o "$resources/Relay.icns"
cp "$root"/{BUILD,REVISION,LICENSE,TRADEMARK.md,'Open Relay.command',launch.sh,update.sh} "$resources/"
install -m 755 scripts/relay/GitHub.command "$resources/GitHub.command"
mv "$root/Runtime" "$resources/"
ln -s Relay.app/Contents/Resources/Runtime "$root/Runtime"
codesign --force --sign - "$resources/Runtime/t3"
codesign --verify --strict "$resources/Runtime/t3"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
(cd "$tmp" && zip -qry -6 Relay-Mac.zip Relay)
checksum=$(shasum -a 256 "$tmp/Relay-Mac.zip" | cut -d' ' -f1)
printf '%s %s %s\n' "$build" "$revision" "$checksum" > "$tmp/relay-mac.txt"
mv "$tmp/Relay-Mac.zip" "$tmp/relay-mac.txt" release/

#!/bin/bash
# Only complete, tested artifacts for the current tip of main become the update target.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo=HunchoBarney/AgenticSwarmHarness
read -r build sha digest < release/relay-mac.txt
[[ "$build" =~ ^[1-9][0-9]{0,9}$ && "$sha" == "$(git rev-parse HEAD)" ]]
[[ "$build" == "$(git rev-list --count --first-parent HEAD)" ]]
printf '%s  release/Relay-Mac.zip\n' "$digest" | shasum -a 256 -c -
tag="relay-mac-$build"
require_current() {
  local remote
  remote=$(gh api "repos/$repo/commits/main" --jq '.sha')
  if [[ "$remote" != "$sha" ]]; then
    echo 'A newer main commit exists. Leaving the current release unchanged.'
    exit 0
  fi
}
require_current
if gh release view "$tag" -R "$repo" --json isDraft --jq '.isDraft' > /dev/null 2>&1; then
  if [[ "$(gh release view "$tag" -R "$repo" --json isDraft --jq '.isDraft')" == false ]]; then
    echo 'Already published.'; exit 0
  fi
  [[ "$(gh release view "$tag" -R "$repo" --json targetCommitish --jq '.targetCommitish')" == "$sha" ]]
else
  gh release create "$tag" -R "$repo" --draft --target "$sha" \
    --title "Relay for Apple silicon · Build $build" \
    --notes "On Apple silicon with macOS 14 or later, unzip **Relay-Mac.zip** and drag **Relay.app** to Applications. Open Relay from the Dock. The app checks for updates on launch. This free build uses an ad hoc signature and is not notarized. [Setup and update instructions](https://github.com/$repo/blob/$sha/README.md)."
fi
gh release upload "$tag" -R "$repo" release/Relay-Mac.zip release/relay-mac.txt --clobber
require_current
gh release edit "$tag" -R "$repo" --draft=false --latest

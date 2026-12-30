# Developing Relay

The main branch starts with Relay’s original home feed on a snapshot of pingdotgg/t3code v0.1.18 at 54edf6af83e72fefa86c2977afdd762b9075101c. Upstream deployment jobs are intentionally excluded. Preserve the license and keep the product visibly independent. See [the install guide](README.md) for normal use.

## Development

Use the Node and pnpm versions in package.json with [Vite+](https://viteplus.dev/guide/). Work in a dedicated checkout. Use an isolated state directory for testing.

```sh
vp install
T3CODE_HOME="$PWD/.t3" vp run dev --no-seed
vp test run packages/client-runtime/src/relayFeed.test.ts
bash scripts/relay/test-updates.sh
```

The Replay provider simulates work. Use a real provider on your own machine for live edits. Never commit credentials, pairing links, databases or private project content. Keep the upstream usage calculation, history access prompt and provider controls in the client.

## Shipping a build

Use a full checkout of main. Run the targeted tests and changed-file checks before publishing. The release scripts use the first-parent commit count as the monotonic build number. Keep main’s history intact. Only the main tip may publish. Each release contains a fresh web build, the checksum-pinned Apple silicon CLI, licenses and launcher files. The CLI is the stock T3 server. A server change requires updating the packaging and compatibility tests before publishing that change.

```sh
vp run check:changed
(cd apps/web && vp build)
bash scripts/relay/package.sh
# Run on an Apple silicon machine
bash scripts/relay/bundle-app.sh
bash scripts/relay/smoke-mac.sh
# Publish the verified build from the current main revision
bash scripts/relay/publish.sh
```

The publisher needs GitHub CLI access to this repository with permission to write releases. It stages a draft before making it latest. The two assets are Relay-Mac.zip and relay-mac.txt. The single-line manifest contains the build number, commit and SHA-256 of the ZIP. A release is a trusted code distribution point. Restrict publisher access and review launcher changes.

The installed entry script stays with the first download. It can load a later update.sh and launch.sh from a verified version. Keep the BUILD, REVISION and launcher contract compatible with the first install. The test suite exercises clean launches, reconnects, check failures, rollback and retention with a disposable home and fake server.

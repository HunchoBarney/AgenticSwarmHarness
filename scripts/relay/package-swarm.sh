#!/bin/bash
# Bundle the upstream MIT package and a relocatable Apple Silicon interpreter.
# The installed app needs neither Xcode nor an online Python setup.
set -euo pipefail
dest=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$dest"
fetch() {
  curl --fail --location --retry 3 --proto '=https' --proto-redir '=https' "$1" -o "$work/source.tgz"
  printf '%s  %s\n' "$2" "$work/source.tgz" | shasum -a 256 -c -
}
fetch 'https://codeload.github.com/Pranjal2041/swarmchat/tar.gz/5ee0c0e307e7b58eb6aa881ee9a7b60d1ace5149' \
  b6abb99163b9a932fb3112098847e4bd527e7ead353178c540d11d3338e88bea
tar -xzf "$work/source.tgz" -C "$work"
cp -R "$work"/swarmchat-*/swarmchat "$dest/"
cp "$work"/swarmchat-*/LICENSE "$dest/LICENSE-SwarmChat"
cp scripts/relay/swarm.py scripts/relay/operations.py scripts/relay/runner.py scripts/relay/integration.py scripts/relay/map.js "$dest/"
fetch 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.13.18%2B20261215-aarch64-apple-darwin-install_only_stripped.tar.gz' \
  d48c41b0e03bb060c3a87e18b00e4b1947671fb0286fa6c9066e1637f40c82c8
tar -xzf "$work/source.tgz" -C "$dest"
test -x "$dest/python/bin/python3"

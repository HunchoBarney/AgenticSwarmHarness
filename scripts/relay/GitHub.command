#!/bin/bash
# GitHub CLI owns the browser flow and stores the login in the Mac keychain.
set -eu
cd "$HOME"
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
if ! command -v gh >/dev/null; then
  printf '%s\n' 'Install GitHub CLI, then select Sign in with GitHub CLI again in Relay.'
  open 'https://cli.github.com/'
  exit 1
fi
gh auth login --hostname github.com --web --git-protocol https
printf '%s\n' 'Return to Connected apps in Relay to check the connection.'

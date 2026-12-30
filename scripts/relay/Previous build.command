#!/bin/bash
set -eu
exec /bin/bash "$(dirname "$0")/Open Relay.command" --previous "$@"

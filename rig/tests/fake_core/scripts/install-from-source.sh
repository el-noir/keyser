#!/bin/bash
# Stand-in for scripts/install-from-source.sh. The real one fetches a runtime here.
set -e
chmod +x "$(dirname "$0")/../packages/cli/bin/keyser"

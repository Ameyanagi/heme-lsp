#!/usr/bin/env bash
# Fetch a local package receipt before running in frozen mode.
set -euo pipefail
cd "$(dirname "$0")/.."
saved=$(mktemp)
trap 'rm -f "$saved"' EXIT
cp package.lock "$saved"
blood pkg fetch
diff -u "$saved" package.lock
blood pkg fetch --frozen

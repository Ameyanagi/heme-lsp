#!/usr/bin/env bash
# Inject an extension test into the isolated launcher without changing its files.
set -euo pipefail
for arg in "$@"; do
  if [[ "$arg" == --install-extension ]]; then exec "$HEME_DEMO_CLI" "$@"; fi
done
exec "$HEME_DEMO_EDITOR" --disable-gpu --extensionDevelopmentPath="$HEME_DEMO_DRIVER" \
  --extensionTestsPath="$(dirname "$0")/launch.cjs" "$@"

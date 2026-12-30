#!/usr/bin/env bash
# Open only the included examples using four isolated, locally installed VSIXs.
set -euo pipefail
cd "$(dirname "$0")"
if [[ "$(uname -sm)" != 'Linux x86_64' ]]; then
  echo "This bundle contains Linux x64 server binaries." >&2
  exit 1
fi
unset ELECTRON_RUN_AS_NODE VSCODE_IPC_HOOK_CLI VSCODE_PORTABLE
if ! cli=$(command -v -- "${VSCODE_BIN:-code}"); then
  echo 'Install VS Code or set VSCODE_BIN to its bin/code launcher.' >&2
  exit 1
fi
cli=$(readlink -f -- "$cli")
if [[ -x "$(dirname "$cli")/bin/code" ]]; then cli="$(dirname "$cli")/bin/code"; fi
sha256sum --check --strict SHA256SUMS
profile=$(mktemp -d)
trap 'rm -rf -- "$profile"' EXIT
mkdir -p "$profile/data/User" "$profile/extensions"
cp settings.json "$profile/data/User/"
args=(--user-data-dir="$profile/data" --extensions-dir="$profile/extensions" --disable-telemetry)
install=()
for bundle in "$PWD"/extensions/*.vsix; do install+=(--install-extension "$bundle"); done
"$cli" "${args[@]}" "${install[@]}" </dev/null
echo "Look at claim 5 on line 17. Remove 9 and press Ctrl+Space to choose a claim."
echo "Keep this terminal open. Close the example window when you finish."
"$cli" "${args[@]}" --new-window --wait --skip-welcome --skip-release-notes \
  "$PWD/examples" --goto "$PWD/examples/Patents/dew.uspat:17:61" </dev/null

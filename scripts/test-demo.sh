#!/usr/bin/env bash
# Use one fresh, untrusted workspace for all the packaged servers.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp" 2>/dev/null || rm -rf -- "$temp"' EXIT
unzip -q "${1:-dist/heme-vscode-linux-x64.zip}" -d "$temp"
demo="$temp/heme-vscode-linux-x64"
(cd "$demo" && sha256sum -c --strict SHA256SUMS)
mkdir -p "$temp/install/User" "$temp/driver" "$temp/extensions"
cp "$demo/settings.json" "$temp/install/User/"
echo '{"name":"heme-demo-driver","publisher":"heme-local","version":"0.0.0","engines":{"vscode":"^1.91.0"}}' >"$temp/driver/package.json"
export HEME_DEMO_FILES="$demo/examples"
export XDG_CACHE_HOME="$temp/cache" XDG_STATE_HOME="$temp/state"
# A terminal launched by VS Code inherits CLI hooks. Keep this test in its
# own profile, and run the Electron executable so Xvfb lives until exit.
unset ELECTRON_RUN_AS_NODE VSCODE_IPC_HOOK_CLI VSCODE_PORTABLE
if ! editor=$(command -v -- "${VSCODE_BIN:-code}"); then
  echo "VS Code not found. Set VSCODE_BIN to the Linux executable or its bin/code launcher." >&2
  exit 1
fi
editor=$(readlink -f -- "$editor")
if [[ "$editor" == */bin/code && -x "${editor%/bin/code}/code" ]]; then
  editor="${editor%/bin/code}/code"
fi
cli=$editor
if [[ -x "$(dirname "$editor")/bin/code" ]]; then cli="$(dirname "$editor")/bin/code"; fi
args=(--extensions-dir="$temp/extensions" --disable-telemetry)
install=()
for file in "$demo"/extensions/*.vsix; do install+=(--install-extension "$file"); done
timeout 60s "$cli" --user-data-dir="$temp/install" "${args[@]}" "${install[@]}" </dev/null
display=()
if [[ -z "${DISPLAY:-}" ]]; then display=(xvfb-run -a); fi
for start in files commands; do
  data="$temp/profile-$start"
  mkdir -p "$data/User"
  cp "$demo/settings.json" "$data/User/"
  if ! HEME_DEMO_START=$start timeout 100s "${display[@]}" "$editor" "${args[@]}" \
    --user-data-dir="$data" --disable-gpu --skip-welcome --skip-release-notes \
    --extensionDevelopmentPath="$temp/driver" --extensionTestsPath="$PWD/demos/vscode/smoke.cjs" \
    "$HEME_DEMO_FILES" </dev/null >"$data/results.log" 2>&1; then
    tail -60 "$data/results.log" >&2
    exit 1
  fi
  grep -F "Heme demo passed" "$data/results.log"
  cmp "$data/User/settings.json" "$demo/settings.json"
done

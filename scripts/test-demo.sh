#!/usr/bin/env bash
# Use one fresh, untrusted workspace for all the packaged servers.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp" 2>/dev/null || rm -rf -- "$temp"' EXIT
unzip -q "${1:-dist/heme-vscode-linux-x64.zip}" -d "$temp"
demo="$temp/heme-vscode-linux-x64"
(cd "$demo" && sha256sum -c --strict SHA256SUMS)
# Extract only the executable at the expected VSIX path. The test peer
# exercises the shipped servers independently of the VS Code selectors.
bin="$temp/bin"
mkdir -p "$bin"
for service in us-law jp-law us-patent jp-patent blood python; do
  archive="$demo/extensions/heme-$service-linux-x64.vsix"
  name="heme-$service-lsp"
  path="extension/bin/$name"
  if [[ "$service" == python ]]; then path="extension/bin/linux-x64/$name"; fi
  unzip -p "$archive" "$path" >"$bin/$name"
  chmod 755 "$bin/$name"
done
(
  cd demos/vscode/checks
  blood check --frozen
  blood lint --frozen
  blood test --frozen --engine vm
  blood test --frozen --engine native
  blood build --frozen --release demochecks.main -o "$bin/demochecks"
  "$bin/demochecks" "$bin" "$demo/examples"
)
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

# Exercise the actual launcher for each single-server choice. The adapter
# passes installation through and adds a test driver to the new window.
export HEME_DEMO_CLI="$cli" HEME_DEMO_EDITOR="$editor" HEME_DEMO_DRIVER="$temp/driver"
export VSCODE_BIN="$PWD/demos/vscode/launch-test.sh"
for app in us-patent jp-patent us-law jp-law blood python; do
  if ! HEME_DEMO_APP="$app" timeout 100s "${display[@]}" bash "$demo/start.sh" "$app" \
      >"$temp/$app.log" 2>&1; then
    tail -50 "$temp/$app.log" >&2
    exit 1
  fi
  grep -F "Heme launcher passed $app" "$temp/$app.log"
done

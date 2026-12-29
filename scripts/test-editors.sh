#!/usr/bin/env bash
# Requires Neovim 0.11+, VS Code and an X server or xvfb-run on Linux.
set -euo pipefail
cd "$(dirname "$0")/.."
profile=$(mktemp -d)
trap 'rm -rf "$profile"' EXIT
export HEME_SERVER="$PWD/notes-lsp"
export HEME_TEST_NOTES="$profile/sample.notes"
cp example/sample.notes "$HEME_TEST_NOTES"
mkdir -p "$profile/vscode/User"
printf '%s\n' '{"chat.disableAIFeatures":true,"extensions.autoUpdate":false,"update.mode":"none"}' > "$profile/vscode/User/settings.json"
export XDG_STATE_HOME="$profile/state"
export XDG_CACHE_HOME="$profile/cache"
timeout 30s "${NVIM_BIN:-nvim}" --headless -u NONE -i NONE -n -l tests/editors/neovim.lua
npm ci --prefix editors/vscode --no-audit --no-fund --ignore-scripts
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
display=()
if [[ -z "${DISPLAY:-}" ]]; then
  display=(xvfb-run -a)
fi
timeout 90s "${display[@]}" "$editor" \
  --user-data-dir="$profile/vscode" --extensions-dir="$profile/extensions" \
  --disable-extensions --disable-telemetry --disable-gpu \
  --skip-welcome --skip-release-notes \
  --extensionDevelopmentPath="$PWD/editors/vscode" \
  --extensionTestsPath="$PWD/editors/vscode/test.cjs" </dev/null 2>&1 | tee "$profile/test.log"
grep -q 'Heme Notes passed' "$profile/test.log" || {
  echo "VS Code exited without the Notes test result. Check VSCODE_BIN ($editor)." >&2
  exit 1
}

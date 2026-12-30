#!/usr/bin/env bash
# Open one server or all six in their own temporary VS Code profile.
set -euo pipefail
cd "$(dirname "$0")"
usage='Usage: bash start.sh [all|us-patent|jp-patent|us-law|jp-law|blood|python]'
if (( $# > 1 )); then echo "$usage" >&2; exit 2; fi
selection=${1:-all}
apps=(us-patent jp-patent us-law jp-law blood python)
case "$selection" in
  all|us-patent)
    folder=US-Patent
    files=(dew.uspat:17:62)
    tip='On the 9 in claim 5 (line 17), press Ctrl+. and choose Claim 2. Ctrl+Z undoes the fix.' ;;
  jp-patent)
    folder=JP-Patent
    files=(dew.jppat:19:16)
    tip='19行目の「９」で Ctrl+. を押し、請求項２を選択します。Ctrl+Z で元に戻せます。' ;;
  us-law)
    folder=US-Law
    files=(observatory.uslaw:4:41 station.uslaw)
    tip='Select the station.uslaw tab first. Return to observatory.uslaw and Ctrl+click 101 after 98 U.S.C.' ;;
  jp-law)
    folder=JP-Law
    files=(chart.jplaw:9:13 lantern.jplaw)
    tip='lantern.jplaw タブを一度表示してから、chart.jplaw の「第二条」を Ctrl+クリックします。' ;;
  blood)
    folder=Blood
    files=(order.blood:10:18 receipt.blood)
    tip='Select the receipt.blood tab first. Return to order.blood and Ctrl+click subtotal.' ;;
  python)
    folder=Python
    files=(greeter.py:14:17)
    tip='In greeter.py, press Shift+F12 on greet to see its references.' ;;
  -h|--help) echo "$usage"; exit 0 ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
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
workspace="$PWD/examples"
if [[ "$selection" != all ]]; then
  apps=("$selection")
  workspace="$workspace/$folder"
fi
profile=$(mktemp -d)
trap 'rm -rf -- "$profile"' EXIT
mkdir -p "$profile/data/User" "$profile/extensions"
cp settings.json "$profile/data/User/"
args=(--user-data-dir="$profile/data" --extensions-dir="$profile/extensions" --disable-telemetry)
install=()
for app in "${apps[@]}"; do
  install+=(--install-extension "$PWD/extensions/heme-$app-linux-x64.vsix")
done
"$cli" "${args[@]}" "${install[@]}" </dev/null
echo "$tip"
echo "Keep this terminal open. Close the example window when you finish."
targets=()
for file in "${files[@]}"; do targets+=("$PWD/examples/$folder/$file"); done
"$cli" "${args[@]}" --new-window --wait --skip-welcome --skip-release-notes \
  "$workspace" --goto "${targets[@]}" </dev/null

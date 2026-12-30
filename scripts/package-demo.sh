#!/usr/bin/env bash
# Optional integration build using four independently pinned public projects.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
mkdir -p "$root/dist"
temp=$(mktemp -d "$root/dist/.demo.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
name=heme-vscode-linux-x64
stage="$temp/$name"
mkdir -p "$stage/extensions" "$stage/examples"
cp demos/vscode/{start.sh,settings.json,README.md} "$stage/"
while read -r app rev; do
  case "$app" in
    blood) samples=examples; folder=Blood ;;
    law) samples=samples; folder=Law ;;
    patent) samples=examples; folder=Patents ;;
    python) samples=examples; folder=Python ;;
    *) echo "Unknown demo $app" >&2; exit 1 ;;
  esac
  [[ "$rev" =~ ^[a-f0-9]{40}$ ]]
  source="$root/../heme-$app-lsp"
  remote="https://github.com/Ameyanagi/heme-$app-lsp"
  printf '%s/tree/%s\n' "$remote" "$rev" >>"$stage/SOURCES.txt"
  if ! git -C "$source" cat-file -e "$rev^{commit}" 2>/dev/null; then
    source="$temp/$app.git"
    git init --bare --quiet "$source"
    git -C "$source" fetch --quiet --depth=1 "$remote.git" "$rev"
  fi
  build="$temp/$app"
  mkdir "$build"
  git -C "$source" archive "$rev" | tar -xf - -C "$build"
  (
    cd "$build"
    if [[ "$app" == law ]]; then scripts/package-vsix.sh; else scripts/package.sh; fi
    archives=(dist/*.vsix)
    [[ ${#archives[@]} -eq 1 ]]
    unzip -p "${archives[0]}" extension/LICENSE.txt | grep -F 'MIT OR Apache-2.0' >/dev/null
    cp "${archives[0]}" "$stage/extensions/"
    cp -R "$samples" "$stage/examples/$folder"
  )
done <demos/vscode/servers.lock
(
  cd "$stage"
  sha256sum extensions/*.vsix settings.json >SHA256SUMS
  sha256sum --check --strict SHA256SUMS
)
(
  cd "$temp"
  zip -q -r -X "$name.zip" "$name"
  unzip -tq "$name.zip"
)
mv "$temp/$name.zip" "dist/$name.zip"
(cd dist && sha256sum "$name.zip" >"$name.zip.sha256")
echo "Built dist/$name.zip"

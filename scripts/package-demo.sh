#!/usr/bin/env bash
# Optional integration build using six independently pinned public projects.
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
    blood) folder=Blood ;;
    us-law) folder=US-Law ;;
    jp-law) folder=JP-Law ;;
    us-patent) folder=US-Patent ;;
    jp-patent) folder=JP-Patent ;;
    python) folder=Python ;;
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
    scripts/package.sh
    archives=(dist/*.vsix)
    [[ ${#archives[@]} -eq 1 && -f "${archives[0]}" ]]
    unzip -p "${archives[0]}" extension/package.json | node -e '
      const pkg = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
      const publisher = process.argv[1] === "python" ? "heme-local" : "ameyanagi"
      if (pkg.name !== "heme-" + process.argv[1] || pkg.publisher !== publisher) {
        throw Error("Unexpected extension " + pkg.publisher + "." + pkg.name)
      }
    ' "$app"
    unzip -p "${archives[0]}" extension/LICENSE.txt | grep -F 'MIT OR Apache-2.0' >/dev/null
    cp "${archives[0]}" "$stage/extensions/heme-$app-linux-x64.vsix"
    cp -R examples "$stage/examples/$folder"
  )
done <demos/vscode/servers.lock
(
  cd "$stage"
  extensions=(extensions/*.vsix)
  [[ ${#extensions[@]} -eq 6 && $(sort -u SOURCES.txt | wc -l) -eq 6 ]]
  sha256sum "${extensions[@]}" settings.json SOURCES.txt >SHA256SUMS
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

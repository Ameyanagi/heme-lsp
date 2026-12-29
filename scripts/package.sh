#!/usr/bin/env bash
# Build a source distribution from the tested commit. A tag must match the manifest.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(git show HEAD:heme/package.blood | awk -F '"' '/^[[:space:]]*version:/ { print $2 }')
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Expected a stable x.y.z package version" >&2
  exit 1
fi
if [[ $# -gt 0 && $1 != "v$version" ]]; then
  echo "Tag must match the package version v$version" >&2
  exit 1
fi
mkdir -p dist
name="heme-lsp-$version"
git archive --format=tar --prefix="$name/" HEAD | gzip -n -9 > "dist/$name.tar.gz"
(
  cd dist
  sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"
  sha256sum --check "$name.tar.gz.sha256"
)
scripts/test-consumer.sh "dist/$name.tar.gz"

#!/usr/bin/env bash
# Exercise Blood's Git dependency resolver on a clean package outside this workspace.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/repo" "$work/app"
blood build --release --frozen checks.main -o "$work/checks"
if [[ $# -eq 1 ]]; then
  tar -xzf "$1" --strip-components=1 -C "$work/repo"
else
  cp -R heme "$work/repo/"
fi
git -C "$work/repo" init --quiet --initial-branch=main
git -C "$work/repo" add heme
git -C "$work/repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit --quiet -m "Packaged Heme"
revision=$(git -C "$work/repo" rev-parse HEAD)
version=$(awk -F '"' '/toolchain:/ {print $2}' workspace.blood)
cp tests/consumer/*.blood "$work/app/"
cd "$work/app"
cat >package.blood <<BLOOD
Package {
    name: "downstream"
    toolchain: "$version"
    entry: "downstream.main"
    caps: [.Stdio]
    deps: [Dep {
        name: "heme"
        source: .Git { url: "$work/repo", rev: "$revision", path: "heme" }
        caps: [.Stdio]
    }]
}
BLOOD
blood pkg lock
blood pkg fetch --frozen
if grep -q 'name: "verify"' package.lock; then
  echo "The test-only model checker leaked into a consumer package" >&2
  exit 1
fi
blood check --frozen
blood test --frozen
blood build --release --frozen downstream.main -o mirror
"$work/checks" mirror ./mirror

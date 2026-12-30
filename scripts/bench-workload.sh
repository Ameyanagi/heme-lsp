#!/usr/bin/env bash
# Run a pinned downstream analyzer against the current Heme sources. Pass a
# local heme-python-lsp clone to reuse its objects without touching its files.
set -euo pipefail
if (( $# > 1 )); then
    echo "Usage: $0 [HEME_PYTHON_LSP_CHECKOUT]" >&2
    exit 2
fi
revision=bcfa2280fa78525006e5081ff891602979141709
if (( $# == 1 )); then
    repo=$(cd "$1" && pwd)
fi
cd "$(dirname "$0")/.."
cache=${XDG_CACHE_HOME:-$HOME/.cache}
mkdir -p "$cache"
work=$(mktemp -d "$cache/heme-workload.XXXXXX")
trap 'rm -rf "$work"' EXIT
{
    if (( $# == 0 )); then
        repo="$work/upstream"
        git init --quiet "$repo"
        git -C "$repo" fetch --quiet --no-tags --depth=1 https://github.com/Ameyanagi/heme-python-lsp.git "$revision"
    fi
    mkdir "$work/pythonls"
    git -C "$repo" archive "$revision" src | tar -x -C "$work/pythonls"
    cp -R heme heme_verify package.lock "$work/"
    sed 's/members:.*/members: ["heme", "heme_verify", "pythonls"]/' workspace.blood >"$work/workspace.blood"
    cat >"$work/pythonls/package.blood" <<'BLOOD'
Package {
    name: "pythonls"
    entry: "pythonls.main"
    caps: [.Stdio]
    deps: [Dep { name: "heme", caps: [.Stdio] }]
}
BLOOD
    blood build --frozen --release checks.main -o "$work/checks"
    blood build --frozen --release cancellation_fixture.main -o "$work/cancel"
    cd "$work"
    blood pkg fetch --frozen
    blood build --frozen --release pythonls.main -o "$work/python"
    echo "Using heme-python-lsp $revision"
} >&2
"$work/checks" workload "$work/python" "$work/cancel"

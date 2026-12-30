#!/usr/bin/env bash
# Compare the successful wire observations with Microsoft's pinned LSP model.
set -euo pipefail
if (( $# > 1 )); then
    echo 'usage: scripts/check-protocol.sh [metaModel.json]' >&2
    exit 2
fi
revision=f0e04f524315ea1e9d431437c6a566abdc1b59cb
digest=ce9e95e3c2a1ef333f5b7d64be7c8d31138af736a3d128cd5d99165e9dd26a5d
work=$(mktemp -d)
work=$(cd "$work" && pwd)
trap 'rm -rf "$work"' EXIT
if (( $# == 1 )); then
    cp -- "$1" "$work/metaModel.json"
fi
cd "$(dirname "$0")/.."
if [[ ! -s dist/protocol-coverage.json ]]; then
    echo 'Run scripts/verify.sh models first to record wire observations.' >&2
    exit 1
fi
if (( $# == 0 )); then
    curl --silent --show-error --fail --retry 3 --max-time 60 \
        "https://raw.githubusercontent.com/microsoft/language-server-protocol/$revision/_specifications/lsp/3.18/metaModel/metaModel.json" \
        -o "$work/metaModel.json"
fi
printf '%s  %s\n' "$digest" "$work/metaModel.json" | sha256sum --check
blood build --frozen --release checks.main -o "$work/heme-checks"
summary=$("$work/heme-checks" protocol-coverage "$work/metaModel.json" dist/protocol-coverage.json)
printf '%s\n' "$summary"
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
    printf '\n%s\n' "$summary" >>"$GITHUB_STEP_SUMMARY"
fi

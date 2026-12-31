#!/usr/bin/env bash
# Source from the workspace root. Blood needs an absolute store path that
# stays valid as the caller moves between packages. The caller owns cleanup.
heme_scratch_dir() (
    local parent=${2:-${TMPDIR:-${XDG_CACHE_HOME:-$HOME/.cache}}}
    mkdir -p -- "$parent" || exit 1
    CDPATH='' cd -P -- "$parent" >/dev/null || exit 1
    mktemp -d "$PWD/heme-$1.XXXXXXXX"
)

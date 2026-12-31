#!/usr/bin/env bash
# Run a pinned downstream analyzer against the current Heme sources. Pass a
# local heme-python-lsp clone to reuse its objects without touching its files.
set -euo pipefail
usage="Usage: $0 [--profile-guided] [--save-binaries NEW_DIR] [HEME_PYTHON_LSP_CHECKOUT]"
save=
profile=false
while (( $# )); do
    case $1 in
        --help) echo "$usage"; exit 0 ;;
        --profile-guided) profile=true; shift ;;
        --save-binaries)
            if [[ -n $save || -z ${2:-} || $2 == --* ]]; then echo "$usage" >&2; exit 2; fi
            save=$2
            if [[ $save != /* ]]; then save=$PWD/$save; fi
            if [[ -e $save || -L $save ]]; then
                echo "Choose a new directory for the workload executables: $save" >&2
                exit 2
            fi
            shift 2
            ;;
        *) break ;;
    esac
done
if (( $# > 1 )) || [[ ${1:-} == --* ]]; then
    echo "$usage" >&2
    exit 2
fi
if [[ $profile == true ]]; then
    profdata=${LLVM_PROFDATA:-llvm-profdata-21}
    if ! command -v "$profdata" >/dev/null; then
        echo "Profile-guided builds need llvm-profdata. Set LLVM_PROFDATA to the matching executable." >&2
        exit 2
    fi
fi
revision=4fb9160e289230631d226d8f422edb8c038aa694
if (( $# == 1 )); then
    repo=$(cd "$1" && pwd)
fi
cd "$(dirname "$0")/.."
source scripts/scratch.sh
scratch=$(heme_scratch_dir workload "${XDG_CACHE_HOME:-$HOME/.cache}")
trap 'rm -rf -- "$scratch"' EXIT
work="$scratch/work"
mkdir "$work"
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
    # Reuse the temporary Python store for both PGO stages, then discard it.
    export BLOOD_DB="$scratch/store"
    blood pkg fetch --frozen
    if [[ $profile == true ]]; then
        echo "Training the Python server on a separate 128-function module"
        mkdir "$work/traces"
        blood build --frozen --release --pgo=generate="$work/traces" pythonls.main -o "$work/train"
        LLVM_PROFILE_FILE="$work/traces/%m-%p.profraw" "$work/checks" train-python "$work/train"
        "$profdata" merge "$work"/traces/*.profraw -o "$work/python.profdata"
        blood build --frozen --release --pgo=use="$work/python.profdata" pythonls.main -o "$work/python"
    else
        blood build --frozen --release pythonls.main -o "$work/python"
    fi
    echo "Using heme-python-lsp $revision"
} >&2
mode=()
if [[ $profile == true ]]; then mode=(--profile-guided); fi
"$work/checks" workload "$work/python" "$work/cancel" "${mode[@]}"
if [[ -n $save ]]; then
    mkdir "$save"
    cp "$work/checks" "$work/python" "$work/cancel" "$save/"
    if [[ $profile == true ]]; then cp "$work/python.profdata" "$save/"; fi
    echo "Saved workload executables in $save" >&2
fi

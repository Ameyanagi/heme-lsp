#!/usr/bin/env bash
# Run the correctness suite locally, or select the same groups as CI.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/scratch.sh
export BLOOD_NO_VERDICT_CACHE=1

verify_dev() {
    blood check --frozen
    blood lint --frozen
    blood test --frozen --engine native --slowest 10
}

# Use Blood's own test discovery, including any tag exclusions. Keep tests
# from one file together and distribute the largest files round-robin.
select_shard() {
    local part=$1 total=$2 paths
    shift 2
    paths=$(blood test --frozen --list --json "$@" | jq -er \
        --argjson part "$part" --argjson total "$total" '
        if .ok and .listed == (.choices | length) then .choices
        else error("Incomplete Blood test list") end
        | group_by(.path) | sort_by(-length, .[0].path)
        | if length < $total then error("More shards than test files") else . end
        | to_entries[] | select(.key % $total == $part - 1)
        | .value[0].path
    ')
    mapfile -t test_files <<<"$paths"
    echo "Running $suite shard $part/$total (${#test_files[@]} test files)"
}

verify_release() {
    blood test --frozen --release --slowest 10 "${test_files[@]}"
    blood test --frozen --release --seeds 256 --tag property --slowest 10 "${test_files[@]}"
}

verify_vm_tests() {
    blood load --frozen .
    blood test --frozen --engine vm --skip-tag native --slowest 10 "${test_files[@]}"
}

verify_vm_fuzz() {
    blood test --frozen --engine vm --tag property --fuzz 256 --slowest 10
}

report_models() {
    local log table report liveness matrix_table matrices protocol protocol_summary samples
    if ! log=$(blood test --frozen --tag coverage --show-output --no-color 2>&1); then
        printf '%s\n' "$log" >&2
        return 1
    fi
    sed -e '/^HEME_PROTOCOL_COVERAGE /d' -e '/^HEME_PROTOCOL_SAMPLES /d' -e 's/^HEME_PROTOCOL_ROW=//' \
        -e '/^HEME_COVERAGE=/d' -e '/^HEME_MATRIX=/d' -e 's/^HEME_MATRIX_ROW=//' -e 's/^HEME_LIVE_ROW=//' <<<"$log"
    liveness=$(sed -n 's/^HEME_LIVE_ROW=//p' <<<"$log")
    if [[ $liveness != *'| Liveness |'* ]]; then
        echo 'Missing Blood liveness report' >&2
        return 1
    fi
    report=$(sed -n 's/^HEME_COVERAGE=//p' <<<"$log")
    table=$(sed -n '/^| /p' <<<"$log")
    if [[ $table != *'| **Total** |'* || $report != '{'*'}' || $report == *$'\n'* ]]; then
        echo 'Missing Blood model coverage report' >&2
        return 1
    fi
    matrices=$(sed -n 's/^HEME_MATRIX=//p' <<<"$log")
    matrix_table=$(sed -n 's/^HEME_MATRIX_ROW=//p' <<<"$log")
    if [[ $matrix_table != *'| **Total** |'* || $matrices != '{'*'}' || $matrices == *$'\n'* ]]; then
        echo 'Missing Blood capability coverage report' >&2
        return 1
    fi
    protocol=$(sed -n 's/^HEME_PROTOCOL_COVERAGE //p' <<<"$log")
    samples=$(sed -n 's/^HEME_PROTOCOL_SAMPLES //p' <<<"$log")
    if [[ $samples != '{'*'}' || $samples == *$'\n'* ]]; then
        echo 'Missing Blood protocol samples' >&2
        return 1
    fi
    protocol_summary=$(sed -n 's/^HEME_PROTOCOL_ROW=//p' <<<"$log")
    if [[ -z $protocol_summary || $protocol_summary == *$'\n'* || $protocol != '{'*'}' || $protocol == *$'\n'* ]]; then
        echo 'Missing Blood protocol coverage report' >&2
        return 1
    fi
    printf '%s\n' "$protocol" >dist/protocol-coverage.json
    printf '%s\n' "$samples" >dist/protocol-samples.json
    printf '%s\n' "$report" >dist/model-coverage.json
    printf '%s\n' "$matrices" >dist/capability-coverage.json
    echo 'See dist/{model,capability,protocol}-coverage.json for coverage and dist/protocol-samples.json for messages.'
    if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
        {
            echo '## Bounded verification'
            echo
            printf '%s\n\n' "$table"
            echo 'Blood replayed the reachable transitions against Heme. Goals are required behaviors in these finite graphs. Depth is the longest shortest path from an initial state. Download the model-coverage artifact for the named goals and hit counts.'
            echo
            echo '## Liveness'
            echo
            printf '%s\n\n' "$liveness"
            echo 'For each guarantee, model-coverage.json records the assumptions and the event sequences that can repeat indefinitely under weaker conditions.'
            echo
            echo '## Editor capability checks'
            echo
            printf '%s\n\n' "$matrix_table"
            echo 'The last column counts rules checked on every input in that row. The capability report gives each rule both an input count and a hit count. Several hits can come from one input.'
            echo
            echo '### Protocol coverage'
            echo
            echo "$protocol_summary"
            echo 'Each row in protocol-coverage.json identifies an observed request or notification. A row does not establish support for all fields or capability combinations.'
        } >>"$GITHUB_STEP_SUMMARY"
    fi
}

verify_concurrency() {
    blood test --frozen --release --seeds 2048 --tag interleaving --slowest 10
    blood test --frozen --tsan --tag threads
}

verify_mutations() (
    blood build --frozen --release checks.main -o heme-checks
    # Run the CI shards in sequence. Each worker releases its compiler store
    # before the next starts. Only the small JSON reports need to coexist.
    local shard shards=6 parts
    parts=$(heme_scratch_dir mutations)
    trap 'rm -rf -- "$parts"' EXIT
    for ((shard = 1; shard <= shards; ++shard)); do
        TMPDIR="$parts" ./heme-checks mutations "$shard" "$shards" >"$parts/$shard.json"
    done
    ./heme-checks merge-mutations dist/mutation-coverage.json "$parts"/*.json
)

verify_protocol() {
    blood build --frozen --release example.main -o notes-lsp
    blood build --frozen --release checks.main -o heme-checks
    ./heme-checks mutation-sites
    ./heme-checks protocol ./notes-lsp
    ./heme-checks edits ./notes-lsp
    blood build --frozen --release cancellation_fixture.main -o cancellation-fixture
    blood build --frozen --release cancellation_fixture.mirror.main -o cancellation-mirror
    blood build --frozen --release cancellation_fixture.parallel.main -o parallel-fixture
    ./heme-checks parallel ./parallel-fixture
    ./heme-checks cancellation ./cancellation-fixture
    ./heme-checks mirror ./cancellation-mirror
    scripts/test-consumer.sh
}

groups='all|native|dev|release|vm|vm-tests|vm-fuzz|models|concurrency|protocol|mutations'
usage="Usage: $0 [--temporary-store] [$groups] [PART/TOTAL]"
if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    echo "$usage"
    echo "The default suite is all. Run mutations separately."
    echo "Only release and vm-tests accept a shard, for example: $0 vm-tests 1/3 (requires jq)."
    echo "--temporary-store uses a fresh Blood compiler store and removes it on exit."
    echo "Reports, executables and shared package and object caches remain available."
    exit 0
fi
temporary_store=false
if [[ ${1:-} == --temporary-store ]]; then
    temporary_store=true
    shift
fi
suite=${1-all}
if (( $# > 2 )) || [[ ! $suite =~ ^($groups)$ ]]; then
    echo "$usage" >&2
    exit 2
fi
test_files=()
if (( $# == 2 )); then
    if [[ $suite != release && $suite != vm-tests ]] ||
        [[ ! $2 =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] ||
        (( BASH_REMATCH[1] > BASH_REMATCH[2] )); then
        echo "$usage" >&2
        exit 2
    fi
    part=${BASH_REMATCH[1]}
    total=${BASH_REMATCH[2]}
fi

if [[ $temporary_store == true ]]; then
    store=$(heme_scratch_dir verify)
    trap 'rm -rf -- "$store"' EXIT
    export BLOOD_DB="$store"
fi

if [[ $suite == all || $suite == models ]]; then
    mkdir -p dist
    rm -f dist/model-coverage.json dist/capability-coverage.json dist/protocol-coverage.json dist/protocol-samples.json
elif [[ $suite == mutations ]]; then
    mkdir -p dist
    rm -f dist/mutation-coverage.json
fi
scripts/fetch.sh
if (( $# == 2 )); then
    if [[ $suite == vm-tests ]]; then
        select_shard "$part" "$total" --skip-tag native
    else
        select_shard "$part" "$total"
    fi
fi
case "$suite" in
    all)
        # The complete native suite already includes each model test.
        verify_dev
        verify_release
        verify_vm_tests
        verify_vm_fuzz
        verify_concurrency
        verify_protocol
        report_models
        ;;
    native) verify_dev; verify_release ;;
    dev) verify_dev ;;
    release) verify_release ;;
    vm) verify_vm_tests; verify_vm_fuzz ;;
    vm-tests) verify_vm_tests ;;
    vm-fuzz) verify_vm_fuzz ;;
    models)
        blood test --frozen --tag model --slowest 10
        report_models
        ;;
    concurrency) verify_concurrency ;;
    protocol) verify_protocol ;;
    mutations) verify_mutations ;;
esac

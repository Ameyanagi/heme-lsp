#!/usr/bin/env bash
# Run the sanitizer on both in-process tests and the stdio program.
set -euo pipefail
cd "$(dirname "$0")/.."
suite=${1-all}
if (( $# > 1 )) || [[ ! $suite =~ ^(all|asan|underflow)$ ]]; then
    echo "Usage: $0 [all|asan|underflow]" >&2
    exit 2
fi
export BLOOD_NO_VERDICT_CACHE=1
# The combined report replays every model in one instrumented test.
report_timeout='conformance.report successful graph replays and named transition coverage=900'
if [[ $suite != underflow ]]; then
    blood test --frozen --asan --timeout="$report_timeout"
fi
if [[ $suite != asan ]]; then
    # Guard pages make allocation-heavy replays much slower on hosted runners.
    # Both streaming tests exercise search_coverage with different batch limits.
    blood test --frozen --guard=underflow --slowest 10 --timeout="$report_timeout" \
        --timeout='conformance.report checked editor configurations and their observed conditions=240' \
        --timeout='conformance.folds stream in batches under one limit, and each request starts clean=240' \
        --timeout='conformance.references stream while a search runs, and each request starts clean=240' \
        --timeout='heme.parallel indexed navigation preserves dynamic gating, linkSupport, includeDeclaration and revisions=120'
fi
if [[ $suite == underflow ]]; then
    exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
blood build --frozen --asan example.main -o "$work/notes-lsp"
blood build --frozen --asan cancellation_fixture.main -o "$work/cancellation"
blood build --frozen --asan cancellation_fixture.mirror.main -o "$work/mirror"
blood build --frozen --asan cancellation_fixture.parallel.main -o "$work/parallel"
blood build --frozen --release checks.main -o "$work/checks"
"$work/checks" protocol "$work/notes-lsp"
"$work/checks" edits "$work/notes-lsp" 1209 2 100
"$work/checks" cancellation "$work/cancellation"
"$work/checks" mirror "$work/mirror" 1209 2 100
"$work/checks" parallel "$work/parallel"

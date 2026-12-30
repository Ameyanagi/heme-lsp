#!/usr/bin/env bash
# Run the correctness suite locally, or select the same groups as CI.
set -euo pipefail
cd "$(dirname "$0")/.."
export BLOOD_NO_VERDICT_CACHE=1

verify_native() {
    blood check --frozen
    blood lint --frozen
    blood test --frozen
    blood test --frozen --release
    blood test --frozen --release --seeds 256 --tag property
}

verify_vm() {
    blood test --frozen --engine vm --skip-tag native
    blood test --frozen --engine vm --tag property --fuzz 256
}

verify_concurrency() {
    blood test --frozen --release --seeds 2048 --tag interleaving
    blood test --frozen --tsan --tag threads
}

verify_protocol() {
    blood build --frozen --release example.main -o notes-lsp
    blood build --frozen --release checks.main -o heme-checks
    ./heme-checks protocol ./notes-lsp
    ./heme-checks edits ./notes-lsp
    blood build --frozen --release cancellation_fixture.main -o cancellation-fixture
    blood build --frozen --release cancellation_fixture.mirror.main -o cancellation-mirror
    ./heme-checks cancellation ./cancellation-fixture
    ./heme-checks mirror ./cancellation-mirror
    scripts/test-consumer.sh
}

if (( $# > 1 )) || [[ ! ${1-all} =~ ^(all|native|vm|concurrency|protocol)$ ]]; then
    echo "Usage: $0 [all|native|vm|concurrency|protocol]" >&2
    exit 2
fi

scripts/fetch.sh
case "${1-all}" in
    all) verify_native; verify_vm; verify_concurrency; verify_protocol ;;
    native) verify_native ;;
    vm) verify_vm ;;
    concurrency) verify_concurrency ;;
    protocol) verify_protocol ;;
esac

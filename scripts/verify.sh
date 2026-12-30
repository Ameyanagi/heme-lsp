#!/usr/bin/env bash
# Local counterpart of the CI correctness job. Editor processes run separately.
set -euo pipefail
cd "$(dirname "$0")/.."
export BLOOD_NO_VERDICT_CACHE=1
scripts/fetch.sh
blood check --frozen
blood lint --frozen
blood test --frozen
blood test --frozen --engine vm --skip-tag native
blood test --frozen --release
blood test --frozen --release --seeds 256 --tag property
blood test --frozen --engine vm --tag property --fuzz 256
blood test --frozen --release --seeds 2048 --tag interleaving
blood test --frozen --tsan --tag threads
blood build --frozen --release example.main -o notes-lsp
blood build --frozen --release checks.main -o heme-checks
./heme-checks protocol ./notes-lsp
./heme-checks edits ./notes-lsp
blood build --frozen --release cancellation_fixture.main -o cancellation-fixture
blood build --frozen --release cancellation_fixture.mirror.main -o cancellation-mirror
./heme-checks cancellation ./cancellation-fixture
./heme-checks mirror ./cancellation-mirror
scripts/test-consumer.sh

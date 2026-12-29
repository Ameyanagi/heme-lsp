#!/usr/bin/env bash
# Local counterpart of the CI correctness job. Editor processes run separately.
set -euo pipefail
cd "$(dirname "$0")/.."
export BLOOD_NO_VERDICT_CACHE=1
blood pkg fetch --frozen
blood check --frozen
blood lint --frozen
blood test --frozen
blood test --frozen --engine vm --skip-tag native
blood test --frozen --release
blood test --frozen --release --seeds 256 -k 'every representable byte boundary'
blood build --frozen --release example.main -o notes-lsp
python3 -m unittest discover -s tests/stdio -v
python3 tests/stdio/edits.py ./notes-lsp
scripts/test-consumer.sh

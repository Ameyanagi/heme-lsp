#!/usr/bin/env bash
# Run the sanitizer on both in-process tests and the stdio program.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export BLOOD_NO_VERDICT_CACHE=1
blood test --frozen --asan
blood test --frozen --guard=underflow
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

# Verification strategy

Run from the workspace root with the compiler pinned by `workspace.blood`.

```sh
blood pkg fetch --frozen
blood check
blood lint
blood test
blood test --engine vm --skip-tag native
blood test --release
```

## Layers and evidence

1. Sibling `*_tests.blood` files exercise each package boundary and include small regression examples. A seeded `std.Tape` test should retain a deterministic example for any defect found during shrinking.
2. The [lifecycle model](../verification/lifecycle_tests.blood) lives in a separate package. It drives only the public API and probes a disposable copy of the server. Blood's `verify` package explores the finite model and replays every reachable edge on a fresh implementation.
3. Native integration tests exercise process exit, framing, invalid payload recovery, Unicode edit traces and real editor behavior. A clean consumer must type-check, build and run outside the original workspace.
4. Release measurements report quantiles and input sizes. Correctness checks remain deterministic. Changes to algorithms should include matched measurements and an account of any regressions.

## Lifecycle model

There are six abstract connection phases including both exit statuses. The model also records the previous output class. Its ten inputs are initialization, malformed initialization, the initialized notification, hover, an unknown method, cancellation, shutdown, exit, an unmatched response and malformed JSON. Requests use both string and numeric IDs.

The model has 20 reachable combinations of phase and last output, with 200 directed transitions. Check the exact counts and require an exhausted graph. Every step checks the number of outputs, ID type and value, JSON-RPC version, error or result shape, error code and observed connection phase. A negative control deliberately drops a successful shutdown result. It must produce a counterexample. A bounded or inconclusive result cannot pass as exhaustive.

This is exhaustive for the declared abstraction. It does not prove arbitrary handlers correct, cover all JSON values or establish real transport liveness. Keep differential, native and editor tests alongside it. When introducing a new lifecycle event, update the model, negative example and graph counts together after reviewing the newly reachable behavior.

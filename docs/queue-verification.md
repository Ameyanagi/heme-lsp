# Execution queue and inbound cancellation models

The models check the [request queue](../verification/cancellation_tests.blood), [output backpressure](../verification/backpressure_tests.blood) and [in-flight cancellation](../verification/inflight_tests.blood) through public APIs (`heme.Execution`, `heme.Incoming`, `heme.Cancellation`, `heme.Server.handle_cancellable`). Blood's `verify` package exhaustively explores each finite `verify.Model`, checks its per-state invariants (`Model.check`), and replays every reachable edge on a fresh production instance without sleeps or wall-clock timing.

```sh
BLOOD_JOBS=2 blood test --frozen --tag model
BLOOD_JOBS=2 blood test --frozen --release --tag model
```

All tests are tagged `@tag("model", "native")` because `heme.Execution` and `heme.Cancellation` use native synchronization primitives (`Mutex`, `Atomic`, `Channel`), so VM runs with `--skip-tag native` exclude them automatically.

## Models and counts

| Model | Public APIs | States | Directed edges | Exhausted |
| --- | --- | ---: | ---: | --- |
| `QueueModel` | `Execution` (`messages: 2, output_messages: 5`), `Incoming`, `Server` | 175 | 1,314 | Yes |
| `BpModel` | `Execution` (`messages: 1, output_messages: 1`), `Incoming`, `Server` | 20 | 126 | Yes |
| `InFlightModel` | `Server.handle_cancellable`, `Cancellation`, `Context.is_cancelled` | 17 | 119 | Yes |

### 1. Execution queue, capacity, order, and inbound cancellation (`QueueModel`)

- Bounds: `ExecutionLimits { messages: 2, output_messages: 5 }`, three unique request IDs (numeric `1`, string `"1"`, numeric `2`), and one `textDocument/didChange` edit notification changing `"one"` to `"two"`.
- Offered actions: admit each unused unique request or edit, cancel `1`, `"1"`, `2`, unknown ID `9`, or malformed `{"id":null}`, and `Drain` (`end_input`, `run`, `next_output`). After `Drain`, all offers and cancellations remain offered to verify `accepts_input() == false` and silence.
- Verified properties:
  - **Exactly-once reply per unique admitted request**: each admitted request receives either a single `-32800` cancellation error (preserving exact JSON ID type) or a single normal hover reply, never zero and never two.
  - **Numeric vs string ID isolation**: numeric `1` and string `"1"` never alias.
  - **Capacity and slot reclamation**: a full input queue (`queued == 2`) refuses additional offers (`Some(incoming)`), while cancelling a queued request frees a slot immediately and lets a previously refused request enter.
  - **FIFO ordering**: queued cancellations settle in cancellation order before execution replies; remaining queued items execute in arrival order, observed via `textDocument/publishDiagnostics` and exact hover text (`"one"` before the edit, `"two"` after).
  - **Silence**: duplicate, unknown, and malformed cancellations, as well as post-drain offers, produce zero wire replies and leave queue load unchanged.
- Observation: zero shadow state in `Sut.observe`; live `load()` and `accepts_input()` are cross-checked against draining a disposable replay of the real `Execution` through `Server`.

### 2. Output queue backpressure (`BpModel`)

- Bounds: `ExecutionLimits { messages: 1, output_messages: 1 }`, two unique request IDs (numeric `1` and string `"1"`).
- Offered actions: admit unused IDs, cancel `1`, `"1"`, unknown `9`, malformed `null`, single-threaded `Drain` (when `queued + output <= 1`), and `Abort` (`Execution.abort`).
- Verified properties:
  - When output is full (`output_messages == 1`), cancelling an outstanding queued request returns `Some(incoming)` and preserves the queued request intact.
  - Duplicate, unknown, and malformed cancellations still succeed silently (`None`) even while output is full.
  - `Execution.abort` drops both queues, sets `!accepts_input()`, returns `None` from `next_output()`, and exits `run()` cleanly with status `1`.
- Observation: in the backpressured `(queued == 1, output_messages == 1)` state, `next_output()` reads the single cancellation reply without blocking while keeping output full (`writing == 1`), and probing `offer(Cancel)` directly identifies the preserved queued ID without spawning threads.

### 3. Synchronous in-flight cancellation (`InFlightModel`)

- Exercises `Server.handle_cancellable` with `heme.Cancellation` across `Ready`, `Shutdown`, and `Exited` phases.
- Offered actions: uncancelled and pre-cancelled hovers for numeric `1` (carrying `workDoneToken: "tok"`) and string `"1"`, plus pre-cancelled `didChange`, `shutdown` (`id: "stop"`), and `exit`.
- Verified properties:
  - Pre-cancelled requests replace their reply with a single `-32800` error, strip request-scoped `$$/progress` notifications, and preserve independent `window/logMessage` notifications (observing `ctx.is_cancelled() == true`).
  - `didChange` notifications still update document state (with stale-version suppression on repeats) and `shutdown` lifecycle requests still complete with a `null` result even when the cancellation flag is set.
  - Cancellation flags do not leak to subsequent uncancelled dispatches; post-`exit` dispatches remain silent with the expected exit code (`0` after `shutdown`, `1` otherwise).

## Negative controls

Every fault injection uses `spec.try_conform`, requires `verify.FailureKind.ConformDrift` (never a masking refusal), and asserts the exact shortest explicit `Witness.Edge` counterexample.

| Model | Fault | Exact shortest witness |
| --- | --- | --- |
| `QueueModel` | Numeric cancel conflates string `"1"` | `OfferStr1`, `CancelNum1` |
| `QueueModel` | Duplicate reply emitted after queued cancellation | `OfferNum1`, `CancelNum1`, `Drain` |
| `QueueModel` | Input queue capacity bypassed (`messages: 3`) | `OfferNum1`, `OfferStr1`, `OfferNum2` |
| `BpModel` | Output queue capacity bypassed (`output_messages: 2`) | `OfferNum1`, `CancelNum1`, `OfferStr1` |
| `BpModel` | Output-full cancellation refusal swallowed as quiet | `OfferNum1`, `CancelNum1`, `OfferStr1`, `CancelStr1` |
| `BpModel` | Unknown cancellation blocked while output is full | `OfferNum1`, `CancelNum1`, `CancelUnknown` |
| `InFlightModel` | Lifecycle `shutdown` cancelled when flag is set | `ShutdownCancelled` |
| `InFlightModel` | Cancelled flag leaks to next uncancelled request | `HoverNum1Cancelled`, `HoverNum1` |
| `InFlightModel` | Request-scoped progress leaked after cancellation | `HoverNum1Cancelled` |

## Boundaries and limits

- **Bounded alphabet and uniqueness**: `QueueModel` admits each of `1`, `"1"`, `2`, and `Edit` at most once; `BpModel` admits `1` and `"1"` at most once. Repeated reuse of the same numeric/string ID across multiple executions is not explored by these graphs.
- **No concurrent thread interleavings**: public `Execution.run` runs a tight loop until `end_input` or `abort`, so mid-callback cancellation during an active `Execution.run` job, `wait_room`, `expire` grace deadlines, and multi-thread races remain covered by the native execution and thread tests in [heme/execution/execution_tests.blood](../heme/execution/execution_tests.blood), [runner/execution_tests.blood](../runner/execution_tests.blood), and [checks/cancellation.blood](../checks/cancellation.blood).
- **Fixed message sizes**: byte-limit backpressure (`ExecutionLimits.bytes`, `output_bytes`) and oversized framing (`Intake`) are outside these models and covered by sibling execution tests.
- **Safety only**: `verify.Spec.conform` replays one shortest prefix to each reachable abstract state; histories that collapse to the same state could still differ internally, and transport liveness is out of scope.

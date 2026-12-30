# Read pool model

The [read pool model](../heme/execution/read_model_tests.blood) checks how [parallel reads](parallel.md) move from the service to the workers and back. It has three hovers and one edit, and tries every order of service turns, worker starts, cancellations and provider returns.

```sh
BLOOD_JOBS=2 blood test --frozen -k 'read pool agrees' -k 'tight snapshot'
```

The tests are native only, because the Blood VM refuses atomics. They start no threads, and no result depends on a clock.

## What it covers

The first two hovers use the number `1` as their id. The second arrives as soon as the first has its reply, even if the first provider is still running. The third hover uses the string `"1"`. The edit replaces `one` with `two`, so the text of an answer shows which snapshot it came from.

The pool has two workers and one waiting place. Each action drives the production code:

| Action | Production code |
| --- | --- |
| `Ask`, `Edit`, `Cancel` | `offer_at` with the JSON message. `Cancel` always names the number `1`. |
| `Serve` | One call to `advance`, the turn that `Execution.run` repeats. |
| `Start` | `take_read`, the first half of a worker. |
| `Return` | `compute_read` and `finish_read`, the second half. Any started read may return next. |

`Cancel`, `Serve` and `Start` are offered in every state. If one has nothing to do, it must change nothing.

The model does not use the pool's data structures. It records one stage for each hover, the order of the input queue and the current text. After every action the test derives the same record from the replies, the queue, the held job, the worker slots with their cancellation flags, and the reader count of each snapshot. A lost, extra or wrong reply has no counterpart in the model, so it fails the test.

## Counts

| Configuration | Snapshot budget | States | Transitions | Depth | Goals |
| --- | --- | ---: | ---: | ---: | ---: |
| `read_pool_coverage()` | Room for both texts | 1,215 | 4,990 | 16 | 10 |
| `tight_read_pool_coverage()` | One snapshot at a time | 1,127 | 4,585 | 16 | 3 |

Run `scripts/verify.sh models` to replay every edge of both graphs. Look for **Read pool** and **Read pool with tight budget** in `dist/model-coverage.json`. The required behaviors include

- An old snapshot answers after the edit, and two revisions run at once.
- The last reader releases a snapshot. A cancelled provider still counts as a reader until it returns.
- A cancelled read keeps its worker. The reused id can run beside it, and the late result answers neither.
- A cancellation after the answer is silent.
- A read without room keeps the edit behind it, and can be cancelled while it is held.

## Mutations

Each change below was made alone in a copy of the source. The unchanged copy passes. Every mutant fails with `conform.drift` at the action shown. The budget mutant fails only `a tight snapshot budget agrees with the model in every order`. The others fail that test and `every order of the read pool agrees with the model`.

| Function | Change | Action |
| --- | --- | --- |
| `finish_read` | Drop `done.id.is_some()`, so a stale result is sent | `Return(First)` |
| `settle_reads` | Also clear `slots[i].busy` on a cancellation | `Cancel` |
| `settle_reads` | Drop `flags[i].cancel()` | `Cancel` |
| `settle_reads` | Never match a running read | `Cancel` |
| `settle_reads` | Drop `t.reads.release(job.revision)` for a waiting read | `Cancel` |
| `take_read` | Drop `reset_flag`, so the next read starts cancelled | `Start` |
| `ReadPool.has_room` | `waiting.len() > limits.waiting` in place of `>=` | `Serve` |
| `ReadPool.has_room` | Ignore `snapshot_bytes` | `Serve` |
| `ReadPool.find` | Ignore the revision | `Serve` |
| `route_read` | Drop `t.running.is_none()`, so a cancelled read stays held | `Serve` |
| `advance` | Forget the job on `.Full` | `Serve` |

## Limits

- The model has two uses of one id. It does not repeat an id that is still outstanding.
- Each action is atomic. A cancellation while `route_read` copies the document is covered by a [separate test](../heme/execution/read_pool_tests.blood), and real threads by the [runner tests](../runner/reads_tests.blood).
- Shutdown, exit, expiry, abort, full output and document symbols are outside the graph. The read pool tests cover them.
- Stages do not name the worker slot. Two histories that differ only in the slot share one state, and only a shortest one is replayed.
- This is a safety check. It does not prove that a provider returns or that a waiting worker wakes up. [Read pool liveness](read-liveness.md) shows what follows if they do.

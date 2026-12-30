# Concurrent execution linearizability

The [linearizability tests](../verification/linear_tests.blood) run the public `heme.Execution` API on real threads and record every call. Blood's `verify` package then searches for a sequential order of those calls that a small reference queue accepts. A history without such an order fails the test and prints the conflicting calls.

```sh
blood test --frozen -k linearize -k 'stale load'
blood test --frozen --tsan -k linearize -k 'stale load'
```

The tests are native only. They provide `std.tasks.PoolTasks`, so `verification/package.blood` must list `.Scheduler` in `test_caps`.

## What runs

Each history has four threads. Each execution method runs in the role its API assigns.

| Thread | Calls |
| --- | --- |
| Input | `offer` with requests and cancellations, then `end_input` |
| Service | one `run` with a hover callback that polls `is_cancelled` twice, then one `load` |
| Output | `next_output` until it returns `None` |
| Watcher | `load`, which has no assigned role |

Four tests together run every script of four messages drawn from a request or a cancellation with id 1 or 2. That gives 256 scripts, each under two limits (two queued messages with one reply, then one queued message with two replies). Each queue size has a separate test for scripts ending in a request and one for scripts ending in a cancellation. This gives memory guards a separate time budget for each set of 128 histories. Each of the 512 histories also has 16 loads from the watcher and one from the service thread after `run`. A refused message is recorded and not retried, so a history is always finite.

A separate test holds a callback until its own cancellation arrives. The queue is full, contains another request with the same id, and the id is used again after the cancellation. The replies and the refusal are therefore fixed, though the thread schedule is not.

## How calls are recorded

The service thread takes a stamp directly before and after `run`, then makes one load of its own before joining any thread. The last completion, publication and stop must therefore fit before `run` returned. A load that begins later cannot be explained by placing them after it, even while the output thread is still draining.

Stamps come from one process-wide atomic counter with a fence on each side. No lock spans a call. A call that returned before another began must come first in the sequential order. Overlapping calls may take either order.

`run` is a single long call, so its callback marks the steps inside it. Between two callbacks the model must place one completion, one publication of the answer and one start of the next request, in that order. Completion and publication are separate because a load can see that the callback is over before its reply is queued. Each `next_output` call after the first releases the previous batch, then takes everything pending. The model refuses a release with nothing to release, so a call cannot free the batch it has just taken.

The first `next_output` call is stamped before the other threads may start, and it returns only when a reply exists. In every history with a request it therefore overlaps an offer. The test checks that overlap.

## What the model decides

The model keeps the queue, the request whose reply is still owed, the cancellation flag and the output. It checks these results.

- Refusal of a request exactly when the queue is full, and of a cancellation exactly when a matching request has no room for its reply
- Request order, the serial and id of each answer, and the exact contents and order of every output batch
- One reply for each admitted request, including requests that share an id
- Queued messages, queued bytes, running state and output messages in each load
- The cancellation flag seen by each poll, including its reset for the next callback
- An empty queue and no owed reply when `run` and `next_output` finish

## Negative controls

- Each of the 480 histories with a request is checked again with its last reply repeated. Every one must be rejected.
- Each of the 512 histories is checked again with the load after `run` reporting a running callback. Every one must be rejected. The test also requires that this load began after the recorded end of `run`.
- Eight altered copies of the second history must be rejected. They admit a request to a full queue, refuse a cancellation that has room, miss a queued request in a load, clear the flag during a callback, swap two answers, lose a cancelled reply, answer a cancelled request, and report a running callback after `run` returned.
- Each of those copies changes a call whose place is fixed by the other calls of its own thread. The watcher's loads have no such place. One that found two queued requests may overlap the offer of the second, so a copy in which it found one can be just as valid.
- The same eight changes are made to fixed histories that keep only the order within each thread, one for each way `next_output` can split the replies. A race can only rule out more orders, so a change rejected there is rejected under any schedule. These histories accept the lower count from the watcher.
- A stale load is accepted while it overlaps the offer and rejected once the offer has returned. This shows that the search uses real-time order.
- A fixed history has a load that reports a running callback after `run` returned, while output is still draining. It is rejected. It is accepted if the load overlaps the return, or if the end of `run` is stamped late. The same history rejects a load that sees the first batch freed before the next `next_output` call.

Source mutations of [the queue](../heme/execution/execution.blood) check the recording as well as the model. Removing `t.busy = false` from `complete` leaves the callback marked as running, and this test must then fail:

```sh
blood test --frozen -k 'a running cancellation with a reused id'
```

Blood must decide every history within 200,000 configurations. An exhausted budget fails the test. For a history that should pass, Blood can use up to 32 replays to simplify an unexpected counterexample. The negative controls already supply a specific fault. They run the same search and require a linearizability violation, then skip the extra replays that would minimize that expected failure.

## Limits

- Scripts are exhaustive but thread schedules are sampled. A pass covers the schedules that occurred in that run. A race with a window of a few nanoseconds can escape.
- State after `run` returns is observed by one load per history. It follows the return closely, so a fault that appears later can escape.
- Which optional interleavings occur varies by run and machine. The test does not require a minimum number of them.
- `abort`, `expire`, `wait_room`, shutdown, exit, byte limits and progress sent during a callback are outside the model. `output_bytes` is not compared.
- The stamps order memory between threads. They can hide a data race from ThreadSanitizer and shift the timing of a race. Keep the unstamped [thread test](../runner/execution_tests.blood).
- This is a safety check. A blocked thread is caught only by the test timeout.

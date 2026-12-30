# Read pool liveness

The [read pool model](read-verification.md) checks that no step of a parallel read goes wrong. This proof reuses its two graphs to ask whether every read finishes. The answer depends on who keeps acting.

```sh
BLOOD_JOBS=1 blood test --frozen -k 'fair turns' -k 'one stale provider'
```

The code is at the end of [read_model_tests.blood](../heme/execution/read_model_tests.blood).

## Claim

In every infinite run of the bounded model that meets the assumptions below, there is a point after which all of these hold for good:

- `Replied(who)`: the hover has its reply, or was never sent. There is one promise for each of the three hovers. A cancellation counts as a reply.
- `Released(text)`: no waiting or running read holds the snapshot of that text. There is one promise for each of the two texts.

A hover counts from the moment it enters the input queue, so time spent queued or held for lack of room is included. Each promise is an `EventuallyAlways` property of `verify.Temporal`.

## Assumptions

Each assumption is weak fairness: a mover that could act from some point on without interruption must eventually act.

| Mover | Promise it makes |
| --- | --- |
| `Service` | The service thread keeps calling `advance`. |
| `Worker` | Some worker keeps calling `take_read`. |
| `Provider(who)` | The provider of a running read returns. One assumption for each of the three hovers. |
| `StaleProvider(who)` | The provider of a cancelled read returns too. One for each of the two hovers with the id `1`. The third hover is never cancelled. |

None of them mentions a reply or a snapshot. A turn that finds nothing to do still counts as a turn, so `Service` does not promise that a held read gets in, and `Worker` does not promise that a waiting read starts. The proof has to derive both.

The editor promises nothing. It may never send the edit or a cancellation, and it may repeat a pointless cancellation forever.

## Each assumption is needed

The test removes assumptions and records which promises fail. The table is asserted exactly, so a promise that starts or stops failing breaks the test.

| Removed | Room for both texts | One snapshot at a time |
| --- | --- | --- |
| `Service` | All replies | All replies |
| `Worker` | All replies, both snapshots | All replies, both snapshots |
| `Provider(First)` | Reply to `First`, both snapshots | Replies to `First` and `Other`, both snapshots |
| `Provider(Reused)` | Reply to `Reused`, both snapshots | Replies to `Reused` and `Other`, both snapshots |
| `Provider(Other)` | Reply to `Other`, both snapshots | All replies, both snapshots |
| `StaleProvider(First)` | Both snapshots | Replies to `Reused` and `Other`, both snapshots |
| `StaleProvider(Reused)` | Both snapshots | Reply to `Other`, both snapshots |
| Both stale providers | Reply to `Other`, both snapshots | Replies to `Reused` and `Other`, both snapshots |

"Both snapshots" means that either one can be retained forever, not that both are in the same run.

With room for both texts and two workers, one provider that ignores its cancellation costs a worker and a snapshot, but every read is still answered. Two of them occupy both workers and starve the third hover. With a tight budget, one is enough: after an edit, its snapshot keeps every read of the new text out.

## Counterexamples against Heme

Each failed promise comes with a prefix and a cycle that the remaining movers can repeat forever. For example, without `StaleProvider(First)` in the tight pool:

1. `First` is asked, served and started. `Other` is asked, and the edit is sent.
2. `First` is cancelled and its id reused. Its provider does not return.
3. The service admits `Other` with the old text and applies the edit, then holds `Reused` because the budget is full. `Other` starts and returns.
4. `Serve`, `Start` repeats. The service finds no room and the worker finds no read.

The test replays every prefix and two rounds of its cycle through the production queue, `advance` and `take_read`, and compares the state with the model after each step. It then checks that the pool is still in the same state, that the promise is still broken and that, of the seven movers, only a removed one can change anything. Finally it lets all seven movers act in turn. Heme must then keep every promise.

## Reading the result

`heme.read_pool_liveness()` and `heme.tight_read_pool_liveness()` are test-only and return a `LivenessCoverage`. Find both entries under `liveness` in `dist/model-coverage.json`. They fail the test themselves if a proof, a control or a replay does not come out as described.

| Field | Meaning | Regular | Tight |
| --- | --- | ---: | ---: |
| `states`, `transitions` | The same graph as the safety replay. Do not add them to its totals. | 1,215 and 4,990 | 1,127 and 4,585 |
| `fair_components` | States where a fair run can stay forever. Above zero, so the assumptions do not exclude every run. | 86 | 86 |
| `promises` | For each promise, the states where it is still owed. | 5 | 5 |
| `assumptions` | For each mover, the transitions where it changes the state. | 7 | 7 |
| `counterexamples` | Each pair of a weakened condition and a broken promise has a prefix and a cycle. Both pools test eight ways of dropping assumptions. | 24 | 32 |

The test requires every promise to be owed somewhere and every mover to be useful somewhere, so none of them holds trivially.

## Limits

- The workload is finite: three hovers, one edit, two workers and one waiting place. The test checks that no cycle visits two states, so every infinite run ends up repeating turns that change nothing. This cannot show starvation under an endless stream of new requests, and it is not a proof for other limits.
- The proof is about the model. The safety replay connects its transitions to Heme, and only the counterexamples and their recoveries are run here.
- The assumptions are not checked. Heme cannot make a provider return. `Worker` also takes for granted that a sleeping worker is woken when a read is waiting. The replay calls `take_read` directly, so it would miss a lost wakeup. No threads run and no operating system schedule is tested.
- The replay always empties the output. Heme does not start a read while the output is full, so a client that stops reading can also stall the pool.
- Shutdown, exit, expiry, abort and document symbols are outside the graph.
- "Eventually" gives no time limit.

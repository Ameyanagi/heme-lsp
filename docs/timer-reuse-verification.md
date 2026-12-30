# Deadlines beside a parked read

The [timer reuse model](../heme/execution/timer_reuse_tests.blood) checks what the service thread does when three features meet: a read parked because the pool is full, time limits on editor replies, and a progress token created again by a timeout handler. Each has [its own](read-verification.md) [model](verification.md) or [tests](../heme/execution/progress_reuse_tests.blood), and two bugs hid between them:

- The service parked the last read ahead of a deadline that had already passed, then slept until unrelated input arrived.
- Creating a token again left an emptied cancellation in the input queue. It held back the next deadline and used queue space.

```sh
BLOOD_JOBS=1 blood test --frozen -k 'agree with the model while a token' -k 'both break the model'
```

## The rules

Input and deadlines form one timeline, ordered by arrival time and due time.

1. A deadline runs once it is reached and no queued input arrived before it. A tie goes to the deadline.
2. A parked read has had its place in the timeline. It holds back later input, but no deadline.
3. A parked read that was cancelled is dropped before anything else runs.
4. Creating the token again removes every queued cancellation of it. Later ones are dropped until the writer takes the creation.

The service may sleep only if there is no cancelled read to drop, no parked read with room in the pool, no input it could take, and no deadline that rule 1 allows to run. The invariants state this separately from the order of a turn.

## Setup

The pool has one worker and one waiting place, both taken. The input queue holds two messages. Call 1 creates the stream `"7"` and is due at tick 1. Call 2 is an ordinary request due at tick 2. The clock stops at tick 2.

| Action | Production code |
| --- | --- |
| `Serve` | `start_limits`, `next_limit` and `advance`, as in one turn of `Execution.run` |
| `AskRead`, `CancelRead`, `StopStream`, `Reply` | `offer_at` with the JSON message and the model's time |
| `Return` | `compute_read` and `finish_read` for the running read, then `take_read` |
| `Write` | `next_output` |
| `Tick` | None. The test supplies every time that affects a result. |

After each action the test derives the model's state from the queue, the held job, the pool, the pending calls, the handler calls and the output. It also requires queued bytes to match the queue, one `$/cancelRequest` for each timeout, at most one reply to the cancelled read, and a wake for the input thread when a turn frees queue space.

A sleeping service wakes for a signal or for the deadline it went to sleep with. A signal that arrives while it is awake counts as already spent, because it may belong to a message it has just taken. `Serve` is also offered to a sleeping service, where it must change nothing.

## Result

`heme.timer_reuse_coverage()` is test-only and replays 1,950 states and 6,354 transitions, with depth 14 and 14 goals. The goals include parking a read exactly at a deadline and after it, sleeping legitimately behind earlier input, a deadline beside an already parked read, and reuse of the token freeing a full queue.

A second test gives the model each of the two old mistakes. The invariants reject both. In a copy of the source, each change below also makes the replay fail at `Serve`:

| Function | Change |
| --- | --- |
| `advance` | Always return `.Idle` after parking (the first bug) |
| `queue_creation` | Empty a stale cancellation but leave it queued (the second bug) |
| `advance` | Return `.Idle` when parking exactly at the deadline |
| `advance` | Skip a deadline that is exactly due beside a parked read |
| `advance` | Run a deadline beside a parked read despite earlier input |
| `advance` | Stay awake for a deadline that earlier input holds back |
| `parked_call` | Run a deadline before dropping a cancelled read |
| `queue_creation` | Skip the message after a removed one |
| `queue_creation` | Keep counting the bytes of removed messages |
| `send_output` | Do not wake the input thread after a creation |

## Limits

- This covers one read, two deadlines, one reuse and a queue of two. It is not a proof for other sizes.
- Time stops at the second deadline, so only the first one is ever overdue. The second runs exactly when due.
- `Execution.run` and `wait_for_work` are not called. The test repeats their loop and their choice of alarm, so a mistake there would go unnoticed. A [threaded test](../heme/execution/read_deadlines_tests.blood) runs the real loop.
- Actions are atomic. No threads run, so races inside a turn are outside the model.
- Replies to call 1, replies after a timeout, edits, tight snapshot budgets, full output, shutdown, exit and abort are left to other tests.
- This is a safety check. It shows that the service never sleeps while it owes work, not that a thread gets to run.
- Replay follows one shortest path to each state. Histories that reach the same state could still differ internally.

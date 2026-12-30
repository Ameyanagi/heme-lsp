# Input stalls

The [input stall model](../heme/execution/stall_model_tests.blood) checks when Heme gives up a callback because a message waits for queue space, and what the editor gets. The [deterministic tests](../heme/execution/input_stall_tests.blood) cover chosen sequences and random ones without full output. This model covers every order of a small alphabet, including pauses for full output, a cancellation and a shutdown.

```sh
BLOOD_JOBS=1 blood test --frozen -k 'input stall relief agrees'
```

## The rules

The model counts ticks. `Execution` compares timestamps and shifts them after a pause, so a mistake there makes the two disagree.

1. A held message waits while the queue is full. A tick counts only if output has space. Time before the message was refused never counts.
2. After two counted ticks, `relieve` gives up the running callback, unless it was already told to stop. A request gets one `-32803`. An edit callback only gets its flag.
3. The next callback then has two ticks of its own. A callback that returns also restarts the count.
4. A held shutdown, or a cancellation that waits for output, is not an input stall.
5. Relief never changes what is queued or held.

## Setup

There is one service thread, one queue place and one output place. The editor sends hover 1, edit 1, edit 2 and hover 2 in that order. One `$/cancelRequest` for hover 1 and one shutdown can come anywhere after hover 1. Nothing follows the shutdown.

| Action | Production code |
| --- | --- |
| `Send`, `Retry` | `offer_at`, then `announce_at` if the message is refused |
| `Check` | `announce_at` and `relieve_at`. The action names the exact result that the model expects. |
| `Take`, `Return` | `next_job` and `perform_job` |
| `Flush` | `send_output` with one notification from the running callback |
| `Expire` | `expire_at` with no grace period left |
| `Write` | The locked part of `next_output`. A batch keeps its space until the next `Write`. |
| `Tick` | None. A tick that must not count is 50 times as long as one that does. |

After each action the test derives the state from the queue, the flag, the timestamps, the document, the analyzed texts and the raw replies. It also requires

- at most one reply for each request, with the right code, or the text after exactly the edits that came first
- one publication for each edit, including one whose callback was stopped
- queued bytes that match the queue
- a wake for the writer after new output, for the service after an admission and for the reader after a freed place

`perform_job` and `send_output` read the real clock. The test replaces each time they stored with its own. Two fields, `paused` and `idled`, record history that leaves no trace in `Execution`. The test copies them from the model, so they are not evidence. They keep histories apart that would otherwise be merged.

## Result

`heme.input_stall_coverage()` is test-only and replays 3,212 states and 9,425 transitions, with depth 35 and 19 goals. The replay took 1.2 s natively, 7 s with AddressSanitizer and 12 s with the memory guard on the development machine.

In a copy of the source, each change below makes the replay fail:

| Function | Change |
| --- | --- |
| `track_output` | Count the time while output was full |
| `resumed` | Subtract a pause that began before the wait |
| `relieve_at` | Give up a callback while output is full |
| `relieve_at` | Wait past the limit |
| `relieve_at` | Ignore a pending shutdown |
| `relieve_at` | Leave the clock running after giving up a callback |
| `relieve_at` | Miss the pause that its own reply starts |
| `relieve_at` | Drop the queued message |
| `relieve_at` | Do not wake the writer |
| `give_up_one` | Give up the same callback again |
| `give_up_one` | Send no failure reply, or do not set the flag |
| `fail_running` | Keep the request, so that it is answered twice |
| `failed_reply` | Use the code of a cancellation |
| `offer_at` | Keep the old clock after an admission, or miss a pause |
| `announce_at` | Restart the clock on each call, or time a cancellation |
| `next_job` | Keep the flag of the previous callback |
| `Execution.complete` | Do not restart the clock |
| `send_output` | Miss the pause that a flushed message starts |

Removing `note_progress` from `next_job` goes unnoticed. Taking the only queued message frees the queue, so the wait ends anyway.

## Limits

- This covers a queue of one message, one output place and a limit of two ticks. It is not a proof for other sizes. Byte limits are left to the deterministic tests.
- Parallel reads, a parked read, timer callbacks and progress streams are outside the model.
- Actions are atomic. No threads run, so races are outside the model, and so is a service thread that blocks because output is full.
- `next_output` and the loop in the runner are not called.
- The grace period is reduced to its end. Exit, disconnects, abort and a refused shutdown are left to other tests.
- This is a safety check. It shows what a check does, not that the reader keeps checking.
- Replay follows one shortest path to each state. Histories that reach the same state could still differ internally.

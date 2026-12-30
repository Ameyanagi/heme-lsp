# Alarms and host events

[Alarms and host events](background-work.md) let the service run without a message from the editor. That raises new questions about order, sleep and the end of a session. Each has its own check.

| Question | Check |
| --- | --- |
| Who goes next, and when may the service sleep? | [Alarm model](../heme/execution/alarms_model_tests.blood) |
| Which events run, and which does the end of a session discard? | [Session model](../heme/execution/host_events_model_tests.blood) |
| Can a refused retry allocate another large payload or wake the service? | [Encoding and queue tests](../heme/execution/event_value_tests.blood) for escaping, a full queue, a racing post and faulty serializers |
| Does an event keep its place when many messages leave the queue? | [Random queue test](../heme/execution/host_events_tests.blood) against an independent list |
| Do reads during a slow analysis wait for an event ahead of them? | [Model for reads during analysis](../heme/execution/offer_reads_model_tests.blood) |
| Does a provider that waits for a pause always catch up? | [Debounce model](../verification/debounce_tests.blood), only through the public API |
| Do real threads keep the promises? | [Threaded tests](../runner/serve_execution_tests.blood), also with ThreadSanitizer |

```sh
BLOOD_JOBS=2 blood test --frozen -k 'alarms agree with the model' -k 'host events agree with the model' -k 'debounced checks'
BLOOD_JOBS=2 blood test --frozen --tsan --tag threads
```

## Alarms beside edits, events and a parked read

Whatever happens takes the next place in one line: a message when it is admitted, an event when it is posted, an alarm when its time has come. The input queue holds two messages and the list of events one. The read pool starts full, so the only read of the model is parked until a worker returns. Every edit sets two alarms, `check` for one tick and `index` for two. The event cancels `index`.

The invariants do not mention how a turn is chosen.

1. The service never sleeps beside work that it could do, or beside an alarm whose time has not started.
2. Edited text has been checked, or an alarm is still going to check it.
3. At most one alarm runs before a message, an event or a read that could go.

The replay covers 6,534 states and 27,388 transitions with 16 goals. After each action the test derives the state of the model from the real queue, events, alarms, read pool and callbacks.

The same graph proves that work finishes. Edited text gets checked, `index` settles and the parked read gets a worker, **even if the host posts forever**. This needs a service that keeps taking turns, a clock that advances, a running read that returns and an editor that stops typing at some point. Without any one of them Blood finds a loop of events that breaks a promise. The test repeats these ten loops on Heme. One of them is the limit named in the guide: an edit before every check postpones the check forever.

## Host events in a session

The editor asks for a shutdown too early and gets a refusal. Then it sends `initialize`, `initialized`, two edits with a request between them, and a second shutdown. It may take back the request while it waits, and it may exit or hang up at any moment. The end of the grace period also answers the request. Meanwhile the host posts up to three events, of which two can wait.

1. An event runs after exactly those edits that were admitted before it.
2. No event overtakes another.
3. None is lost while the session is open, and none waits once it is over.

The replay covers 6,312 states and 19,776 transitions with 20 goals. They include an event from before `initialize`, a request that is taken back from ahead of an event, a refused shutdown that keeps a waiting event, and every way to end a session with events left.

Each event remembers the last message admitted before it, so it keeps its place whichever messages leave the queue. A random test with the `interleaving` tag repeats this with up to twelve messages. Requests and old progress cancellations leave from the middle, and an independent list says who comes next.

## A provider that waits for a pause

Two pages open and close, and one of them is edited and saved. New rules from the host check every open page again. A page is checked after two quiet ticks and at once on a save. The test looks only at what the editor receives. To learn how long an alarm still waits, it lets a copy of the editor run ahead.

1. Once no check is pending, the editor shows the result for the current text and the current rules.
2. A closed page shows no result and is not checked.
3. No action checks a page twice.

The replay covers 444 states and 2,592 transitions with 10 goals. The same model with one page has 52 states and 252 transitions, and also runs in the interpreter.

## Mistakes that the checks notice

Each model has a second test with built-in mistakes. It requires the exact shortest sequence that shows each one, such as a post that wakes nobody, an edit that does not restart the time, an event that lets a later message pass, or a save that leaves its alarm set.

In a copy of the source, each change below makes one of the tests fail.

| Function | Change |
| --- | --- |
| `post_at` | Do not wake the service |
| `post_at` | Accept a post after the editor has left, or one event too many, or any size |
| `post_at`, `event_next` | Run an event before the message ahead of it, after the one behind it, or before the session has started |
| `take_event` | Keep counting the bytes of a finished event |
| `close_events` | Accept posts after an answered shutdown |
| `complete_at` | Discard events after a refused shutdown |
| `next_job` | Run events after the grace period of a departed editor |
| `Execution.abort`, `finish_output` | Leave events behind |
| `overdue_call` | Run a deadline before an earlier event, or hold it back for one that waits for the start |
| `Client.set_alarm` | Keep the old time of an alarm that is set again, or promise one without a clock |
| `start_alarms` | Run late alarms one after the other while a message waits |
| `next_timed` | Run late alarms in the order they were set, or reverse the order of equal times |
| `next_timed` | Run an alarm before a reply limit with the same time |
| `ring_alarm` | Forget an alarm that its own handler has set again |
| `close_client` | Keep alarms after the session |
| `next_change` | Announce an edit although an event or a parked read goes first |
| `offer_allowed_locked` | Let a worker answer a read although an event is ahead of it |
| `try_admit_prefix_head` | Keep the text pinned for more reads although an event is next |
| `read_offer_policy`, `flush_during_offer` | Stop such reads because an alarm is set |
| `serve_execution_registered` | Accept posts for a session that could not start, or workers with other methods |
| `TestClient.advance` | Leave the clock behind while alarms run |

## Limits

- The bounds are small: two messages, one or two waiting events, two alarms and one read. This is not a proof for other sizes.
- In the models no two things happen at the same time. [Unit tests](../heme/execution/alarms_tests.blood) cover equal times.
- Actions are atomic, so races are outside the models. The threaded tests run many interleavings but not all of them.
- The replays repeat the loop of `Execution.run` and its choice of when to wake. A mistake there would only show in the threaded tests.
- Output pressure and input stalls beside alarms and events are left to the unit tests and the threaded tests.
- The proof that work finishes gives no time limit. A slow callback delays everything behind it.
- Replay follows one shortest path to each state. Histories that reach the same state could still differ internally.

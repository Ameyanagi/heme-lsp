# Work-done progress model

The [progress model](../verification/progress_tests.blood) checks server-initiated work-done progress through the public JSON-RPC wire. Blood's `verify` package explores the finite model, then replays every reachable edge on a fresh server.

```sh
blood test --frozen -k 'server initiated progress'
blood test --frozen --engine vm -k 'server initiated progress'
```

## What it covers

One string token, `"7"`, can be created twice. The model has 34 reachable states and 400 directed transitions. A state holds the stage (new, idle, creating, ready or active), the number of creations and the last wire effect.

The model offers twelve inputs across these groups.

- `initialized`, whose handler creates the first stream. Later copies have no effect.
- Custom requests that create, begin, end or withdraw a stream, and a custom notification that reports progress. Each is offered in every stage, so calls at the wrong time must be refused. The single exception is the bound on creation described below.
- Editor cancellation of token `"7"`, including repeats, and of the unknown integer token `7`.
- Acceptance and rejection of request IDs 1 and 2. In most states these are late, early or repeated replies.

The first acceptance begins the stream inside the response handler. The second leaves it ready for a custom request. The rejection and cancellation handlers also try to use the token, and Heme must refuse.

Each step checks the number and order of messages, the token type, request IDs and progress payloads. Cancelling a pending creation must call the cancellation hook and then finish that call once with a local error. Each probe cancels work on a disposable server copy. The pending count and the presence of an end message distinguish a pending create, a ready token and an active stream. The next create must return a fresh ID after `initialized`. This checks token cleanup with two wire calls per observation.

## Negative controls

The test adapter deliberately introduces two faults. Each must produce an exact `Edge` witness.

| Fault | Witness |
| --- | --- |
| A late reply is matched to the reused token instead of its request ID | `Initialized`, `Cancel`, `Create`, `Accept1` |
| The closing `end` is lost when the editor cancels an active stream | `Initialized`, `Accept1`, `Cancel` |

## Limits

- Request IDs always increase, so the model stops offering a new creation from the idle stage after the second one. It does not cover longer histories.
- There is only one live token. Interleaved streams, the 64-token limit and full queues are outside the model.
- Payloads are fixed. Percentage rules, cancel button changes, malformed creation replies and malformed tokens are outside the model.
- Tokens supplied by the editor with a request, partial results, shutdown, exit and the concurrent runner are outside the model.
- Conformance replays one shortest path to each state. Histories that reach the same state could still differ internally.
- This is a safety check. It does not show that an editor replies or that a service ends its stream.
- Conformance and its negative controls are separate tests because together they exceed the VM's step budget for one test. A larger alphabet or a third creation may need another split.

The [session tests](../heme/session/client_progress_tests.blood) cover percentage rules, malformed replies and queue limits with fixed examples.

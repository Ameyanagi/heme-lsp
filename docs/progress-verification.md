# Progress models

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

## Tokens carried by editor requests

The [request token model](../verification/request_tokens_tests.blood) uses `TestClient` to run real completion requests. The server can reserve integer `7` and string `"7"` independently by sending `window/workDoneProgress/create`. The editor can cancel either creation. While an ID is reserved, a request cannot reuse that token for work or a partial result. If a request offers one available token for both purposes, work takes priority.

There are 22 states and 330 transitions. Each state records both pending reservations and the last callback or rejection. Every state offers four reservation and cancellation actions, all nine combinations of absent, integer and string tokens, a malformed work token and a repeated partial token. The adapter checks the pending count, the creation request and the tokens visible inside the completion callback. A negative control drops a valid partial token and must fail on the first completion that offers one.

This model stops at pending creations. The work-done model above covers acknowledgement, rejection and active streams. The [Tower fixtures](../verification/tower_conformance_tests.blood) check malformed tokens across provider families, including disabled methods and the boundaries of the signed integer range.

```sh
blood test --frozen verification/request_tokens_tests.blood
```

## Lists in parts

Three independent checks cover [lists that arrive in parts](partial-results.md). The expected JSON comes from the LSP text and never consults Heme's rules.

```sh
blood test --frozen -k 'in parts match every' -k 'streamed decorations match' -k 'random parts'
blood test --frozen -k 'hierarchy parts preserve' -k 'menus in parts'
blood test --frozen verification/partial_stream_tests.blood
```

### Every method and editor

The [search matrices](../verification/partial_lists_tests.blood) compare every message of 2,212 requests with the exact JSON that the editor should get. Each row crosses its editors with seven searches, two batch sizes and a request with and without a token. The searches include an empty page, a page that is the whole list and an item on a line that does not exist.

| Matrix | Requests | Editors and servers |
| --- | ---: | --- |
| Definitions and declarations | 448 | Four forms of `linkSupport` for providers of locations and of links. The other three methods declare the opposite |
| Types and implementations | 448 | The same |
| References, highlights, links and lenses | 336 | Four forms of `tooltipSupport`, with and without a resolver |
| Folds | 672 | Whole lines, `rangeLimit`, labels and listed kinds |
| Hints, inline values and completions, colors, monikers and selections | 196 | Seven methods, including one selection per caret, array-only empty results and the inline completion wrapper |
| Hierarchy follow-ups | 112 | Call direction, call sites, parents, children and lookup data |

The [menu matrices](../verification/choice_pages_tests.blood) check 528 more requests. Both use four batch sizes and an absent, integer or string token. Each case checks notification silence, every progress message and the final response.

- The 384 completion cases vary the number of items, snippet support, shared format and the incomplete flag. Each page must stand on its own without list defaults.
- The 144 action cases vary the kind filter, legacy command support and disabled choices. Only visible choices count toward the page size.

### Random searches

A seeded property draws pages, batch sizes, editors and mistakes for all 20 search methods. The parts, appended in order, must equal the reply without a token. Blood's `verify.check_compare` then repeats this with 512 fixed draws and with six broken references. It must find a difference for each one.

| Broken rule | What the reference expects |
| --- | --- |
| `KeepsLastPart` | The last part replaces the earlier ones |
| `LimitsEachPart` | `rangeLimit` starts again for every part |
| `KeepsLinks` | Only the first part converts links to locations |
| `ForgivesLaterParts` | An invalid item after the first part goes unnoticed |
| `DropsWrapper` | A complete inline completion reply loses the `items` wrapper |
| `NullColors` | A color method sends null for an empty result |

### Requests that follow each other

The [stream model](../verification/partial_stream_tests.blood) runs searches one after another on one connection. A provider finds or misplaces an item, streams, fills the message queue, finishes, gives up or fails, in any order. Each request must start clean, however the last one ended.

| Search | States | Transitions | Required goals |
| --- | ---: | ---: | ---: |
| Folds, in batches of two with a limit of three | 156 | 757 | 17 |
| References without a batch size | 180 | 839 | 14 |

To see the state in the middle of a search, the adapter repeats the search on a copy of the server and asks the provider what it still holds. Five faults on the wire must each produce a counterexample. The checks catch a null reply after a part, a repeated or lost last part, a hidden mistake and a truncated search reported as a success. When the queue fills after a page has left, the provider can finish successfully only if every remaining item fits or the editor has received its requested limit.

### Outside these checks

- A search in the model finds at most four items in one open document.
- The model and the 512 fixed draws run natively. They exceed the step budget of the VM, where the matrices and the property still run.
- Cancellation and delivery during a search depend on the concurrent runner. The [execution tests](../heme/execution/list_stream_tests.blood) cancel before every step of a search, and a threaded test waits for the first page while the search runs.
- [Fixed examples](../heme/features/partial_items_tests.blood) cover full queues, mixed locations and links, repeated and malformed tokens, notifications and unregistered methods.

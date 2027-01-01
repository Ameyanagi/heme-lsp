# Verification strategy

Run from the workspace root with the compiler pinned by `workspace.blood`.

```sh
scripts/fetch.sh
blood check
blood lint
blood test
blood test --engine vm --skip-tag native
blood test --release
```

For quick feedback, run a single test with `blood test -k 'changed-line detection'`. The native, VM and model groups in `scripts/verify.sh` disable the verdict cache and print their ten slowest tests. To time only the portable VM tests, run `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm --skip-tag native --slowest 10`. Test durations include fixture setup. Use the [benchmarks](#benchmarks) to measure a single operation.

For a one-off run, use `scripts/verify.sh --temporary-store` to discard the checkout's verification build data on exit. You can select a suite, for example `scripts/verify.sh --temporary-store models`. See [temporary build storage](#temporary-build-storage) for what stays on disk.

## Measure model coverage

```sh
scripts/verify.sh models
blood test --frozen --tag model --skip-tag native --engine vm
```

CI also [compares the methods and recorded messages with the pinned LSP 3.18 model](protocol-coverage.md#compare-the-report-with-lsp-318) using `scripts/check-protocol.sh`.

The first command runs the model tests and prints three tables. The **Blood models** job publishes all three in its GitHub Actions summary. The second command replays the portable tests in the interpreter. The native reporting tests generate the tables. The concurrency tests also use the scheduler. Both are test-only capabilities.

Both `scripts/verify.sh` and `scripts/verify.sh models` write three reports and a file of sample messages. The [wire report](protocol-coverage.md) lists the methods Heme exchanged. `dist/protocol-samples.json` includes the corresponding messages, replies from both Heme and the test editor, 48 registrations with method-specific options and [37 exchanges that request partial results](protocol-coverage.md#inspect-partial-results). The capability report covers client settings and the model report records explored states and goals. After a successful run, read `dist/model-coverage.json` or download the **model-coverage** artifact from CI. The file contains the same totals, the kind of proof for each model and a list of the required behaviors with their measured hit counts. To see exactly which deadline cases ran, for example, use this optional query.

```sh
jq '.models[] | select(.name == "Editor reply deadlines") | .goals' dist/model-coverage.json
```

A hit is an edge that satisfied the named condition in a completed replay. Several conditions can hold on one edge. These counts describe inputs to the finite model. They say nothing about real-world frequency. An unsuccessful model run clears the local report to prevent a stale result from being mistaken for a pass.

The [reporter](../verification/coverage_tests.blood) and its [shared test helper](../heme_verify/replay.blood) use [Blood's verification library](https://github.com/anomalyco/blood/blob/v0.0.30/pkg/verify/README.md). Each model supplies a transition rule independent of Heme. For conformance, Blood resets the implementation, replays a shortest path to each reachable state and tries each action from there. Rows labelled **refinement** check distinct concrete snapshots of the same abstract state. A successful run has four measurements.

- **States** counts the distinct states the implementation replay reached. A refinement row counts concrete snapshots.
- **Transitions** counts the directed edges checked by `try_conform` or `try_refine`. In a conformance row this must agree with the exhausted model graph. Each refinement checks the expected number of concrete states and edges. Unknown, bounded and sampled verdicts fail this gate.
- **Depth** is the longest shortest path to a state. An edge check also takes the next action.
- **Goals** counts named behaviors witnessed on those edges. A `verify.ReachTracker` registers each goal before the scan. If a goal never occurs the test fails, even when the state and edge counts stay constant. For instance, the overlay model must hide a broken edit and recover on a full replacement.

Totals sum separate configurations. They measure the finite models. They cannot establish a source coverage percentage or the probability of finding a bug. Two histories that reach the same abstract state may leave different hidden state in a server. Keep the randomized tests and real editor checks. Wire method tests and injected faults are separate evidence and do not increase transition counts.

When extending a model, add an observable requirement to its goals, exercise it through the production API, and inspect any count changes. Keep the expected graph size next to the model. Register new configurations in the reporting test and update its expected configuration and goal counts after reviewing the differences. Use a negative control or a source mutation to demonstrate what regression the check detects. The [framing model](framing-verification.md) is a compact example.

### Check when a request can wait forever

The liveness table pairs each guarantee with the assumptions needed for it to hold. For example, even if an editor never replies, a limited call eventually leaves the pending table if the clock advances and the service keeps dispatching. A prompt without a deadline can stay open indefinitely.

```sh
jq '.liveness[] | select(.name == "Editor reply deadlines") |
    {guarantee, assumptions, counterexamples}' dist/model-coverage.json
```

The [liveness helper](../heme_verify/liveness.blood) uses `verify.Temporal` and requires an exhaustive graph with at least one fair execution. Each assumption names an action that must eventually run if it remains enabled. Each promise must be outstanding in at least one state. The hit counts on promises measure those states. The counts on assumptions measure transitions where the named action changes state.

The tests then remove assumptions or change the promise. A counterexample includes a finite `prefix` and a nonempty `cycle` of events that can repeat forever. The tests replay each prefix and two cycles on Heme. A failed proof alone gives no such evidence. The [read pool analysis](read-liveness.md) also checks recovery once missing workers or providers resume. These results reuse the safety graphs, so the transition total stays the same.

### Check editor capabilities

The editor capability table records inputs checked against Heme's public API. For example, the [code action test](../heme/features/action_resolution_tests.blood) varies the editor's support for resolving edits and commands. It checks which properties Heme sends immediately, which it may defer, and what happens when the editor asks for the rest. To inspect this group in the same CI artifact, use

```sh
jq '.matrices[] | select(.name == "Deferred edits and commands") | .goals' dist/capability-coverage.json
```

Declare expected conditions with [`heme_verify.Matrix`](../heme_verify/matrix.blood) before enumerating inputs. Use `.Reachable` for a path the test must exercise and `.Always` for a condition that must hold every time it is observed. Count an input with `case_checked()` after all its assertions, including on paths where Heme refuses a request. Pass the expected number of cases to `finish`. Use `expect_each(name)` for an invariant that must be checked on every input. A missing case, unobserved condition or failed invariant fails the test. Add the matrix to the reporter and review the new totals.

The capability report uses schema version 2. For each goal, `inputs` counts
cases in which the goal was observed. `hits` counts all observations. For
example, the completion tests check three items in every menu, so the
early values check has 720 hits on 240 inputs. A goal with `each: true`
must cover every case in its own matrix. `checked_on_each_input` counts
these required goals across the report. A repeated observation never
covers a skipped case.

The [dynamic provider matrix](../verification/registration_options_tests.blood) toggles editor support for each of 42 provider families. On all 84 inputs it compares the entire initialization capability object, the registration method and the exact option payload or absence of a request. A portable test compares the options of all 42 providers in one batch.

The [document sync matrix](../verification/document_sync_tests.blood) checks 24 static cases and 72 dynamic cases. It checks the three subscription IDs and selectors, verifies that save notifications stay independent, and follows both registration and removal replies. An early or repeated reply must leave the other request alone.

The [registration model](../verification/registration_tests.blood) checks two independent registration IDs through installation, removal, cancellation, late replies and shutdown. Its 17 states and 241 transitions include cases where only one ID remains active. A negative control treats a refusal as an acceptance and must produce a counterexample.

The [document opening model](../verification/open_fields_tests.blood) explores 7 states and 245 transitions. From every state it tries all 24 field orders and 11 other inputs, including a filtered language, duplicate fields, a damaged UTF-16 unit, a second target and a close. It observes both the readable snapshot and which files are eligible for closed-file edits. Accepting a duplicate version must produce a one-step counterexample.

```sh
jq '.matrices[] | select(.name == "Completion promises") | .goals[] | select(.each)' dist/capability-coverage.json
```

The [pending change model](../heme/execution/pending_change_model_tests.blood) covers 227 states and 605 transitions. It checks newer, stale and empty edits around a hover, including cancellation that removes the hover from the queue. Looking past a live hover gives a three-step counterexample.

The [parallel read outcomes model](../heme/execution/read_outcome_model_tests.blood) covers 2,078 states and 4,482 transitions across worker answers, provider errors, cancellations, input stall relief, reused IDs beside stale workers, parked reads and shutdown ordering. It checks that pending completions never exceed the read pool capacity, late stale worker returns never emit duplicate outcomes and `shutdown` runs only after every handed-off read's `after_handoff` callback has been delivered. Negative controls verify that early shutdown, late duplicate outcomes and dropped observer deliveries are caught.

The [model for reads during analysis](../heme/execution/offer_reads_model_tests.blood) covers 1,021 states and 2,420 transitions at depth 15, with 19 required goals. One worker, one waiting slot and a zero byte budget force two revisions to take turns. Six negative controls let reads cross an edit, a malformed request or a host event, ignore the snapshot limit or retain an offer after a host event takes the front of the queue or the analyzer returns. [Completion tests](../heme/execution/offer_completion_tests.blood) check the same trigger, retry policy and resolver behavior for a queued request and one arriving during analysis.

In the [duplex test](../runner/offer_reads_tests.blood) the analyzer waits for an edit that the editor sends only after receiving hover. Separate timing runs measure a 200 ms delay and a CPU-bound scan. Run `blood test --frozen --release --show-output -k 'offered reads measure hover latency'` to compare them with ordinary dispatch.

The [checked reads matrix](../verification/checked_reads_tests.blood) tries 256
ways to register hover and document symbols across `Handlers` and `Reads`,
including missing providers, duplicate registrations, labels, batching and
progress. It checks validation and construction against independent rules
on every input. For all 17 valid combinations it inspects the initialization
reply and exercises the registered providers through a serial test client.
The [cross-file model](../heme/execution/snapshot_model_tests.blood) checks 105 states and 325 transitions. Two hovers can share an index or straddle an edit to a dependency. The model compares the exact dependency observed, build count, live and cached indexes, cancellation and late returns. It rejects using the latest index on an older request and dropping a cancelled worker's pin before return.

The [structure read matrix](../verification/structure_reads_tests.blood) checks 432 requests and their notification forms. It compares folding ranges, selection ranges, linked editing, monikers and both hierarchy preparations across three encodings with an ordinary handler, a document read, an indexed read or no provider. The [handoff tests](../heme/execution/structure_handoff_tests.blood) compare complete replies across edits, cancellation and inline fallback. The [hierarchy tests](../heme/execution/hierarchy_handoff_tests.blood) also check that both follow-up directions use the same dynamic registration as preparation.

The [assist read matrices](../verification/assist_reads_tests.blood) use the [same request checks](../verification/read_contract_tests.blood). The first covers 2,880 combinations of link tooltips, independent link and lens resolvers, both color methods and inline completions. The second covers 2,304 signature help requests. It varies all 32 combinations of context, documentation format, offset labels, per-signature selection and explicit inactivity. The expected document columns for `水🔬` vary by encoding. The parameter label for `🔬` in `f(🔬)` always spans UTF-16 offsets `[2,4]` when the editor accepts offsets.

The [semantic read matrix](../verification/semantic_reads_tests.blood) checks 840 requests and their notification forms. Seven editor offers vary full, delta and range support, formats, vocabulary and lazy hint resolution. Each runs with no providers, service handlers, document reads and indexed reads. The [handoff tests](../heme/execution/semantic_handoff_tests.blood) compare complete replies across revisions and exercise cancellation and dynamic registration. The `bench_worker_tokens_` benchmarks measure warmed request handling from admission through the response queue with two or 16,384 token types. They exclude transport and thread scheduling.

The [parallel navigation matrix](../verification/checked_reads_tests.blood) exercises 144 combinations across `definition`, `references`, `document_highlight`, `declaration`, `type_definition` and `implementation`, covering `Handlers`, `Reads`, `SnapshotReads<I>`, duplicate conflicts, work-done refusal, dynamic registration, `linkSupport` negotiation and `include_declaration`. The [parallel indexed navigation model](../heme/execution/navigation_model_tests.blood) explores 577 states and 2,205 transitions with dynamically registered `definition` (`linkSupport: true`), static `references` (`includeDeclaration` false/true), a target-file edit, shared snapshot reuse, cancellation and dynamic unregistration. Its negative controls reject dropping `linkSupport`, ignoring `includeDeclaration` and observing a newer target revision.

The [parallel fixture](../tests/cancellation/parallel.blood) exercises actual workers.

The [local action matrix](../verification/local_actions_tests.blood) checks 256 combinations of registration, editor capabilities, preferred support, explicit fallback permission and edit shape. Its expected bytes cover both workspace edit formats, command preservation, validation failures and notification silence. The `bench_action_menu_` pair measures requests returning one or 128 versioned fixes, including document lookups, preparation and serialization.

The [action tag and help matrix](../verification/action_presentation_tests.blood)
combines 11 forms of `tagSupport` with 6 forms of `documentationSupport`
for five kinds of editor, with startup and dynamic registration. On all
660 inputs it compares the complete provider options and the complete
list of actions with bytes written in the test. If the editor can resolve
an action, the test also returns a tag that the editor cannot have
received. Heme must refuse it without calling the resolver.

The [workspace snippet edit and capability matrices](../verification/snippet_edit_tests.blood)
cover 214 editor-and-route combinations for LSP 3.18 `SnippetTextEdit`
(strict edits, plain fallbacks, informational and confirming annotations,
file operations, Neovim confirmation safety and legacy single-document
rename fallback across all six workspace edit routes) and 360 capability
combinations across all seven `WorkspaceEditClientCapabilities` fields
including malformed and duplicate siblings. Every case compares the
complete wire payload or refusal against an independent specification
oracle and checks agreement across all capability getters.

The [workspace tracking matrix](../verification/project_tracking_tests.blood)
checks 200 combinations of configuration queries, change subscriptions,
folder support and the two tracking options. It checks the registration
payloads, request IDs and resulting settings. The [project model](../verification/project_tests.blood)
replays the same 144 transitions with callbacks and again with tracking
alone. Negative controls drop a configuration reset or a root removal.

The [dynamic trigger matrix](../verification/provider_trigger_tests.blood)
checks 144 batches with three providers each. It compares the complete
registration options with expected JSON, including omitted and empty
lists, a language selector, progress support and completion resolution.

The **Completion promises** matrix checks all 15 nonempty subsets of
detail, documentation, imports and commands against the 16 subsets an
editor can resolve. Its 240 cases check what appears on all three offered
items, which properties the resolver sees, whether the client keeps
resolution data, and the result after one item is selected. The editor's
support and the provider's promises determine the expected answer
independently of Heme's data stamp.

The [completion scheduling matrix](../heme/execution/completion_read_tests.blood)
compares both read signatures against an ordinary handler. Its 1,024 inputs
cross the default resolver and all 15 explicit field declarations with the
16 editor property sets, with and without Neovim's restrictions. Each case
checks where the list ran, the provider's view of the editor, the advertised
capability, both wire replies and the exact fields passed to the resolver.

The [completion model](completion-verification.md) exercises eight required behaviors, including resolving an item after its document closes and reopens at the same version. The [diagnostic format matrix](../verification/diagnostic_markup_tests.blood) independently checks 25 combinations of push and pull capabilities against 20 required behaviors. It is a parameterized test and contributes no states to the graph totals.

The [pull diagnostics model](pull-verification.md) checks document and workspace results as text changes, becomes unreadable, or is closed and reopened. It exercises both cached replies and new results. The provider owns the result IDs.

The [input stall model](input-stall-verification.md) checks a full input queue while a reader holds one message. Its clock pauses during output backpressure. The replay checks which callback is signalled and what happens to earlier edits and late replies when a cancellation or shutdown arrives.

The [duplex stream model](../verification/duplex_tests.blood) replays both directions of an in-process [transport](transports.md) with a two-byte limit. Its 38 states and 228 transitions cover partial writes, backpressure, closure, draining and reverse traffic. The negative control discards an unread byte on writer close. Blood finds the two-event witness `WriteOne` then `CloseWriter`. Separate threaded tests exercise blocked waiters, socket readiness and cancellation.

The [socket model](../runner/net/model_tests.blood) runs every trace on a new Unix-domain connection and compares what the runner and the editor see. The kernel's buffer is the output queue. Its 52 states and 292 transitions cover full and drained sockets, input, half-closes and departures in every order. One negative control counts a partial write as complete and fails after a single `Fill`. The other takes a hangup for the end of input and loses the text sent before `EndInput`. The [session tests](../runner/net/session_tests.blood) run whole servers over TCP and Unix-domain sockets while the editor stalls, disappears, sends single bytes or damages a frame.

The [timer and progress model](timer-reuse-verification.md) checks what the service does when a full pool holds a read and a progress token is reused. Its negative controls reproduce a missed wake and the stale cancellation that blocked a second timeout.

The [alarm, host event and debounce models](background-verification.md) check what runs without a message from the editor. They cover its order among edits and a parked read, what the end of a session discards, and a provider that checks after a pause in typing. Two alarms never run back to back while a message waits, and edited text still gets checked if the host posts forever.

The [direct round-trip model](../heme/features/roundtrip_model_tests.blood) checks reused numeric and string IDs, cancellation, late responses, shutdown and exit. The [concurrent model](../heme/execution/roundtrip_model_tests.blood) checks 178 states and 684 transitions with a controlled clock. It compares wire replies with provider cleanup and the observer's final outcome. The reader can cancel a command before the service reports it. With a deadline and weak fairness of the clock and service, the command eventually settles, its observer runs and its continuation resumes unless the session ends. The negative controls drop a pending command or an observation and replay counterexamples without each fairness assumption and without the deadline.

The [editor timeout model](../heme/execution/reply_limits_tests.blood) checks the actual queue with a controlled clock. Two requests share a queue of two replies. The first expires at tick two and the second can wait indefinitely. A reply that enters before the deadline wins even if the service runs late. The graph has 608 states and 1,792 transitions. A separate liveness proof requires both the clock and service to keep advancing. Removing either assumption produces a counterexample.

The [progress matrix](../verification/work_done_tests.blood) requires all 30 eligible providers to be advertised when requested, verifies both ways of attaching options and checks that editors restricted to a boolean keep their boolean. These 33 obligations and the diagnostic format matrix run with the model suite but remain separate from the graph totals.

Eight matrices check [lists that arrive in parts](progress-verification.md#lists-in-parts). They compare 2,740 requests against expected JSON, including hierarchy follow-ups, completions and code actions. A transition model replays consecutive searches on one connection. The appended parts must equal the ordinary reply.

The [read preferences matrix](../verification/read_support_tests.blood) crosses all 16 combinations of location link support with four hover, outline and completion profiles. It compares the initialization callback with a read provider and the actual encoded hover, including escaped duplicate keys and malformed options.

The [stale request matrix](../verification/general_support_tests.blood) checks 80 combinations of the cancellation flag and retry list. It compares the cached and uncached answers for two standard methods and an extension, then checks the actual hover and outline replies. [Worker tests](../heme/execution/stale_request_tests.blood) keep an older snapshot live through an edit, cancel a later request and exercise a cached project index.

## Testing a language service

To check a capability matrix or replay a table of expected transitions in a separate repository, [add `heme_verify` as a test dependency](verify-provider.md).

Use `heme.TestClient` in sibling tests when the behavior is visible to an editor. The [README example](../README.md#test-the-handler-without-launching-an-editor) runs in a clean package with no direct dependency on the JSON-RPC package. Both the consumer and the example run on the native and VM engines in `scripts/test-consumer.sh`.

- Start the client from the real server constructor. Inspect `capabilities()` and `server_info()` to check registration.
- Use `open`, `change`, `replace` and `close`. The client maintains its own per-document versions. Each change range uses the text produced by the previous change in the batch.
- Read `messages()` before sending another message. `diagnostics(uri)` returns the last publication for that URI from this one action. An empty list clears existing diagnostics. No publication means the editor should keep the old ones.
- Use `code_actions` at a span or `code_actions_with` for a specific kind, trigger and set of diagnostic hints. Check the offered titles and use `apply_action` on the selected item. The [consumer test](../tests/consumer/actions_tests.blood) exercises a stale edit across two documents. Use `apply_edits` to replay simultaneous replacements with original coordinates.
- Use `options.set_capabilities(value)` to supply a complete alternative capability object. Use `flat_symbols` when that editor lacks hierarchical symbols. Decode a log or popup via `client.messages()[i].params<heme.WindowMessage>()?`.
- Check the difference between a missing result, a list with zero matches and `TestError.Rejected`. Use `shutdown()` to check both the shutdown reply and the exit code.
- For custom methods, pass a `std.Json` type to `request` or `notify`. For malformed envelopes or lifecycle violations use `Server.handle` directly.

The in-process client uses Heme's JSON shapes and dispatcher. A separate std-only [peer](../checks/peer.blood) checks framing, wire data and process exit without importing Heme. Keep both sets of tests.

## Layers and evidence

1. Sibling `*_tests.blood` files exercise each package boundary and include small regression examples. Seeded `std.Tape` tests check frame fragmentation, Unicode coordinate conversions, reconstruction from changed lines and simultaneous edits in all three encodings. Retain a deterministic example for any defect found during shrinking.
2. The [lifecycle model](../verification/lifecycle_tests.blood) lives in a separate package. It drives only the public API and probes a disposable copy of the server. Blood's `verify` package explores the finite model and replays every reachable edge on a fresh implementation.
3. Native integration tests exercise process exit, framing, invalid payload recovery, Unicode edit traces and real editor behavior. A clean consumer must type-check, build and run outside the original workspace.
4. Release measurements report quantiles and input sizes. Correctness checks remain deterministic. Changes to algorithms should include matched measurements and an account of any regressions.

## Lifecycle model

There are six abstract connection phases including both exit statuses. The model also records the previous output class. Its ten inputs are initialization, malformed initialization, the initialized notification, hover, an unknown method, cancellation, shutdown, exit, an unmatched response and malformed JSON. Requests use both string and numeric IDs.

The model has 20 reachable combinations of phase and last output, with 200 directed transitions. Check the exact counts and require an exhausted graph. Every step checks the number of outputs, ID type and value, JSON-RPC version, error or result shape, error code and observed connection phase. The negative control drops a successful shutdown reply. The test requires a replayable counterexample with exactly two steps, `Initialize` then `Shutdown`. After Heme answers the initialize request, it accepts shutdown even if the editor has yet to send the initialized notification. The model expects one null result with numeric ID 7. The faulty adapter records silence. A bounded or inconclusive result cannot pass as exhaustive.

Two more runs enable initialization and shutdown hooks. Each adds an initialization refusal, reaching 21 states and 231 transitions. One hook configuration succeeds at cleanup and the other returns an error. Both enter the stopping phase. Removing a hook or swallowing an error must cause a mismatch.

Run the public protocol models with `blood test --frozen --tag model`. The lifecycle test lives in [verification/lifecycle_tests.blood](../verification/lifecycle_tests.blood). Read `step` for the rules, `apply` for what goes through the server and `observe` for the checks visible to an editor.

This is exhaustive for the declared abstraction. It does not prove arbitrary handlers correct, cover all JSON values or establish real transport liveness. Keep differential, native and editor tests alongside it. When introducing a new lifecycle event, update the model, negative example and graph counts together after reviewing the newly reachable behavior.

## Compare semantic token edits with a reference editor

Run `blood test -k 'semantic splice replay'` to [test semantic token edits](../heme/features/semantic_splice_tests.blood).
Blood's `verify.check_compare` draws 512 batches using a fixed seed.
Heme sorts the edits once. The reference editor visits every gap in the
original integer array and scans all edits there. They must reject the same
inputs or compute the same array. The reference also applies the outgoing
edits and checks that no two start at the same index.

The test requires `.Sampled` with every trial accepted. It then bypasses
the grouping step and requires `verify.breaks` to find a difference.
Blood shrinks a disagreement and prints a replay token on failure. These
samples exercise edit arithmetic, including edits inside a token. They
do not count toward graph coverage or validate document positions.

## Compare action help with a search

Run `blood test -k 'agrees with a search'` to [check which help entries reach an editor](../heme/features/action_documentation_tests.blood).
Blood's `verify.check_compare` draws 768 sets of kinds and entries using
a fixed seed. Heme decides by comparing two kinds. The reference instead
searches for an action that the server can offer and the entry covers.
Both must keep the same entries and accept the same registrations.

The test then puts five mistakes into the reference, one at a time. One
of them treats `quick` as the parent of `quickfix`. `verify.breaks` must
find a difference from Heme each time.

## When two lines look the same to the model

The [edit refinement](../verification/refinement_tests.blood) describes two lines. Each can be empty or contain text. The four abstract states have thirteen possible edits each. A shortest path to a non-empty line inserts `a`. A bug limited to the line break after an emoji could pass all 52 of those checks.

Blood's `verify.Snapshot` saves the actual document, including its line index. `try_refine` visits every combination of two line contents (empty, `a`, `水`, `🔬` or `🔭`) and one line ending (LF, CR or CRLF). This gives 75 concrete states and 975 transitions per position encoding. The test compares exact text, line contents, byte offsets and positions to an independent table. Every edit checks the borrowed text and both endpoints from `Document.byte_change_since`. It also checks that `ByteChange.shift_span` preserves the prefix and moves the suffix of the exact edit. A separate [byte identity test](../heme/text/byte_change_tests.blood) labels each byte and EOF and compares 18,225 edit and span combinations, including reversed spans. Version ordering and stale edits belong to the overlay and rename models.

The negative controls count an emoji as one UTF-16 unit or split the shared three-byte prefix of `🔬` and `🔭`. Checking one path per abstract state misses both faults. Refinement must find the exact witnesses `Left(Scope)`, `Between(Lf)` and `Left(Scope)`, `Left(Telescope)`. Run `blood test --frozen -k 'refinement finds'` to check the counterexamples.

## Queue ordering under cancellation

The [parallel read models](read-verification.md) exercise two workers, an intervening edit, cancellation and reuse of a request ID. A second run restricts the pool to one retained snapshot. It checks that an old provider holds its place until it returns and that readers can share a revision. Separate stress tests exercise scheduling and deadlines.

The [three cancellation models](queue-verification.md) use small queues to make full input, full output and cancellation reachable. They check that string and integer IDs remain distinct, a cancelled request produces one reply and a later request can reuse an ID. They also check handling of already-cancelled work during document edits and shutdown.

The [linearizability tests](linear-verification.md) run real readers, callbacks, load observations and writes. Blood checks each recorded history against a reference queue, respecting both client order and non-overlapping calls. This explores all four-message scripts at two capacities. Thread schedules are sampled. A history that exceeds the search budget fails the test. History counts are separate from graph edge counts.

## Diagnostic retries

The [publication model](../verification/publication_retry_tests.blood) explores 20 reachable states and 180 transitions. Two analyzers can add or withdraw a finding. A job can capture the document, wait while it closes and reopens at version 1, then attempt to publish with zero, 255 or 256 log messages ahead of it. The test editor checks every log, the publication or its absence, and both retained findings after each action.

Eight required transitions cover the last available slot, retry after a refusal, clearing an empty result and checking stale snapshots before queue limits. Two negative controls lose stored results on a full queue or silently rebind a stale job to the latest snapshot. Each produces a two-step counterexample.

## When an editor call can stay pending

The [liveness test](../verification/client_liveness_tests.blood) reuses the two-call [client model](../verification/client_tests.blood). It asks a different question about the same graph. Will both pending slots eventually be released and stay free?

The model assumes that each continuously pending call eventually receives an identifiable reply or a local cancellation. Shutdown and exit also clear the calls. Under those assumptions `verify.Temporal` proves eventual release for the two existing calls. The test removes each assumption in turn. Blood must then produce a counterexample made of a prefix and a repeating cycle. It replays that prefix and two cycles against a real Heme session, probes the live IDs and checks that exactly the unanswered call remains.

This is a conditional property of this model. It gives no wall-clock guarantee. An unresponsive editor can keep an unanswered call pending. Run `blood test --frozen -k 'fair delivery'` to inspect this case. The same states and transitions already appear in the editor request counts.

[Read pool liveness](read-liveness.md) asks the same kind of question about parallel reads. It lists who must keep acting for every read to get its reply and release its snapshot.

## Incremental document model

The [overlay model](../verification/overlay_tests.blood) exercises the modular constructor through its public API. It has 21 reachable states and 399 directed transitions. The inputs include open, a valid UTF-16 edit, an edit splitting a surrogate pair, a malformed batch alongside an unpaired UTF-16 unit, an unrelated trace notification with a lone unit, a foreign language open, damaged open metadata, a close with a damaged envelope, close notifications with and without readable identities, a version jump, an empty batch, full and mixed replacements, close, hover, malformed JSON, initialized and shutdown. It checks exact text, version watermarks, stale-event suppression, recovery, the edits seen before analysis, and the number, type and version of outgoing notifications. A parse error and a diagnostic clear may legitimately occur in the same step.

The lifecycle model uses a hover-only service and no open documents. The overlay model uses one tracked URI, a second excluded URI, three versions and a fixed set of messages. The checker resets a fresh implementation and replays a shortest prefix and each offered edge. Histories that collapse to the same state may still differ internally. The randomized multi-URI tests complement this check.

## Rename across open files

The [edit model](../verification/rename_tests.blood) proposes a two-file rename, then accepts it, writes either file, reopens a file with the original text and version, or writes an unrelated file. A proposal remains available for a second attempt. The model tracks content and freshness without consulting version numbers or implementation revision counters. It has 22 reachable states and 154 directed transitions. Every edge runs through the public test client and checks both target contents. A failed acceptance must leave both version numbers unchanged.

The model covers the effects of these seven editor operations on two named targets and a third independent buffer. The client tests also exercise arbitrary positions, encodings, fallback edits and refusal cases. Each mutation test explicitly sets `BLOOD_NO_VERDICT_CACHE=1` for both executions so a reused baseline cannot count as a new run.

## Edits that include a closed file

The [closed-file model](closed-verification.md) exercises a rename across
an open buffer and a file whose text the provider supplied. It checks that
an alias, a newer open, a hidden buffer or an inconsistent input cannot
leave the test client with half a rename. Disk writes and buffers the
editor never announced are [outside this model](closed-files.md).

Two [hidden buffer models](hidden-verification.md) replay the same
edits when the server has no notebook support and when it filters out
those notebooks. They check that closing one view of a file leaves other
views protected, including when a message is damaged.

## Server-initiated progress

The [work-done progress model](progress-verification.md) covers 34 states and 400 transitions, including cancellation, token reuse and replies to an earlier creation. The verification checks the exact counterexamples for two deliberately faulty adapters. Progress delivered during a running callback is covered separately by native execution tests. The [token reuse tests](../heme/execution/progress_reuse_tests.blood) replay all 8,192 combinations of polling, flushing, writing, recreating a stream and cancelling it at each of seven points.

## Cancellation and execution

The [execution tests](../heme/execution/execution_tests.blood) place each cancellation in each queue state and after an id is reused. No timing is involved. The `interleaving` test compares random sequences of admissions, cancellations and completions with an independent list of who owes which reply, including output order. The [thread test](../runner/execution_tests.blood) races three threads over queues of four and three messages, requires exactly one reply per request, and also runs under ThreadSanitizer. These tests are native only, because the Blood VM refuses atomics.

The [input stall tests](../heme/execution/input_stall_tests.blood) control the clock. They check who is given up and when, what restarts or pauses the limit, and that random stalls lose, repeat or reorder nothing. Both native peers repeat this with a silent client and open stdin.

The [parallel peer](../checks/parallel.blood) checks that a second request can finish first, cancellation frees the request ID even when a worker keeps running, and backpressure, large replies and shutdown preserve message boundaries. The peer also fills every worker and waiting slot, recreates a progress token after timeout, then stays silent until the second timeout arrives. The memory job repeats these checks against the instrumented runner and replays Unicode edit sequences against the mirror server. [Deadline tests](../heme/execution/read_deadlines_tests.blood) also hold a read open while an independent editor request times out.

The [native peer](../checks/cancellation.blood) drives the [fixture server](../tests/cancellation/main.blood) over real pipes with a time limit on every step. It covers a callback that observes its cancellation, one that ignores it for 700 ms, string and numeric ids, reuse, shutdown, exit and EOF during a callback with stdin open, a broken frame, a hangup behind a full queue, a shutdown and an exit behind a queue full by count or by size, a shutdown, an exit, cancellations and edits still unread behind one more message, 1 MiB replies to a slow client, and a client that stops reading. The mirror program repeats the edit traces through the queue.

```sh
blood build --release cancellation_fixture.main -o cancellation-fixture
./heme-checks cancellation ./cancellation-fixture
blood build --release cancellation_fixture.parallel.main -o parallel-fixture
./heme-checks parallel ./parallel-fixture
blood test --release --seeds 4096 --tag interleaving
blood test --tsan --tag threads
```

## External checks

For a complete edit and navigation cycle with a downstream analyzer, see [the Python workload and cancellation benchmark](workload.md). Run `scripts/bench-workload.sh > workload.json` after fetching dependencies.

```sh
blood build --release example.main -o notes-lsp
blood build --release checks.main -o heme-checks
./heme-checks protocol ./notes-lsp
./heme-checks edits ./notes-lsp
scripts/test-consumer.sh
./heme-checks bench ./notes-lsp
```

The [stdio suite](../checks/protocol.blood) sends both a single oversized string and thousands of smaller strings that together cross the dispatch limit. It also sends a 16 MiB object key before the method and ID. The peer checks the lifecycle error before initialization, exact IDs on damaged methods, notification silence, and a successful hover on an unrelated document.

The [Quick Fix probe](../checks/actions.blood) negotiates edit support over stdio, inspects the diagnostic, URI, version, UTF-16 endpoints and filtered reply, applies the change, then checks for a clean publication. The [Neovim probe](../tests/editors/neovim.lua) explicitly advertises versioned document edits. The [VS Code probe](../editors/vscode/test.cjs) checks native application and undo on saved and untitled documents. It also delays a reply across a language switch and a companion-document edit. The [VS Code provider command](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/api/common/extHostApiCommands.ts#L304-L330) omits associated diagnostics from returned actions, so the wire check covers those fields.

Both editors also accept an entry from the [completion fixture](../tests/completion/main.blood) in an unsaved buffer, next to an emoji and with text after the cursor. The [Neovim test](../tests/editors/neovim-completion.lua) types into an embedded instance, and the [VS Code test](../editors/vscode/completion.cjs) drives the suggest widget. They check the final text, the documentation and the [list defaults](completion.md#large-lists) in the reply. VS Code resolves imports when an entry gets focus and receives the command in the list. Neovim resolves an accepted entry after inserting the word. Its test requires the import and the command [in the original list](resolution.md#editors-that-cannot-resolve-a-property).

The independent Blood peer sends seeded changes over actual pipes. It stores text as Unicode scalars, independently counts the width of each scalar, and compares marker spans and hover results after each batch. The external consumer fetches a separate Git package, builds a mirror service, then checks every resulting string byte for byte. The client never imports Heme's coordinate conversion. Replay a trace with `./heme-checks edits ./notes-lsp FIRST_SEED SEEDS STEPS`. The default run uses four seeds per encoding, 150 batches per seed, two URIs and one to five changes per batch.

The consumer script also builds the [socket entry point](transports.md#serve-a-socket) from the guide as an application of its own. The [editor in its tests](../tests/sockets/editor_tests.blood) connects by path, by port and through an inherited socket, reads a reply of more than 1 MiB and disappears in the middle of another.

### Temporary build storage

Blood normally keeps an incremental compiler store for each checkout in its user cache. With `--temporary-store`, the verification script starts with an empty store for this checkout and removes that store on exit. Your existing checkout store stays intact. The next run will need to rebuild any work that only existed in the temporary store. Blood can still reuse downloaded packages and shared objects. Reports in `dist/` and executables built by the scripts stay available.

The [consumer tests](../scripts/test-consumer.sh), [Python workload](../scripts/bench-workload.sh) and [mutation checks](../checks/mutations.blood) always give their temporary projects separate stores and remove them with the sources. The verification and consumer scripts choose `TMPDIR` when set, then `XDG_CACHE_HOME`, then `$HOME/.cache`. Use a directory outside your checkout. If its path contains spaces or other characters that can break Git URLs, the consumer tests put only the fixture repository in the system temporary directory.

Run `blood cache prune --dry-run` to preview what Blood would reclaim from previous runs. The preview includes other projects that use the same cache.

## Benchmarks

Run `blood bench --frozen -k bench_execution_` to measure [queue admission and dispatch](../heme/execution/queue_cost_tests.blood) for 1, 64 or 1,024 decoded requests. The refill case drains 2,048 requests with a steady backlog for the first half. The cancellation case answers 512 repeated IDs and dispatches the rest. Each run includes the traffic lock and wakeups on one thread. It excludes parsing, provider calls and thread scheduling.

The [worker queue benchmarks](../heme/execution/worker_queue_cost_tests.blood) use one prepared document snapshot and empty output bodies. Run `blood bench --frozen -k bench_worker_queue_` to time the handoff to a worker and the separate delivery of completed reads to an observer. These use the same queue and locking paths on a single thread.

Run `blood bench --frozen -k bench_transport_` for [framing costs](../heme/wire/framing_cost_tests.blood). This measures two header shapes, a burst of 10,000 frames and a warmed writer handling one small reply, 16 notifications or a 512 KiB body. The sink counts bytes and reads the final byte of each chunk. The large-body case measures the cost of handing off borrowed data. Use the stdio suite for actual I/O.

The [long-line list benchmarks](../heme/features/list_cost_tests.blood) time validation and serialization for 2,048 inlay hints, inline values or document colors on a single 224 KiB UTF-16-indexed line. Run `blood bench --frozen -k bench_list_` to include both provider orders. The VM checks ordered lookups without heap allocation and compares mixed ranges with independent byte round trips.

Run `blood bench --frozen -k bench_request_` for [complete in-memory editor requests](../heme/features/request_cost_tests.blood). The fixtures start with an initialized server and a prebuilt request. They cover code actions and action resolution with 100 diagnostics, resolution of a completion with 20 edits, and a list of 256 documented completions with primary edits. The resolve requests have no deferred data, so they measure validation and the echoed response. Each case checks for a successful result before timing. These measurements exclude transport and editor latency.

Use `blood bench --frozen -k bench_snapshot_nearby_` to compare [caret-relative spans](provider-design.md#find-a-token-at-the-caret) with `doc.line_range`. Both look up the same four-byte name after a 28-byte or 224 KiB Unicode prefix. The benchmark times the provider's conversion after dispatch has already located the caret. A [VM budget](../heme/text/caret_tests.blood) also checks that looking up the token and the prefix takes no heap allocations and avoids recounting the line.

Run `blood bench --frozen --json --samples 7 --warmup-ms 50 --min-ms 50` to collect all of the in-process measurements in one build. CI partitions the results by name into `snapshots.json`, `provider-edits.json`, `closed-files.json`, `columns.json` and `providers.json`. The commands below select one group at a time. The stdio and downstream workloads run separately.

The [diagnostic benchmarks](../heme/features/diagnostic_performance_tests.blood) measure direct publication and a retained `DiagnosticSet`. The large cases publish 2,048 findings from 16 analyzers to editors with and without rich fields. Publication includes draining the client buffer. The other cases measure replacing a single source, constructing new findings or pruning 256 current documents. [Wire comparisons](../heme/features/diagnostic_publication_tests.blood) use a derived encoder for the expected bytes. [State comparisons](../heme/features/diagnostic_traces_tests.blood) replay edits, reopenings, limits and cleanup against an independent store. Both use Blood's `verify.check_compare` with 512 trials and six deliberately incorrect alternatives each.

For a service that caches findings, `bench_cached_findings_` compares cloning the same 256 diagnostics on each turn with passing a borrowed slice to `try_publish_diagnostics`. Both paths retain the findings and drain the full notification. The [window benchmarks](../heme/session/client_cost_tests.blood) reuse a connection and measure a short log entry, a long escaped log entry and a prompt with the same long text.

The [index benchmarks](../heme/execution/snapshot_execution_tests.blood) run a cross-file hover on an unchanged index with 1,024 definitions. `bench_snapshot_index_rebuild` allows one oversized read at a time and discards its index on return. `bench_snapshot_index_cached` retains the index. Both step the input, service, worker and output queues in sequence to measure allocation and encoding costs without transport I/O or thread scheduling. The [completion benchmarks](../heme/execution/completion_read_tests.blood) use the same queue boundaries with 1,000 deferred items. A regression test compares the complete response with the inline host and checks the allocation count on a warm index. The [completion model](../heme/execution/completion_model_tests.blood) checks selection, cancellation and edits for three resolution policies with and without an index. A separate [threaded test](../runner/snapshot_reads_tests.blood) races edits, reads and cancellation on two connections.

The [Notes typing burst](../example/burst_tests.blood) queues 20 single-character insertions in a document with 4,096 lines of review text. `bench_snapshot_burst_every` scans after every edit. `bench_snapshot_burst_latest` consults `ctx.has_pending_change()` before scanning. Both include a copy of the starting server, queue admission, dispatch, editing and encoding diagnostics. Input is prebuilt and there is no pipe I/O. A separate test compares the final notifications byte for byte and checks the version and marker range.

The `bench_snapshot_count_` cases measure the rule in the [incremental provider](provider-design.md) on a 1 MiB mixed-script document. Compare a fresh count, a comparison of both snapshots and the supplied editor range. Each sample starts with the snapshots already built. Timing excludes dispatch, editing and map updates. The [byte change tests](../heme/text/byte_change_tests.blood) separately enforce a zero-allocation budget for borrowing changed text.

The [benchmark](../checks/benchmark.blood) times one pre-encoded request at a time through the complete response. It includes Notes analysis and pipe I/O and excludes JSON response validation and editor rendering. The peer checks the diagnostic version, count and exact marker range after each change. It drops ten warm-ups and reports p50, p95, p99 and maximum latency in nanoseconds as a JSON array. For a paired comparison, run the same client once per server executable with the same final batch size argument (default 1,000).

The multiline document ends with a single `TODO` marker after mixed Japanese and ASCII text. The batch scenario replaces equal-width characters on successive lines in a 1 MiB document. The growth scenarios alternate a one-byte name and Japanese text with an emoji across the whole file, in forward and reverse order. They use at most one edit per line. The typing scenario inserts and removes two characters near the end.

When the requested batch size is at least two, the peer also measures two single-line workloads. Each uses at most 11,650 edits and collects 20 samples. Before each measurement, the peer resets the document to a 1 MiB line of 349,524 copies of `猫` followed by `TODO`. `mixed-line` replaces one character every 30 columns in forward order, ending with a newline that moves the marker to the next line. `mixed-reverse` inserts `TODO` at column 2,147,483,647, which clamps to the line end, then replaces the old marker with `DONE`. Only the inserted marker can produce the expected diagnostic. The remaining edits replace evenly spaced characters from right to left with `abc`, preserving the byte length and shifting the marker two UTF-16 units to the right per edit. This isolates the cost of resolving earlier columns from the cost of moving the document suffix.

The [column benchmarks](../verification/coordinates_tests.blood) query a point and an offset near the end of a 30-byte, 5,000-byte or 1,000,000-byte line. Each line repeats ASCII, accented Latin, Japanese and an emoji. The timed loop excludes snapshot construction, transport and analysis. A separate test walks scalars across all alignments to check both conversions. The seeded test in [coordinates_tests.blood](../heme/text/coordinates_tests.blood) also compares backward scans with the lengths of individual input scalars.

The [position cursor benchmarks](../heme/text/position_cursor_tests.blood) visit tokens in both directions on one Unicode line and across adjacent lines. Run `blood bench --frozen -k bench_position_cursor_` to compare them. A separate VM test starts between CR and LF and limits the work of visiting the previous token to 16,000 steps with no heap allocations.

Two groups of snapshot benchmarks isolate range conversion. [`bench_snapshot_edit_span_`](../heme/text/edit_span_tests.blood) measures the byte interval for a ranged editor change. [`bench_snapshot_range_`](../heme/text/coordinates_tests.blood) measures the LSP range for two byte offsets. Each has a short-line control and a replacement after 32,768 repetitions of `🔬水` (224 KiB). `bench_snapshot_edit_span_head` also checks the opposite end of a long line, where the unchanged suffix should stay borrowed. The loops exclude document construction, text replacement, JSON and transport. Tests compare the endpoints to separate lookups and cap the work for a shorter Unicode prefix at 56,000 VM steps with zero heap allocations.

The [snapshot benchmarks](../verification/document_edit_tests.blood) time a single UTF-16 edit on 8 KiB and 1 MiB documents with 64-byte lines. The larger cases vary the position, byte count and line count. Each iteration starts from the same immutable snapshot. The dirty-lines cases compare two prepared snapshots, including first-byte changes on a 1 MiB line with or without following lines. CI stores the samples in `snapshots.json`. A [Blood execution budget](../heme/text/line_change_tests.blood) isolates the comparison after a first-byte edit to a 64 KiB line. It allows 20,000 steps and zero heap allocations, so scanning the unchanged part of that line again breaks the check regardless of machine speed.

The [batch and paste benchmarks](../heme/text/performance_tests.blood) add two inserts almost 1 MiB apart, 10,000 nearby edits and the same 300,000 bytes pasted on one line or across 100,000 CRLF lines. The batch cases include cloning the input changes. Check `heap_bytes_per_iter` as well as `allocs_per_iter`. A single oversized line table can waste memory even when the allocation count stays low. A [native regression test](../heme/text/batch_tests.blood) limits the combined text and index size for 2,048 edits in each order.

Two native tests limit allocations for an early edit and a planned batch in documents with 131,072 line breaks. The fixtures use short inline URIs and language IDs. Longer metadata or many inserted lines may require more allocations.

The [dispatch benchmarks](../verification/dispatch_performance_tests.blood) measure a complete `didOpen` and `didClose` pair through `Server.handle`. They cover short text, a 1 MiB line, and 16,384 lines with Unicode and escaped line endings. A separate allocation check sends a 1 MiB open, full replacement and hover with an extension field. It allows the JSON-RPC envelope, the decoded document where needed and a small margin. An extra full copy of any parameter object exceeds that budget.

`bench_dispatch_change_` adds a `didChange` between a small open and the close. It includes a ranged edit, a 16 KiB replacement and two 1 MiB replacements. All three input messages are built before timing. A [differential test](../heme/session/large_change_tests.blood) pads an unknown field across the 8 KiB decoding threshold and checks the same text, versions, invalidations, callbacks and outgoing messages on both paths. A separate heap check covers an accepted update followed by a stale one.

The [semantic token benchmarks](../heme/features/semantic_performance_tests.blood) separate range conversion, validation, filtering, delta replay and reply encoding. The `full_request` cases exercise an initialized server, including the provider's copy of its results. The `send_partial` case sends 10,000 tokens in 20 batches. Check allocated bytes alongside the elapsed times. The [reference tests](../heme/features/semantic_tokens_tests.blood) compare absolute positions and relative data across all three encodings, including overlapping tokens and CRLF boundaries.

The [list benchmarks](../heme/features/partial_items_performance_tests.blood) send 10,000 references as one reply, in batches and as [pages of a running search](partial-results.md). Each case includes the provider's copy of the list. The fold and document link cases stream 200 pages after negotiating with an editor that supplies 32 KiB of unrelated settings. A native test checks that the server decodes the supported fold kinds only once. A portable budget checks that an ordinary reply skips partial encoding without visiting the list.

The [range benchmarks](../heme/features/structure_cost_tests.blood) check 1,024 folds or location links on one UTF-16 line in both directions. The timed portion excludes constructing the list and sending the response. Ordered runs need no scratch allocation. For unsorted input Heme sorts just the positions that went backwards, keeping the provider's result in its original order. A [separate check](../heme/features/structure_sweep_tests.blood) compares the result with a scan of every character boundary across all three encodings, open, external and invalidated documents.

The [completion benchmarks](../heme/features/completion_performance_tests.blood) measure lists of five and 1,000 items, including the cost of copying cached items. A separate allocation test checks that items with deferred details share scratch space and that eager items need none for sealing. The [hover benchmarks](../heme/features/reply_performance_tests.blood) include small text, a 64 KiB reply and frequent JSON escapes. Tests compare the complete replies with the standard JSON-RPC encoder, including underestimated sizes and escaped request IDs.

Use [Blood benchmarks](../verification/edits_tests.blood) for single-line workspace edits. The loop includes cloning the input edit list, validation, sorting and rendering. Each result includes allocation totals and latency statistics. CI stores the results next to the stdio latency samples. The native allocation test checks a generous bound for a fixed 4,096-edit workload, independent of runner speed.

The [host event benchmarks](../heme/execution/event_value_tests.blood) use a 192 KiB message. Delivery includes encoding, queuing, taking the wakeup and decoding. The full-queue case measures a refused retry. The tests bound the allocations of both a retry and a value that grew past the size limit during JSON escaping.

The [initialization benchmarks](../heme/session/startup_performance_tests.blood) send complete, prebuilt requests from three editor profiles. The extension case adds 64 KiB of unrelated data under `textDocument`. The `flags` cases isolate client configuration. A [separate check](../heme/session/text_registration_tests.blood) compares the registration set with a list of expected methods across 512 combinations, including escaped and repeated keys. A step budget checks that unrelated options are skipped once during registration.

The [workspace edit benchmarks](../heme/features/edit_support_cost_tests.blood) measure reading the negotiated permissions and preparing a small annotated snippet edit for the Modern profile. Both start after initialization. The combined permissions and individual helpers must pass a step budget without allocating, including when the editor lists file operations.

The [outline benchmarks](../heme/features/symbol_output_cost_tests.blood) include the provider's copy of a cached tree, range checks and response encoding. Compare a hierarchical outline with the same symbols sent as a flat list, either in a single response or in eight pages. The [wire comparison](../heme/features/symbol_output_tests.blood) checks both shapes against owned symbol lists across 512 generated offers, including escaped names, nested containers, deprecation markers, progress tokens and page boundaries.

The [transport latency test](../runner/net/performance_tests.blood) times a 1 MiB hover on socketpairs, a Unix-domain socket and TCP loopback. It is a test because `blood bench` does not time functions that need host services.

```sh
blood bench --frozen --json -k bench_columns_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_snapshot_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_host_event_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_initialize_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_outline_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_dispatch_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_semantic_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_list_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_structure_line_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_completion_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_diagnostic_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_cached_findings_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_window_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_telemetry_event_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_document_sync_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_reply_ --samples 7 --warmup-ms 50 --min-ms 50
blood bench --frozen --json -k bench_edits_ --samples 7 --warmup-ms 50 --min-ms 50
blood test --frozen --release --show-output -k 'latency of a megabyte reply'
blood test --release --seeds 16384 -k 'ordered inserts'
blood test --release --seeds 65536 -k 'mixed edits'
blood test --release --seeds 16384 -k 'staging valid'
```

The ordered generator builds the expected text independently from retained chunks. The mixed generator compares both the planner and the sequential interpreter with a fresh snapshot built after each change. It includes invalid positions and CRLF changes. A separate generator selects valid byte boundaries, constructs the expected byte string after each of 24 consecutive edits, and checks the final line index. The standalone peer still checks the real server against its separate Unicode implementation.

## Check that a test catches a regression

After renaming a test or refactoring a function, run `blood run --frozen checks.main -- mutation-sites`. It compares every replacement with the current sources and every selector with `blood test --list`. Each must match exactly once. The protocol group runs this quick check too.

A named goal shows that a test visited a path. To check that the assertions can catch a mistake on that path, change one decision in a temporary copy of the source.

```sh
scripts/verify.sh mutations
jq '.detections[] | select(.fault.file == "heme/execution/execution.blood") |
    [.fault.name, .altered.choices[0].name]' dist/mutation-coverage.json
```

Choose a regression, such as accepting a reply after its deadline. Find a small test that observes the consequence and add a unique replacement and test selector to the [catalog](../checks/mutations.blood). Heme runs the selected test twice with verdict caching disabled. The [report validator](../checks/mutation_report.blood) requires a completed baseline and a failure in the same test on the changed source. A surviving fault, compiler error, stale replacement, cached result, timeout, crash or skipped test fails the check. The report includes the actual source replacements and both observations. Detection applies only to the faults in the catalog.

CI divides the catalog among six workers. Locally, `scripts/verify.sh mutations` runs the same six groups in sequence. Each group releases its compiler store before the next starts. The script keeps the six reports until it can validate and merge them into `dist/mutation-coverage.json`.

After building `heme-checks`, use `./heme-checks mutations 2 6 > shard-2.json` to replay worker two. Worker numbers start at one. Each worker first checks that every source fragment in its shard occurs exactly once and reports any stale sites together. The packaging job runs `./heme-checks merge-mutations mutation-coverage.json shard-*.json` on the complete set. It compares the ordered entries with the catalog, rejects missing or repeated shards and publishes the **mutation-coverage** artifact.

## CI and releases

Run `scripts/verify.sh` for the core correctness checks. To repeat one suite, pass its name as the argument.

| Suite | Checks |
| --- | --- |
| `dev` | Type checking, lint and native tests |
| `release` | Optimized tests and 256 seeds per property |
| `vm-tests` | Every portable test on the Blood VM |
| `vm-fuzz` | 256 fuzz candidates per property on the VM |
| `models` | Bounded models and coverage reports |
| `concurrency` | 2,048 generated schedules per interleaving test and ThreadSanitizer |
| `protocol` | Native peer, stdio, cancellation and installed consumer tests |

For a combined run, `scripts/verify.sh native` runs both `dev` and `release`. Use `scripts/verify.sh vm` to run both VM suites.

CI runs `release` and `vm-tests` in three parallel jobs each. To reproduce one job, run `scripts/verify.sh release 2/3` or `scripts/verify.sh vm-tests 2/3`. Omit the fraction to run the entire suite. Only the split runs require `jq`.

Each job uses Blood's test list to group tests by file, sorting by decreasing test count and then by path. Files go to each job in turn. The VM list excludes tests tagged `native`. Each release job also runs the 256-seed property sweep for its files.

Packaging waits for every group, all mutation workers, memory checks and both editor tests.

The [workflow](../.github/workflows/ci.yml) runs on pull requests, main, version tags and manual dispatch. All validation jobs have read-only repository permissions. Run the same checks locally on Linux with Clang, Node.js, npm, Neovim 0.11+, VS Code and Xvfb available.

```sh
scripts/verify.sh
scripts/test-memory.sh
scripts/verify.sh mutations
blood build --release completion_fixture.main -o completion-fixture
scripts/test-editors.sh
scripts/package.sh
```

Set `NVIM_BIN` and `VSCODE_BIN` to executable paths if the editor binaries are outside PATH. The CI installer checks the pinned Linux editor archives before extraction. Run `scripts/test-memory.sh asan` for AddressSanitizer on the tests and native stdio programs. Run `scripts/test-memory.sh underflow` for guard pages on the in-process tests. Omitting the argument runs both checks.

Both memory checks allow up to 15 minutes for the combined graph report, which replays all models in a single test. Guard pages make frequent allocations particularly expensive. The underflow run allows four minutes each for the [editor configuration report](../verification/coverage_tests.blood) and the [fold and reference stream tests](../verification/partial_stream_tests.blood), and two minutes for [parallel indexed navigation](../heme/execution/navigation_model_tests.blood). It prints the ten slowest tests. These four overrides apply only to the underflow run.

Packaging uses the committed HEAD, writes a reproducible gzip archive and a SHA-256 checksum in `dist/`, then exercises the archive as a downstream package. Commit changes before testing the archive. A push of an existing stable `vX.Y.Z` tag matching the library manifest enables the release job after every gate succeeds. Only that job gets repository write permission. It verifies the downloaded checksum and attaches the tested files to a GitHub release. A main-branch push or manual run never publishes a release.

Run `blood bench --frozen -k bench_project_` to measure preparation
of one, 32 or 128 closed-file edits with the same number of open files.
The loop covers batch indexing, construction and validation. Opening
the buffers, reading from disk and sending the result are outside the
measurement. Three more cases combine 128 closed files with 128 renames.
`moves` prepares the edit, `decode` reads it from the wire, and `request`
answers `willRenameFiles` through the test client.
Two [native allocation tests](../verification/closed_performance_tests.blood)
guard against scanning every open path or every moved file for every
closed file. The two `folder` cases move 512 folders with one or four
open buffers per folder. They time proposal construction and validation
with the buffers already open.

## Choosing a Blood test

Use the [Blood 0.0.30 testing guide](https://github.com/anomalyco/blood/blob/v0.0.30/docs/guide/testing.md) and [verify reference](https://github.com/anomalyco/blood/tree/v0.0.30/pkg/verify) for the pinned compiler. Run `blood guide testing` locally.

| Risk | First test | Follow-up |
| --- | --- | --- |
| Wrong result for a known request | A small test beside the source using `assert` with exact values and `?` for unexpected failures | Keep a minimal reproduction in that file. |
| Many possible Unicode boundaries or packet splits | A tagged `(seed: u64, mut t: std.Tape)` test | Fuzz on the VM, replay the printed token and add the smallest failure as a fixed test. |
| Lifecycle or document ordering bug | A transition in a separate `verify.Model` and a check of the public implementation | Require graph exhaustion and check that a planted defect fails. |
| Files, clocks or byte streams | Supply deterministic effects with `provide` when possible | Also test real OS pipes with timeouts, exit codes and an external executable. |
| Ownership, native compilation or unsafe host behavior | Native release run and address sanitizer | Add guard checks. Blood's UBSan switch covers C and Objective-C host code. |

```sh
blood test -k 'steady pipeline'
blood test --engine vm --tag property --fuzz 256
blood test --release --tag property --seeds 256
blood test --failed
```

`--seeds` selects seeded tests. Always run ordinary `blood test` separately. A fuzz or property run samples inputs. A model assertion concerns its declared finite states. Neither result guarantees correctness on every possible input. A failed or incomplete run stays visible in CI.

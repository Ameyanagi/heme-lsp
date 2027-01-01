# Heme architecture

Heme is a Blood library for building Language Server Protocol servers. A single connection owns one service and its document overlay. Services can analyze code or prose. A parser, a filesystem layout, an embedding model and a domain vocabulary all belong to the application. A URI is an opaque identifier. Heme never opens a file just because an editor references one.

## Package boundaries

| Directory | Responsibility | Boundary |
| --- | --- | --- |
| `heme/wire/` | CRLF framing, bounded reads, JSON-RPC classification and stdio | Only the stdio adapter needs host I/O. |
| `heme/session/` | Initialization, negotiated capabilities, ordered document mutations, requests and shutdown | One writer per connection. The in-memory entry point is `Server.handle`. |
| `heme/text/` | Document snapshots, line index and checked conversion of position encodings | Pure functions over UTF-8 text. |
| `heme/execution/` | Bounded queues, request identity, inbound cancellation and stop deadlines | Thread-safe and transport-independent. Starts no threads and needs no host capability. |
| `heme/features/` | Typed callback slots, wire parameters, results and capability advertisement | A service implements a subset. Unsupported requests get `MethodNotFound`. |
| `heme/testing/` | A typed in-process editor with its own versions and last-action notifications | Exchanges real protocol messages. The independent native peer stays in `checks/`. |
| `runner/` | `heme_concurrent` runs one reader, one writer and the service thread over [stdio or a supplied stream](transports.md) | A separate package, because it needs `.Scheduler` and `.Tty`. |
| `runner/net/` | `heme_concurrent.net` serves [connected sockets](transports.md#serve-a-socket) through the same runner | A separate package, because it needs `.Net`. |
| `heme/lib.blood` | Public protocol error | Hosts can handle encoding failures without importing the JSON codec. |
| `example/` | A small executable using only the public package | Keep any domain rules here or in a separate project. |
| `verification/` | Protocol models and conformance checks | Separate workspace member with test-only dependencies. |
| `tests/` | Editor and package-consumer tests | Test the boundaries a package unit test cannot exercise. |
| `checks/` | Independent native protocol peer, Unicode model, source mutation checks and latency measurements | Keep machine-dependent timing out of deterministic assertions. |
| `scripts/` and `.github/workflows/` | Local checks, packaging and CI | CI runs the same commands a contributor can run. |

The directories inside `heme/` share the `heme` namespace. They are parts of one library. Creating a separate package is justified when it removes a host capability, a large dependency or an independently measurable compile cost from the normal path.

## Connection and messages

```text
editor bytes → Decoder → complete payload → Server.handle
                                               │
                                  lifecycle and routing
                                  ├─ ordered document updates
                                  ├─ service callbacks
                                  └─ client and response handling
                                               │
              stdio ← frame ← ordered unframed outputs
```

Treat a malformed body and a lost frame boundary differently. A complete payload can receive a parse error and the next frame can proceed. A bad length, header larger than 8 KiB or truncated body ends the transport. Process responses separately from requests. A reply to an unknown ID must never elicit another reply.

The dispatch limit is 16 MiB of encoded JSON, including escaping. Blood's JSON reader accepts at most 128 nested containers including the outer envelope. Deeper input is a parse error and invalidates open snapshots because the server cannot reliably identify the operation. The standalone decoder rejects bodies over 16 MiB. Given a valid frame length, the stdio runner drains bodies up to 256 MiB. A larger declared body ends the stream.

The same byte limit applies to a provider reply, including its JSON-RPC fields and the escaped request ID. If a result or error would exceed it, Heme sends a small internal error (`-32603`). An ID that leaves no space for an explanation still gets an error with an empty message. Only when even that error cannot fit does Heme return a null ID. A failed initialization reply leaves the session available for another `initialize` request.

While draining, Heme checks JSON syntax even in discarded array entries and object members. It retains at most 64 KiB of routing fields in wire order, including duplicates. A routing string can contain up to 4 KiB of encoded content, excluding its quotes. Longer strings become non-string markers. Heme cannot echo an ID past that limit, but remembers when an omitted method was a string so notifications stay silent. Malformed JSON or a lost summary produces `-32700` with a null ID and invalidates open snapshots. Only the rejection path reads the summary. Skipped requests follow the usual ID and lifecycle checks, including `shutdown` with null parameters. They cannot advance the session or invoke a provider. A skipped open or change with an identifiable target requires a smaller, newer full snapshot or a close and reopen.

Document synchronization and registered queries reject duplicates of the fields they read. Escaped and literal spellings of the same key count together. Ambiguous opens and closes leave documents alone. An ambiguous change target invalidates every open snapshot. With a unique URI, a lost change invalidates only that document. An ambiguous version leaves the previous version watermark in place. A registered query with ambiguous parameters receives `-32602`. Unregistered methods are resolved before query parameters are read.

Some editors split UTF-16 text before JSON encoding. Heme tolerates lone units in document text and code-action diagnostic messages (plain strings and markup values) by replacing each with U+FFFD. IDs, method names, keys and URIs stay strict. An unusable diagnostic hint is dropped individually. A close can still release its buffer when the method and URI are unique and readable but an auxiliary string or the JSON-RPC version is damaged. A rejected request with a readable, unique ID receives an error without changing the overlay. Requests with invalid JSON-RPC envelopes receive `-32600` even when a parameter string also contains a lone unit. A malformed notification with a recognizable method string stays silent.

| Phase | Inputs and outputs |
| --- | --- |
| New | Accept a valid `initialize` once. An invalid initialization can be retried. Reject other requests with `-32002`. Ignore notifications except `exit`. |
| Waiting | Send the initialization result and wait for `initialized`. Drop application notifications and reject application requests with `-32002`. Accept shutdown. |
| Ready | Apply changes in wire order and run enabled handlers. A missing result is a successful JSON null. A missing method is `-32601`. |
| Stopping | After the null shutdown response reject further requests with `-32600`. Only `exit` matters. |
| Exited | No further output. Exit status is zero only after shutdown. |

The [3.18 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/) defines the wire behavior. Heme implements a subset selected by capabilities. An editor never needs to guess which optional methods have handlers.

For each [dynamic provider](dynamic-registration.md) the editor accepts, the session moves the negotiated options out of the static capability tree. A pending client request owns the IDs involved in its batch. A null reply commits the batch before the response callback. Failure restores the old registrations. Both serial dispatch and worker admission consult the same per-connection state.

The connection keeps the editor's initialization metadata, including its preferred locale. `Handlers.server_info` supplies an optional service name and version. During negotiation, Heme records the editor's supported completion and symbol kinds. Extended kinds outside the offered set fall back to a related kind from the initial protocol. Diagnostic tags, related locations, diagnostic data, Markdown messages and documentation links are filtered independently for each connection. Check `client.diagnostic_support()` before constructing expensive fields. Treat diagnostic data returned by clients as untrusted. Publish messages that make sense without optional fields.

## Document contract

For `didOpen`, one forward pass reads the parameters and records the offsets of the encoded text. The session records the editor's claim on the path before checking language and notebook ownership. It decodes the text only when accepting a snapshot. A malformed open gets a separate pass to recover its target, so an unreadable buffer still blocks edits to the file on disk. The [opening model](../verification/open_fields_tests.blood) checks this rule in all 24 field orders.

When `Handlers.language_ids` is nonempty, only a matching `didOpen` creates a snapshot or a recovery watermark. Excluded documents cannot trigger analysis, become edit targets or produce a diagnostic clear on close. The editor supplies the language ID for both saved and unsaved text. It should send a close followed by a new open on a mode change.

A snapshot retains URI, language ID, version, encoding and exact text including line endings. Byte offsets are internal. The supported editor units are UTF-8 bytes, UTF-16 code units and UTF-32 scalar values. Treat CRLF as one line break and accept lone CR and LF. Preserve a final empty line. Check scalar boundaries and clamp overlong columns at the end of a line. A gap inside CRLF maps to the preceding line end.

Editors may advance a version by more than one. Ignore older versions and duplicates. Apply every change against the result of the preceding change in that notification. Commit once. Every edit must have a valid shape. A full replacement supersedes the coordinates of earlier edits in its batch. If the remaining changes cannot be applied, discard the old text, retain the latest version and language ID, clear diagnostics and send the editor a warning. A completely unparseable message invalidates every open document because its target cannot be identified. Require a newer full replacement or close and reopen to recover. Never guess the missing text. A legitimate empty diagnostics list must reach the editor.

A UTF-8 leading byte represents one Unicode scalar. Four-byte scalars occupy two UTF-16 units. Heme uses Blood's portable SIMD operations to count these in 32-byte blocks. A scalar split between blocks counts at its first byte only. The final fragment is decoded at a valid boundary so an edit cannot bisect a surrogate pair. Forward and backward scans share this rule.

A line-start index makes single-line queries independent of the number of preceding lines apart from a binary search. A snapshot keeps contiguous UTF-8 so providers can borrow the entire text. A replacement copies valid slices into one final text allocation. The new line table copies starts outside the replaced span, shifting suffix offsets when the byte length changes. Only the rendered span and its two joins need checking for line breaks. This also handles a CR and LF that meet across a deletion. Copying the text and index still costs linear time.

A [batch planner](../heme/text/batch.blood) recognizes disjoint changes from the end of the document backwards and forward changes that stay within lines. In forward order it translates each new column from the last unchanged suffix. It resolves exact endpoints with a byte cursor, checks every intermediate size in arrival order, then renders the result once. For unchanged gaps of at least 256 bytes the planner shifts existing line starts and scans the joins. For shorter gaps it scans the rendered text. A forward plan keeps the original line count, so it reserves the original number of offsets even if thousands of inserts add bytes.

Dynamic overlaps, clamping, uncertain CRLF joins and incompatible orders use the sequential staging buffer. The [sequential path](../heme/text/edits.blood) keeps the resolved column, byte offset and line end across same-line changes. It decodes the next position from the unchanged prefix, resets on line breaks and retains later line starts for equal byte lengths. Earlier columns can require a new scan. Changes in byte length can still move the entire suffix per edit. Neither path exposes an intermediate snapshot. See [verification](verification.md).

### Incremental analysis

An accepted edit batch replaces one map entry. The new snapshot is visible to the whole workspace before the [document event](document-events.md) and `analyze` run. Both `did_change` and `analyze` borrow the old value as `ctx.previous` when a nonempty batch replaces a readable document. An invalidation drops the snapshot, so the next successful full replacement starts with no previous text. A version-only empty batch calls `did_change` without retaining the old snapshot or invoking analysis.

Providers can choose to compare the two texts using `doc.changes_since(old)`. Equal text yields `None`. Otherwise replace old lines `[start, previous_end)` with new lines `[start, end)`. For example, inserting a line at index 2 leaves `previous_end` at 2 and moves `end` to 3. The comparison includes line terminators and preserves equal prefix and suffix lines. When the line counts agree, the first changed line cannot be part of the suffix. This avoids reading the rest of a long changed line. The worst case is linear time with constant extra space. The framework does no diff work unless the provider asks for it.

Changing one line can affect later lexical state, references elsewhere or diagnostics in another file. Each analyzer decides how far it needs to propagate a change. When caching byte ranges, account for shifts in the unchanged suffix. For ordered ranges on long lines, `doc.positions()` retains the last byte coordinate and only counts units in the intervening text.

## Provider edits

An editor reports sequential changes through `didChange`. A [text document edit](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocumentEdit) travels in the other direction. All of its ranges refer to the same original snapshot. The framework keeps these two operations separate.

A handler builds a `WorkspaceEdit`. For an open document the proposal keeps a connection-local revision as well as the editor's version. The revision changes on a new open, a committed change or full recovery. `Workspace.prepare_edit` rechecks it before serialization. For a [closed file](closed-files.md), the provider supplies the original text so Heme can check ranges. The editor receives a null version. The provider is responsible for checking whether the file on disk changed.

Heme rejects duplicate document groups. Within a group it orders edits stably by start position and checks the sorted endpoints against the original text. Inserts at the same point keep their order. A replacement may follow them, and no edit may overlap an earlier replacement. Endpoints must be scalar boundaries within the line. The edited text must fit the document limit.

A prepared response preserves the requested order of text groups and [file operations](resource-edits.md) in `documentChanges`. Annotations can describe a group or require confirmation. A [snippet edit](snippet-edits.md) can carry placeholders for the editor to expand. Heme checks editor support and uses a plain fallback only when the provider supplied one.

A [code action](actions.md) can contain the edit or [resolve it later](resolution.md) against the same snapshot. The editor controls application after the reply. It should discard an action if its target changes or closes. The test client retains the revisions for actions it obtains, checks every version before applying the first change and refuses edits that need an interactive snippet session.

## Lessons from other servers

- [Tower LSP Server](https://docs.rs/tower-lsp-server/0.23.0/tower_lsp_server/) separates the application, client and transport. Keep the small first-server experience. Blood can express this separation with a service value and typed methods.
- [async-lsp](https://docs.rs/async-lsp/latest/async_lsp/) and [rust-analyzer](https://github.com/rust-lang/rust-analyzer/blob/master/docs/book/src/contributing/architecture.md) illustrate how to keep changes ordered and let readers analyze stable revisions.
- The [Node LSP implementation](https://github.com/microsoft/vscode-languageserver-node) and [pygls](https://pygls.readthedocs.io/) are useful references for position handling and registration-driven capabilities.
- Blood's [jsonrpc](https://github.com/anomalyco/blood/tree/v0.0.30/pkg/jsonrpc) and [verify](https://github.com/anomalyco/blood/tree/v0.0.30/pkg/verify) packages supply a codec and a separate way to explore finite models. Only the codec belongs to the runtime dependency graph.

## Choose how to run a provider

Heme keeps mutable state in one service per connection. You can change where work runs without changing how the editor sends requests.

| What the provider needs | Starting point | What can happen while it runs |
| --- | --- | --- |
| Ordered access to service state | [`Handlers<S>`](provider-design.md) and `Server.serve_stdio` | The next message waits for the callback to return. |
| A cancellation flag, progress or a different stream | [`heme_concurrent.serve_transport`](transports.md) | The driver can read cancellation and drain flushed output. Service callbacks stay ordered. |
| An editor answer in the middle of a command | [`RoundTrip<S>`](roundtrips.md) | The service handles edits and other requests before resuming the command. Recheck any saved document identity. |
| Wait for typing to pause | [`client.set_alarm`](background-work.md#check-after-a-pause-in-typing) | A new edit can restart the wait. The alarm callback runs on the service thread, so keep it short. |
| Receive a result from another thread | [`execution.post`](background-work.md) | Earlier edits run first. A host event can carry an old result, so check its revision before publishing. |
| A slow read over a single document | [`Reads`](parallel.md) | A worker borrows an immutable revision. Later edits can commit before the answer arrives. |
| A read over a shared project index | [`SnapshotReads<I>`](indexed-reads.md) | Workers share a pinned index revision. The provider decides when its key changes. |
| Fast reads while diagnostics run | [`ctx.offer_reads()`](parallel.md#serve-reads-during-a-slow-analysis) | Eligible same-document reads can use the just-committed text during analysis. An intervening edit closes the offer. |

A [request observer](request-hooks.md#observers-logtrace-and-notifications) can measure dispatch and the eventual outcome separately. [Partial results](partial-results.md) let a service provider send validated pages. Worker callbacks return one answer.

## Scheduling boundary

A [command or extension waiting for an editor reply](roundtrips.md) releases the service thread. The pending editor ID identifies its continuation. The executor moves the original request ID and any visible progress into a suspended slot. Cancellation can take the slot immediately. The service still processes the editor's acknowledgement or deadline exactly once so the provider can reconcile side effects. A continuation that owns a reply returns to ordinary dispatch. A timer beside a parked read borrows the running slot and returns it before retrying the read.

`Server.handle` and `Server.serve_stdio` are synchronous. A long handler blocks later messages, and a cancellation has no effect because it is read after the answer. This remains the default.

`heme_concurrent.serve_stdio` provides the standard I/O layer for `serve_transport`, which adds inbound cancellation. It lives in a separate package because Blood checks every function of a dependency against the capabilities granted to it, even functions the application never calls. Adding a function that needs `Tasks` to `heme` would stop every existing application from compiling.

```text
stdin → reader task: frame, parse → offer ─┬─ queue → run: Server, callbacks (calling thread)
                                           │                        │ replies, notifications
                         $/cancelRequest ──┴─ -32800 ──→ output queue → writer task → stdout
```

- **Shared indexes.** `SnapshotExecution<I>` keeps provider data in a typed store. The read pool accounts for the pinned revisions and caches idle ones. The service publishes an immutable value under a connection-local handle. A worker borrows the value until the provider returns, even if cancellation has already answered its request. Heme holds neither lock during a provider callback or while dropping a retired index. It never acquires both locks together.
- **Ordering.** One thread owns the server and runs one message at a time in arrival order. Document changes, parse errors and queries keep the order they have in the synchronous runner, and a service needs no locks. Requests do not run in parallel unless the application opts in with [parallel reads](parallel.md) or [indexed reads](indexed-reads.md). Only a cancellation overtakes queued messages, and it never touches a document. Its error may therefore precede replies to earlier requests.
- **One reply.** A request is outstanding from admission until, under one lock, either a cancellation or the completed callback claims it. The claimant sends the only reply. Cancelling a queued request removes it and frees its space without calling the provider. Cancelling a running one answers immediately, sets the flag and discards the eventual result. Buffered progress and partial results tied to the request expire at the same time. Independent work, logs, editor requests and diagnostics still go out in order.
- **Live output.** A handler can hand queued messages to the writer with `ctx.flush(mut client)` or `workspace.flush(mut client)`. Heme checks ownership again after waiting for output space. Once a work-done begin reaches the output queue, cancellation appends a matching end before the error. A flushed end clears that obligation. The same calls preserve buffered behavior on synchronous hosts.
- **Server-initiated work.** The reader decodes `window/workDoneProgress/cancel` once. The callback can use `workspace.is_progress_cancelled(token)` to check the bounded queue for a matching notification. This briefly takes the queue lock and scans up to the input limit. Cleanup and the cancellation hook stay in arrival order on the service thread. The editor cancels request-scoped work via `$/cancelRequest`.
- **Alarms and host events.** Both run [on the service thread](background-work.md) between messages. `Execution.post` puts an event in a bounded list of its own and wakes the service. Each event remembers the last message admitted before it, which gives it an exact place without comparing clocks. Alarms share one timeline with the limits on editor replies. An idle service sleeps until new work arrives or the earliest of these times has come, so there is no timer thread and no polling. After an alarm has run, everything that waits goes before the next one.
- **Identity.** Numeric `1` and string `"1"` differ. A cancellation applies to requests admitted before it and is never remembered, so late, repeated and unknown cancellations are ignored and an id can be reused as soon as its reply arrives. If a client breaks the protocol by reusing an id that is still outstanding, a cancellation answers each of those requests. `initialize` and `shutdown` cannot be cancelled.
- **Bounds.** `ExecutionLimits` caps queued messages and bytes in both directions. The running message, one decoded message waiting for space, the frame decoder and one reply that crosses the output limit come on top. Cancellation can also append a terminal progress message and one error per outstanding match, plus one cancellation per suspended editor call. A full queue stops the reader. Nothing is dropped. A cancellation behind a full queue is not seen until space appears. The reader sees the one message it holds and nothing behind it, however long that takes.
- **Stopping.** After `shutdown`, `exit`, a framing error or a disconnect, queued work continues while messages keep completing. When nothing completes for `grace_ms`, every outstanding request gets `-32800` and later callbacks start with the flag set. Once the peer has left, queued document notifications are skipped as well. The reader waits for readiness instead of blocking in `read`, so an open but silent stdin never delays the exit. While the queue is full it checks for a hangup every 50 ms.
- **Stopping behind a full queue.** A `shutdown` or `exit` that does not fit still starts the grace period as soon as the reader holds it, and enters the queue in its turn. If another message is already waiting for space, the stop behind it stays unread in the decoder or the operating system's pipe, and so does a `$/cancelRequest`. The input stall limit below covers that case.
- **Input stalls.** Callbacks that only end when cancelled could otherwise keep the server from ever reading that cancellation. When a message has waited for queue space for `input_stall_ms` (30 seconds by default) and no message or parallel read completed in that time, Heme gives up one of them.
  - A request running on the service thread fails with `-32803` and its flag is set. Its late result is discarded, as after a cancellation.
  - A callback without a request, such as `analyze` after an edit, cannot be rejected. Heme only sets its flag. The document keeps the edit and whatever the callback sends still goes out. If it stops early, its diagnostics may be incomplete until the next edit.
  - If parallel reads leave no room, the read that has run longest fails. If every running one was already answered but ignores its flag, the read waiting on the service thread fails instead, so edits can continue.
  - Each further callback takes another full period, so a stop behind many stuck requests can take several. Raise `ExecutionLimits` if callbacks can run until they are cancelled.
  - Queued messages are never dropped, rejected or reordered, and the connection continues. The next callback starts with a clear flag.
  - The flag is only a request to stop. If the callback on the service thread ignores it, input stays blocked until that callback returns.
  - Work that completes restarts the clock. A callback for an editor timeout does not while a read is parked, and neither do flushed messages. Time while the output queue is full is left out, because then the client is slow and `stall_ms` applies. After a shutdown, exit or disconnect only `grace_ms` applies.
  - Heme cannot tell a stuck callback from a slow one. A callback that runs longer than the limit while input is blocked is given up even if it would have finished. Set `input_stall_ms` above your longest callback. `.None` turns it off and accepts that a silent client can then wait forever.
  - `is_progress_cancelled` does not report a stall, since the editor did not cancel. A long callback should poll `is_cancelled` as well.
- **Slow clients.** The writer waits until the stream is writable. On standard I/O it then writes at most what a writable pipe is guaranteed to accept. The [socket transports](transports.md#serve-a-socket) offer everything and take what fits. If the client accepts nothing for `stall_ms`, the connection fails with `TimedOut`. A slow client that keeps reading is never cut off.

Cancellation is cooperative. Blood cannot stop a running thread, so a callback has to poll `ctx.is_cancelled()` or `workspace.is_cancelled()`. One that does not still gets its client an immediate `-32800`, but later messages, `shutdown` and the process exit wait until it returns. `shutdown` and `removed` callbacks see the host stop flag, including when a malformed or oversized message forces a removal. Shutdown still receives its normal response.

Other hosts can use `heme.Execution` directly with their own threads and transport. Call `offer`, `announce`, `wait_room`, `expire`, `relieve` and `end_input` from one input thread, `run` from the thread that owns the service, and `next_output` from one output thread. Any thread may call `post`. An execution made with `Execution.with_reads` also needs `read_workers()` threads in `run_reads`. `Server.handle_cancellable` is the unqueued form.

When `offer` returns a message, keep it and offer it again before any other. Before each wait, call `announce` with it, then `expire` and `relieve`, and wait no longer than the shorter of their results. `offer` alone never starts a time limit for a message it returned, so a host without `announce` can wait forever on a shutdown behind a full queue. Without `relieve` it can wait forever on one that is still unread.

Editor responses enter the same queue as document events. Return from the callback after sending an editor request and resume the work in `Handlers.response`. A callback waiting for its own reply would block the thread that must process it.

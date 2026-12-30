# Heme architecture

Heme is a Blood library for building Language Server Protocol servers. A single connection owns one service and its document overlay. Services can analyze code or prose. A parser, a filesystem layout, an embedding model and a domain vocabulary all belong to the application. A URI is an opaque identifier. Heme never opens a file just because an editor references one.

## Package boundaries

| Directory | Responsibility | Boundary |
| --- | --- | --- |
| `heme/wire/` | CRLF framing, bounded reads, JSON-RPC classification and stdio | Only the stdio adapter needs host I/O. |
| `heme/session/` | Initialization, negotiated capabilities, ordered document mutations, requests and shutdown | One writer per connection. The in-memory entry point is `Server.handle`. |
| `heme/text/` | Document snapshots, line index and checked conversion of position encodings | Pure functions over UTF-8 text. |
| `heme/features/` | Typed callback slots, wire parameters, results and capability advertisement | A service implements a subset. Unsupported requests get `MethodNotFound`. |
| `heme/testing/` | A typed in-process editor with its own versions and last-action notifications | Exchanges real protocol messages. The independent native peer stays in `checks/`. |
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

While draining, Heme checks JSON syntax even in discarded array entries and object members. It retains at most 64 KiB of routing fields in wire order, including duplicates. A routing string can contain up to 4 KiB of encoded content, excluding its quotes. Longer strings become non-string markers. Heme cannot echo an ID past that limit, but remembers when an omitted method was a string so notifications stay silent. Malformed JSON or a lost summary produces `-32700` with a null ID and invalidates open snapshots. Only the rejection path reads the summary. Skipped requests follow the usual ID and lifecycle checks, including `shutdown` with null parameters. They cannot advance the session or invoke a provider. A skipped open or change with an identifiable target requires a smaller, newer full snapshot or a close and reopen.

Document synchronization and registered queries reject duplicates of the fields they read. Escaped and literal spellings of the same key count together. Ambiguous opens and closes leave documents alone. An ambiguous change target invalidates every open snapshot. With a unique URI, a lost change invalidates only that document. An ambiguous version leaves the previous version watermark in place. A registered query with ambiguous parameters receives `-32602`. Unregistered methods are resolved before query parameters are read.

Some editors split UTF-16 text before JSON encoding. Heme tolerates lone units in document text and code-action diagnostic messages by replacing each with U+FFFD. IDs, method names, keys and URIs stay strict. An unusable diagnostic hint is dropped individually. A close can still release its buffer when the method and URI are unique and readable but an auxiliary string or the JSON-RPC version is damaged. A rejected request with a readable, unique ID receives an error without changing the overlay. Requests with invalid JSON-RPC envelopes receive `-32600` even when a parameter string also contains a lone unit. A malformed notification with a recognizable method string stays silent.

| Phase | Inputs and outputs |
| --- | --- |
| New | Accept a valid `initialize` once. An invalid initialization can be retried. Reject other requests with `-32002`. Ignore notifications except `exit`. |
| Waiting | Send the initialization result and wait for `initialized`. Drop application notifications and reject application requests with `-32002`. Accept shutdown. |
| Ready | Apply changes in wire order and run enabled handlers. A missing result is a successful JSON null. A missing method is `-32601`. |
| Stopping | After the null shutdown response reject further requests with `-32600`. Only `exit` matters. |
| Exited | No further output. Exit status is zero only after shutdown. |

The [3.18 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/) defines the wire behavior. Heme implements a subset selected by capabilities. An editor never needs to guess which optional methods have handlers.

The connection keeps the editor's initialization metadata, including its preferred locale. `Handlers.server_info` supplies an optional service name and version. During negotiation, Heme records the editor's supported completion and symbol kinds. Extended kinds outside the offered set fall back to a related kind from the initial protocol. Diagnostic tags, related locations, diagnostic data and documentation links are filtered independently for each connection. Check `client.diagnostic_support()` before constructing expensive fields. Treat diagnostic data returned by clients as untrusted. Publish messages that make sense without optional fields.

## Document contract

When `Handlers.language_ids` is nonempty, only a matching `didOpen` creates a snapshot or a recovery watermark. Excluded documents cannot trigger analysis, become edit targets or produce a diagnostic clear on close. The editor supplies the language ID for both saved and unsaved text. It should send a close followed by a new open on a mode change.

A snapshot retains URI, language ID, version, encoding and exact text including line endings. Byte offsets are internal. The supported editor units are UTF-8 bytes, UTF-16 code units and UTF-32 scalar values. Treat CRLF as one line break and accept lone CR and LF. Preserve a final empty line. Check scalar boundaries and clamp overlong columns at the end of a line. A gap inside CRLF maps to the preceding line end.

Editors may advance a version by more than one. Ignore older versions and duplicates. Apply every change against the result of the preceding change in that notification. Commit once. Every edit must have a valid shape. A full replacement supersedes the coordinates of earlier edits in its batch. If the remaining changes cannot be applied, discard the old text, retain the latest version and language ID, clear diagnostics and send the editor a warning. A completely unparseable message invalidates every open document because its target cannot be identified. Require a newer full replacement or close and reopen to recover. Never guess the missing text. A legitimate empty diagnostics list must reach the editor.

A line-start index makes single-line queries independent of the number of preceding lines apart from a binary search. A single replacement allocates its final size and reuses the unaffected line starts. A [batch planner](../heme/text/batch.blood) recognizes disjoint changes from the end of the document backwards and forward changes that stay within lines. In forward order it translates each new column from the last unchanged suffix. It resolves exact endpoints with a byte cursor, checks every intermediate size in arrival order, then renders the result once. Dynamic overlaps, clamping, uncertain CRLF joins and incompatible orders use the sequential staging buffer. The [sequential path](../heme/text/edits.blood) keeps the resolved column, byte offset and line end across same-line changes. It decodes the next position from the unchanged prefix, resets on line breaks and retains later line starts for equal byte lengths. Earlier columns can require a new scan. Changes in byte length can still move the entire suffix per edit. Neither path exposes an intermediate snapshot. See [verification](verification.md).

### Incremental analysis

An accepted edit batch replaces one map entry. The new snapshot is visible to the whole workspace before `analyze` runs. Only that callback borrows the old value as `ctx.previous`. An invalidation drops the snapshot, so the next successful full replacement starts with no previous text. A version-only empty batch updates the version without invoking analysis.

Providers can choose to compare the two texts using `doc.changes_since(old)`. Equal text yields `None`. Otherwise replace old lines `[start, previous_end)` with new lines `[start, end)`. For example, inserting a line at index 2 leaves `previous_end` at 2 and moves `end` to 3. The comparison includes line terminators, preserves equal prefix and suffix lines and costs at most one linear scan with constant extra space. The framework does no diff work unless the provider asks for it.

Changing one line can affect later lexical state, references elsewhere or diagnostics in another file. Each analyzer decides how far it needs to propagate a change. When caching byte ranges, account for shifts in the unchanged suffix. For ordered ranges on long lines, `doc.positions()` retains the last byte coordinate and only counts units in the intervening text.

## Provider edits

An editor reports sequential changes through `didChange`. A [text document edit](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocumentEdit) travels in the other direction. All of its ranges refer to the same original snapshot. The framework keeps these two operations separate.

A handler builds a `WorkspaceEdit` from one or more open documents. Each proposal retains a connection-local revision as well as the editor's version. The revision changes on a new open, committed content change or full recovery. Before serialization, `Workspace.prepare_edit` checks every target and rejects duplicate document groups. It sorts each group stably by start position and walks the sorted endpoints once. A second insert at the same point preserves its order. A replacement may follow these inserts. Any overlap with an earlier replacement fails. Endpoints must be exact scalar boundaries within the line. The output limit applies to the edited document as well.

The [code action handler](actions.md) returns edit literals. An edit can be [resolved later](resolution.md) against the same snapshot. A prepared response contains only standard `documentChanges` with URI and version. Neither document lifetimes nor the application of an action can be enforced on a remote client by a server after it replies. A client should discard actions when their target closes or changes. The test client retains revisions for actions it obtains and checks all versions before applying the first change. The VS Code Notes example also drops late provider responses.

## Lessons from other servers

- [Tower LSP Server](https://docs.rs/tower-lsp-server/0.23.0/tower_lsp_server/) separates the application, client and transport. Keep the small first-server experience. Blood can express this separation with a service value and typed methods.
- [async-lsp](https://docs.rs/async-lsp/latest/async_lsp/) and [rust-analyzer](https://github.com/rust-lang/rust-analyzer/blob/master/docs/book/src/contributing/architecture.md) illustrate how to keep changes ordered and let readers analyze stable revisions.
- The [Node LSP implementation](https://github.com/microsoft/vscode-languageserver-node) and [pygls](https://pygls.readthedocs.io/) are useful references for position handling and registration-driven capabilities.
- Blood's [jsonrpc](https://github.com/anomalyco/blood/tree/v0.0.26/pkg/jsonrpc) and [verify](https://github.com/anomalyco/blood/tree/v0.0.26/pkg/verify) packages supply a codec and a separate way to explore finite models. Only the codec belongs to the runtime dependency graph.

## Scheduling boundary

The default runner is synchronous. A long handler blocks later messages. Keep that limitation explicit. An asynchronous host needs bounded pending calls, unique internal generations to handle reused wire IDs, cancellation and shutdown processing independent of worker admission, and one terminal response per accepted call. Reverse calls to the editor require their own ID space. A queued answer from a worker must never satisfy a new call that reused the same wire ID.

Before introducing a concurrent stdio runner, test cancellation before start and during work, stale completions after close and reopen, slow readers, abrupt disconnects, saturated queues and handlers that ask the editor for information. Bound bytes as well as job counts. A worker slot stays occupied until computation actually ends, even if its response has been cancelled. Do not advertise preemptive cancellation from a synchronous callback.

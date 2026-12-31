# Parallel reads

By default every callback runs on one thread, in arrival order. A slow hover, completion or navigation query then delays the next edit. `heme_concurrent.serve_registered` moves [read-only document queries](#choosing-a-provider) to a fixed number of worker threads. Edits and all other callbacks keep running one at a time on the calling thread.

Use it when an answer needs only the text of one document and can take more than a few milliseconds. For answers that need a provider's index, see [indexed reads](indexed-reads.md). For fast providers `heme_concurrent.serve_stdio` is simpler.

## Write a read provider

```blood
namespace outline

@derive(Copy)
struct State {}

fn hover(ctx: heme.ReadContext, at: heme.Position) -> heme.Answer<heme.Hover> {
    let .Some(before) = ctx.line_prefix(at) else { return .Empty }
    .Value(heme.Hover { text: "${before.char_count()} characters before the cursor" })
}

fn highlights(ctx: heme.ReadContext, at: heme.Position) -> heme.Answer<Vec<heme.DocumentHighlight>> {
    let .Some(line) = ctx.document.line(at.line) else { return .Value([]) }
    let .Some(span) = ctx.document.line_range(at.line, 0, line.len()) else { return .Value([]) }
    .Value([heme.DocumentHighlight { range: span, kind: .Some(.Read) }])
}

fn analyze(mut _s: State, ctx: heme.Context, mut client: heme.Client) {
    // A newer edit can replace this scan. Nothing in State depends on it.
    if ctx.has_pending_change() { return }
    let _ = ctx.offer_reads()
    let issues: Vec<heme.Diagnostic> = []
    for n in 0..ctx.document.line_count() {
        if ctx.is_cancelled() { return }
        let .Some(line) = ctx.document.line(n) else { continue }
        if !line.starts_with("\t") { continue }
        let .Some(range) = ctx.document.line_range(n, 0, 1) else { continue }
        issues.push(heme.Diagnostic { range, severity: .Warning, message: "Indent with spaces" })
    }
    client.publish_diagnostics(ctx.document, move issues)
}

fn reads() -> heme.Reads {
    heme.Reads { hover: .Some(hover), document_highlight: .Some(highlights) }
}

// Shared by main and the tests.
fn server() -> heme.Server<State> fails { heme.RegistrationError } {
    heme.Server.checked_with_reads(move State {}, reads,
        server_info: .Some(heme.ServerInfo { name: "Outline" }),
        analyze: .Some(analyze))?
}

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let outline = try { server()? } catch {
            heme.RegistrationError { message, .. } => { std.sys.Stdio.eprintln(message); return 1 },
        }
        heme_concurrent.serve_registered(mut outline, reads, heme_concurrent.ParallelOptions {}) ?? 1u8
    }
}
```

The package needs the same `heme_concurrent` dependency and capabilities as an application using `heme_concurrent.serve_stdio`.

A `ReadContext` holds one immutable document and a cancellation flag. It has no service state, no other documents and no `Client`, so a read cannot race with an edit, publish diagnostics or report progress. Register a provider that needs any of these in `Handlers`.

For any request with a position, `ctx.offset_at(at)` and `ctx.line_prefix(at)` reuse the byte offset Heme validated before the read. The prefix borrows the current line. A lookup at another position converts it on the same snapshot. Both [indexed reads](indexed-reads.md) and document-only reads get this behavior.

Pass the same named function `reads` to both calls. Blood does not let stored function values cross threads, so `serve_registered` cannot take it from the server. `checked_with_reads`, `serve_registered` and each worker call `reads` once. It must return the same providers every time. Heme checks which methods are present. It cannot compare function identities.

`checked_with_reads` makes every check of [`Server.checked`](registration.md) and also covers the reads. For a server with only read providers, `heme.Server.checked_with_reads(move State {}, reads)?` is enough. A `document_symbol_label` works with an outline from `reads`. A `RegistrationError` rejects an empty read table, a provider registered in both places and an option that a read cannot honor.

`serve_registered` checks the server before reading input. It fails with `Empty` if the server has no reads or the workers implement a different set of methods. It fails with `Started` if the server has already been initialized.

## Register reads separately

`serve_parallel` takes a server without reads, adds them with `Server.register_reads` and starts the same workers. The setup errors below apply to both entry points.

| `heme.ReadsError` | Cause |
| --- | --- |
| `Empty` | `reads` returned no providers or the worker methods differ from the registered methods. |
| `Duplicate { method }` | `Handlers` already has a provider for this method. Heme never picks one silently. |
| `AlreadyRegistered` | The server already has reads. Use `serve_registered` for it. |
| `Started` | The server has already been initialized. |

`register_reads` does not check options. A batch size or progress entry that depends on a read is ignored. Prefer `checked_with_reads` for a new server.

[Request hooks](request-hooks.md#parallel-reads) report when a worker takes a read (`RequestOutcome.HandedOff`). Register [`Handlers.observer.after_handoff`](request-hooks.md#observers-logtrace-and-notifications) to observe each handed-off read's final `ReplyOutcome` (`Answered`, `Failed { code }` or `Cancelled`) back on the service thread, with `$/logTrace` access and strictly before `shutdown` or `exit`.

Reads and handlers can serve different methods of one server. Heme advertises both in the same way, and validates requests and results with the same code.

## Test without threads

`TestClient`, `Server.handle` and `Server.serve_stdio` run reads inline and in order. The parallel runners use workers, including the [transport](transports.md) and [caller-owned execution](background-work.md#serve-with-your-own-execution) variants. A portable test can use the same `server()` as `main`. Save this as `main_tests.blood` next to the provider.

```blood
namespace outline

test "hover counts the characters before the cursor" {
    let editor = heme.TestClient.new(move server()?)?
    let at = editor.open_at("untitled:a", "text", "水🔬|unit")?
    let hover = editor.hover("untitled:a", at)?.get()?
    assert hover.contents.value == "2 characters before the cursor"
    let marks = editor.document_highlight("untitled:a", at)?.get()?
    assert marks.len() == 1 && marks[0].kind == .Some(.Read)
    editor.replace("untitled:a", "unit\n\tchild")?
    let published = editor.diagnostics("untitled:a").get()?
    assert published.diagnostics.len() == 1 && published.diagnostics[0].range.start.line == 1
    editor.shutdown()?
}
```

## What the editor sees

- **Revision.** A read answers for the document as it was when the request's turn came. Every earlier edit is included and no later one. An edit does not cancel older reads. The editor decides whether to cancel them.
- **Retries.** `ctx.stale_requests` carries the editor's [cancellation and retry preferences](client.md#check-how-the-editor-handles-stale-results) for this method. A worker can return `Answer.content_modified("Project index changed")` if its data becomes unusable.
- **Order.** Replies may arrive in any order. `shutdown` and `exit` still wait for the replies to all earlier reads.
- **Cancellation.** A cancelled read is answered with `-32800` at once, whether it is queued, waiting or running. Its late result is dropped, and its id can be used again immediately.

## Limits

`ParallelOptions.base` has the same options as `serve_stdio`. `ParallelOptions.reads` is a `heme.ReadLimits`:

| Field | Default | Meaning |
| --- | --- | --- |
| `workers` | 4 | Reads computed at once, from 1 to 64. More than the number of processors rarely helps. |
| `waiting` | 64 | Reads waiting for a worker. |
| `snapshot_bytes` | 64 MiB | Document copies, line tables and any [provider indexes](indexed-reads.md). |

Reads of the same revision share one copy, which is freed after the last of them. An idle server holds no worker copies of documents. Indexed reads may retain an idle provider index within the budget. A read with a larger document than the budget runs only when no other snapshot is held.

A read that finds no room waits on the service thread, and everything behind it waits too. That keeps documents in order. The bounded input queue then fills and the transport stops reading. Nothing is dropped. A `shutdown` or `exit` that finds the queue full still starts the grace period. If another message is waiting ahead of it for space, `ParallelOptions.base.input_stall_ms` applies first: after 30 seconds without a completed message or read, the oldest running read fails with `-32803`. See [input stalls](architecture.md#scheduling-boundary). No read starts while the output queue is full, but each running one may still add its reply, so output can exceed its limit by one reply per worker.

## Providers that ignore cancellation

Blood cannot stop a running thread. A provider that does not poll `ctx.is_cancelled()` has these effects:

- The editor still gets its `-32800` at once, but the worker and the snapshot stay occupied until the provider returns.
- Once every worker is occupied, new reads wait. Once the waiting places are full too, edits wait as well. If input then stays blocked, one read fails per `input_stall_ms`, which lets the edits behind it through.
- After `shutdown`, `exit` or a disconnect, all requests Heme has accepted are settled within `grace_ms` of the last completed one. The process still cannot exit until every provider returns. One that never returns keeps it alive.

## Choosing a provider

The following providers can run on worker threads via `heme.Reads` or share an index via [`heme.SnapshotReads<I>`](indexed-reads.md).

| Field in `Reads` | LSP method | Callback arguments after `ReadContext` | Result |
| --- | --- | --- | --- |
| `hover` | `textDocument/hover` | `Position` | `Answer<Hover>` |
| `completion` | `textDocument/completion` | `Position`, `CompletionTrigger` | `Answer<CompletionList>` |
| `inline_completion` | `textDocument/inlineCompletion` | `InlineCompletionParams` | `Answer<InlineCompletionList>` |
| `signature_help` | `textDocument/signatureHelp` | `Position`, `SignatureHelpContext` | `Answer<SignatureHelp>` |
| `document_symbols` | `textDocument/documentSymbol` | *(none)* | `Answer<Vec<DocumentSymbol>>` |
| `definition` | `textDocument/definition` | `Position` | `Answer<GotoResult>` |
| `references` | `textDocument/references` | `ReferenceParams` | `Answer<Vec<Location>>` |
| `document_highlight` | `textDocument/documentHighlight` | `Position` | `Answer<Vec<DocumentHighlight>>` |
| `declaration` | `textDocument/declaration` | `Position` | `Answer<GotoResult>` |
| `type_definition` | `textDocument/typeDefinition` | `Position` | `Answer<GotoResult>` |
| `implementation` | `textDocument/implementation` | `Position` | `Answer<GotoResult>` |
| `folding_range` | `textDocument/foldingRange` | `FoldingSupport` | `Answer<Vec<FoldingRange>>` |
| `selection_range` | `textDocument/selectionRange` | `[Position]` | `Answer<Vec<SelectionRange>>` |
| `linked_editing_range` | `textDocument/linkedEditingRange` | `Position` | `Answer<LinkedEditingRanges>` |
| `moniker` | `textDocument/moniker` | `Position` | `Answer<Vec<Moniker>>` |
| `prepare_call_hierarchy` | `textDocument/prepareCallHierarchy` | `Position` | `Answer<Vec<HierarchyItem>>` |
| `prepare_type_hierarchy` | `textDocument/prepareTypeHierarchy` | `Position` | `Answer<Vec<HierarchyItem>>` |
| `semantic_tokens_full` | `textDocument/semanticTokens/full` | *(none)* | `Answer<SemanticTokens>` |
| `semantic_tokens_range` | `textDocument/semanticTokens/range` | `Range` | `Answer<SemanticTokens>` |
| `inline_value` | `textDocument/inlineValue` | `Range`, `InlineValueContext` | `Answer<Vec<InlineValue>>` |
| `inlay_hint` | `textDocument/inlayHint` | `Range` | `Answer<Vec<InlayHint>>` |
| `document_links` | `textDocument/documentLink` | *(none)* | `Answer<Vec<DocumentLink>>` |
| `code_lenses` | `textDocument/codeLens` | *(none)* | `Answer<Vec<CodeLens>>` |
| `document_colors` | `textDocument/documentColor` | *(none)* | `Answer<Vec<ColorInformation>>` |
| `color_presentations` | `textDocument/colorPresentation` | `Range`, `Color` | `Answer<Vec<ColorPresentation>>` |

A worker sends one answer. To show the first matches of a long search, register its provider in `Handlers` and [send the list in parts](partial-results.md).

[Hierarchy preparation](structure.md#follow-a-hierarchy-across-files) can use the current document or an immutable index. Keep the two follow-up callbacks for each family in `Handlers.structure`. They can inspect the workspace and stream results. The three requests share one registration.

[Color discovery and presentation](assists.md#offer-colors-and-replacements) share one capability. Register both methods. For example, scan a large document on a worker and keep a presentation callback that depends on session settings in `Handlers.assists`.

[Link and lens discovery](assists.md#discover-links-and-lenses-on-workers) can run on workers while resolvers stay in `Handlers.assists`. Use `ctx.support.document_link_tooltips` to skip computing a tooltip the editor would discard. Attach a revision-specific key with `item.set_snapshot_data(ctx.document, key)` when resolution depends on the exact source text.

Selection reads receive normalized carets in editor order, including duplicates. Return one chain per caret in that order. Use `SelectionRange.at(point)` for an empty leaf and `widen(parent)` to add distinct parents.

[Signature help and inline completion](assists.md#show-the-active-argument) retain the previous popup or selected menu item with the document version the editor requested. Keep the trigger lists in `Handlers.assists`. Selection range, signature help and inline completion run inline when the encoded parameters exceed 64 KiB. This keeps large lists and strings out of the worker queue.

Folding reads borrow the editor's `FoldingSupport`. Use `line_folding_only` and `range_limit` to prioritize useful regions, check `supports_kind(kind)` for custom kinds and use `collapsed_text` to decide whether to compute a label. Heme validates every returned fold before filtering, applying the limit and removing unsupported fields. The worker pool shares the negotiated kind list across requests on the connection.

For queries that depend on other files, use [indexed reads](indexed-reads.md). Diagnostics, edits and handlers that change service state stay on the service thread.

`ctx.support` holds the same `heme.ReadSupport` as `client.support().reads` in ordinary callbacks. Use `ctx.support.hover_markdown` to skip expensive Markdown formatting or `ctx.support.definition_links` to decide whether to compute an origin range. Heme still adapts the result if you always supply both forms. The worker gets these choices with its snapshot, without parsing capability JSON.

[Semantic reads](semantic.md#run-on-a-worker) share the legend in `Handlers.semantic`. Heme normalizes the requested range and debugger stop location against the admitted document. Token deltas and hint resolution run on the service thread. For links on inlay labels, Heme checks exact positions in the current snapshot and checks the URI and range structure for other files.

Read `ctx.support.semantic_tokens` for multiline tokens, overlap, syntax highlighting and server cancellation. `ctx.support.inlay_hint_resolve` lists fields the editor can obtain lazily. Only defer fields when the server also has a resolver. Ordinary callbacks can use the same choices through `settings.semantic_tokens_support()` and `settings.inlay_hint_resolve_support()`.

A [completion read](completion.md#run-on-a-worker) gets the validated trigger and a cached cursor offset. Register triggers, commit characters and a resolver on `Handlers`. When the editor may need the resolver before receiving its list, Heme runs that read inline on the service thread. A resolver limited to text can declare `completion_resolve_fields: .Some(.{ detail: true, documentation: true })` to keep the list on a worker for editors that resolve both.

Parallel outlines follow the editor's preferences for nesting, symbol kinds and deprecation tags. Check `ctx.support.hierarchical_symbols` or ask `ctx.support.symbol_kind(.Struct)` which kind the editor will see. The worker sends one answer. Use `Handlers.document_symbols` for [partial batches](symbols.md) or progress. A provider label works with either.

Parallel goto methods (`definition`, `declaration`, `type_definition` and `implementation`) negotiate each method's `linkSupport` independently and downgrade `.Links` to selection locations when unsupported, just like `Handlers` and `Handlers.structure`. Dynamic registration in `Handlers.dynamic_providers` works with every read provider.

Heme validates `origin_selection_range`, document highlights, document symbols and any target in `ctx.document` against `ctx.document`'s exact scalar boundaries. Because workers intentionally do not copy `Documents`, targets pointing to other URIs are checked structurally (non-blank URI, valid range ordering and `target_range` containing `target_selection_range`), matching closed-file targets in `Handlers`. Inline hosts (`TestClient`, `Server.handle` and `Server.serve_stdio`) apply the same validation rules so tests and workers agree.

## Serve reads during a slow analysis

A slow `analyze` callback keeps the service thread busy. In the example above, `ctx.offer_reads()` lets a worker answer a hover for the newly committed text while the service looks for indentation problems. Without that call, reads wait until analysis returns.

Call it from `analyze` during a text document open or change. It returns `true` if Heme admitted at least one waiting read or is ready to accept new ones. The analyzer can keep working either way. In a typing burst, check `ctx.has_pending_change()` first if it is safe to skip the whole scan. Keep state updates that depend on each edit in [document callbacks](document-events.md).

Heme takes up to `min(ReadLimits.waiting, 64)` eligible requests from the front of the queue. Once the queue empties, incoming requests for that document can go straight to workers. An edit, a request for another document or any message that needs the service thread blocks every request behind it. This includes [completion that needs eager resolution](completion.md#run-on-a-worker). Cancellation can remove a blocker. Call `offer_reads()` again at a convenient checkpoint to retry.

The offer shares one snapshot with the workers until `analyze` returns. When a host event is posted with no earlier message waiting, Heme releases the offer immediately. Reads already admitted keep their own references. It counts against `ReadLimits.snapshot_bytes`, including the usual allowance for one large document alone. Opening the offer may copy a document even if the editor never requests a read. Use it for analysis that takes long enough to justify that cost.

Heme keeps ordinary dispatch in these cases.

- The host runs callbacks inline, has no read workers or uses `SnapshotReads`. Notebook cells also keep ordinary dispatch.
- Request hooks or an observer need to see callbacks in order. An editor reply deadline is active, including one started by `ctx.flush(mut client)`.
- A [host event](background-work.md#order) is ahead of the read. The service must handle it first. An alarm alone leaves the offer open.
- The request has invalid parameters, a duplicate ID, a disabled provider, more than 8 KiB of parameters or a string ID longer than 4 KiB.
- The connection is stopping, the callback is cancelled, or the output queue or read pool has no room.

## Other hosts

A custom transport can create `heme.Execution.with_reads(limits, reads)`, build the server with `checked_with_reads`, check its worker factory with `require_matching_reads(reads)` and run `run_reads(reads)` on `read_workers()` threads next to the roles described in the [architecture](architecture.md#scheduling-boundary). Without those threads, reads never get a reply. `Execution.read_load()` reports the current load.

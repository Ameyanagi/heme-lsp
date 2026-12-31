# Semantic tokens, inline values and inlay hints

For service callbacks, set `Handlers.semantic` to a `SemanticHandlers<S>`. Each callback is
optional. The names follow [Tower LSP Server 0.23.0](https://docs.rs/tower-lsp-server/0.23.0/tower_lsp_server/trait.LanguageServer.html).
A document callback receives mutable service state and a `Context`, then
the inputs in the table. Resolution receives a `Workspace` and the hint.
Each service callback ends with a `mut Client`. Four document queries can also [run on a worker](#run-on-a-worker).

| Request | Registration and additional input | Value inside `Answer` |
| --- | --- | --- |
| `textDocument/semanticTokens/full` | `semantic_tokens_full` | `SemanticTokens` |
| `textDocument/semanticTokens/full/delta` | `semantic_tokens_full_delta` and the previous result ID | `SemanticTokensUpdate` |
| `textDocument/semanticTokens/range` | `semantic_tokens_range` and a `Range` | `SemanticTokens` |
| `textDocument/inlineValue` | `inline_value`, a `Range` and an `InlineValueContext` | `Vec<InlineValue>` |
| `textDocument/inlayHint` | `inlay_hint` and a `Range` | `Vec<InlayHint>` |
| `inlayHint/resolve` | `inlay_hint_resolve` | `InlayHint` |

Semantic token requests require the editor's `textDocument.semanticTokens`
capability (`relative` format, supported request forms and vocabulary) and
a valid legend. Delta requires full support on both sides. Baseline inline
values and inlay hints are advertised whenever registered.
Resolving a hint requires a hint provider and at least one supported lazy
property in `textDocument.inlayHint.resolveSupport`. Unavailable methods
return `-32601`. A malformed request returns `-32602`. A closed document
returns `null`, and a lost change returns `CONTENT_MODIFIED` until recovery.

## Run on a worker

Use `Reads` when a document contains everything you need. For example, this
provider highlights the first `TODO` on each line, even after a non-ASCII
prefix. It uses the same legend and position encoding as the service API.
The example runs inline in `TestClient`. Pass the server to
[`serve_registered`](parallel.md) to process requests on worker threads.

```blood
namespace downstream

priv fn todo_tokens(ctx: heme.ReadContext) -> heme.Answer<heme.SemanticTokens> {
    let doc = ctx.document
    let tokens: Vec<heme.SemanticToken> = []
    for line in 0..doc.line_count() {
        if ctx.is_cancelled() { return .Empty }
        let .Some(text) = doc.line(line) else { continue }
        let .Ok(start) = try text.find("TODO") else { continue }
        let .Some(range) = doc.line_range(line, start, start + 4) else { continue }
        tokens.push(heme.SemanticToken { range, token_type: 0 })
    }
    heme.Answer.from_option(doc.semantic_tokens(tokens))
}

priv fn highlights() -> heme.Reads {
    heme.Reads { semantic_tokens_full: .Some(todo_tokens) }
}

test "a downstream token read highlights the first TODO per line in editor coordinates" {
    let legend = heme.SemanticTokensLegend { token_types: ["keyword"] }
    let server = heme.Server.checked_with_reads(move (), highlights, semantic: .{ legend: legend.clone() })?
    let editor = heme.TestClient.with_options(move server, heme.TestOptions.semantic(.Utf16, legend))?
    editor.open("file:///notes", "notes", "🔬 TODO TODO\r\n\n水TODO")?
    let tokens = editor.semantic_tokens_full("file:///notes")?.get()?
    assert tokens.data == [0u64, 3, 4, 0, 0, 2, 1, 4, 0, 0]
    editor.shutdown()?
}
```

Register `semantic_tokens_full`, `semantic_tokens_range`, `inline_value`
and `inlay_hint` in either `Reads` or [`SnapshotReads<I>`](indexed-reads.md).
Indexed callbacks take the immutable index first. See the
[downstream tests](../tests/consumer/semantic_reads_tests.blood) for an
index serving debugger values, range tokens and hints together.

- Set `Handlers.semantic.legend` for both token methods. The full and range
  methods can have different owners. Heme shares the editor's token filter
  across requests and applies it before sending each answer.
- Keep `semantic_tokens_full_delta` and `inlay_hint_resolve` on
  `Handlers.semantic`. A worker can return a result ID for a snapshot the
  service already knows. If the service cannot find the matching array,
  return `SemanticTokensUpdate.Full`. If the full callback itself needs to
  update the service cache, use the [service example](#highlight-a-word).
- Workers return one answer. Use service callbacks for partial results
  or work-done progress. The progress setting covers the whole token
  family, including full and range requests.

## Highlight a word

This service highlights the same word using the scanner's byte offsets.
It resolves the keyword once when building the server. The token builder
writes the relative data array directly, so the scanner can discard each
match as it goes. The service retains one previous array per open document.
Each full computation gets a fresh ID, even when the editor reopens a URI
at a previously used version.

```blood
namespace downstream

priv struct State {
    keyword: heme.SemanticTokenKind
    serial: u64 = 0
    previous: Map<str, heme.SemanticTokens> = Map.new<str, heme.SemanticTokens>()
}

priv fn legend() -> heme.SemanticTokensLegend {
    heme.SemanticTokensLegend { token_types: ["keyword"] }
}

priv fn collect(mut state: State, doc: heme.Document) -> Option<heme.SemanticTokens> from {} {
    let tokens = doc.semantic_token_builder()
    for line in 0..doc.line_count() {
        let text = doc.line(line)?
        let .Ok(start) = try text.find("TODO") else { continue }
        tokens.push_line(line, start, start + 4, state.keyword)?
    }
    let result = tokens.finish()
    state.serial += 1
    let serial = state.serial
    result.result_id = .Some("$serial")
    state.previous.insert(doc.uri().to_owned(), result.clone())
    .Some(move result)
}

priv fn full(mut state: State, ctx: heme.Context, mut _client: heme.Client)
    -> heme.Answer<heme.SemanticTokens> {
    let .Some(tokens) = collect(mut state, ctx.document) else { return .Empty }
    .Value(move tokens)
}

priv fn delta(mut state: State, ctx: heme.Context, id: str, mut _client: heme.Client)
    -> heme.Answer<heme.SemanticTokensUpdate> {
    let old = state.previous.remove(ctx.document.uri())
    let .Some(current) = collect(mut state, ctx.document) else { return .Empty }
    .Value(heme.SemanticTokens.update(move current, id, move old))
}

priv fn removed(mut state: State, _ws: heme.Workspace, uri: str, _reason: heme.Removal, mut _client: heme.Client) {
    let _ = state.previous.remove(uri)
}

priv fn server() -> Option<heme.Server<State>> {
    let vocabulary = legend()
    let keyword = vocabulary.kind("keyword")?
    let handlers = heme.Handlers<State> {
        removed: .Some(removed)
        semantic: heme.SemanticHandlers {
            legend: move vocabulary
            semantic_tokens_full: .Some(full)
            semantic_tokens_full_delta: .Some(delta)
        }
    }
    .Some(heme.Server.new(move State { keyword }, move handlers))
}
```

### Test through the dispatcher

Put this test beside the example. `TestOptions.semantic` offers all six
requests with the supplied vocabulary and all lazy hint properties. It
replaces the standard test editor's capability set. Each request has a
`TestClient` method with the same name as the callback.

```blood
namespace downstream

test "an inserted line changes the first relative token integer" {
    let options = heme.TestOptions.semantic(.Utf16, legend())
    let client = heme.TestClient.with_options(move server().get()?, move options)?
    let uri = "untitled:example"
    client.open(uri, "notes", "🔬 TODO")?
    let first = client.semantic_tokens_full(uri)?.get()?
    assert first.data == [0u64, 3, 4, 0, 0]
    client.replace(uri, "\n🔬 TODO")?
    let update = client.semantic_tokens_full_delta(uri, first)?.get()?
    assert update is .Delta { .. }
    assert update.tokens().get()?.data == [1u64, 3, 4, 0, 0]
    client.shutdown()?
}
```

### Choose the input coordinates

If your parser returns byte offsets into `doc.text()`, call
`tokens.push_bytes(start, end, kind)?`. For offsets into `doc.line(line)`,
use `push_line` as above. Both accept end-exclusive spans and can be mixed
in source order. A span that splits a Unicode scalar or a CRLF, is empty
or starts before the preceding token returns `.None` without advancing the
builder. Line-relative spans exclude the line terminator.

When you already know the approximate token count, pass it to
`doc.semantic_token_builder(count)` to reserve space. The hint never limits
the result. `finish()` gives you an owned `SemanticTokens`, ready for full,
range or delta responses. An empty builder clears highlighting.

If you already have editor ranges, the worker example shows how to use
`doc.semantic_tokens(tokens)`. To avoid repeating a lookup for each range,
resolve `legend.kind("variable", ["readonly"])?` once, then call
`kind.at(range)` for each occurrence. Keep the kind with the legend that
defined it. Unknown names return `.None`.

## Token rules

- Use a [legend](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/language/semanticTokens.md)
  with distinct, nonblank names in each list, 1–65,536 token types and up
  to 31 modifiers. `legend.token(span, "type", ["readonly"])` looks up a
  type index and modifier bits. `type_index` and `modifier` expose those
  lookups individually. An invalid legend disables only token requests.
- Submit absolute, nonempty ranges in source order. `doc.semantic_tokens`
  converts to relative integers in the negotiated encoding. It also works
  with ranges obtained from `doc.positions()`. The first token of a range
  result is relative to the document origin. Include tokens crossing the
  edges of the requested range. A complete, broader answer is permitted.
- The client must support `relative`. Heme checks token shape, legend
  bounds, positions and lengths, including multiline and overlap support.
  Following the [gopls encoder](https://github.com/golang/tools/blob/master/gopls/internal/protocol/semtok/semtok.go),
  Heme keeps indices stable while skipping unsupported types and clearing
  unsupported modifier bits. `SemanticTokens { data: [] }` explicitly
  clears highlighting. `.Empty` returns `null`.
- Set `SemanticHandlers.send_custom_tokens` to `true` to
  [send language-specific names](#send-language-specific-names) that the
  editor did not list. The default is `false`.
- Read `ctx.workspace.settings.semantic_tokens_support()` to check whether
  the editor accepts multiline or overlapping tokens, whether it augments
  syntax highlighting and whether it retries server cancellations. Return
  `SERVER_CANCELLED` only when `server_cancel` is true. Otherwise Heme
  reports `REQUEST_FAILED` with the same provider message and error data.
- `SemanticTokens.update` computes a single splice or returns `.Full`
  when the previous ID is unknown. For custom deltas return
  `.Delta { previous, delta }`. Offsets and deletion counts refer to individual
  integers in one original array. Edits can arrive unsorted. Heme verifies
  the base ID, replays the edits and checks the reconstructed tokens. It
  recomputes the visible delta if filtering changed either array. The base
  is never serialized. Your service owns its association with the URI and ID.
- Several insertions at one offset keep their original order. Only the last
  edit there may delete integers. Heme combines the group into one edit
  before sending it, including in partial results. This matters for
  [editors that sort the edits](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/semantic_tokens.lua#L547-L564).
  In Neovim 0.11.6 and 0.13.0, sending the five integers of a token as
  separate insertions at offset zero lost the highlight. Sending them
  together highlighted the intended three characters.
- A positive `partial_batch_size` opts into [partial results](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/types/partialResults.md)
  when the request supplies `partialResultToken`. Heme validates the entire
  result before queuing `$/progress` batches of whole tokens or delta edits
  and a final `null` response. Empty arrays and answers carrying `resultId`
  stay in one response. The partial shapes have no result ID field. Heme
  counts each repeated token and wrapper against the queue budget. It can
  combine the pages or return the complete answer before sending any page.

## Send language-specific names

A legend can contain names outside the
[LSP 3.18 set](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/language/semanticTokens.md).
An editor announces the names it supports, and Heme filters the others by
default. `vscode-languageclient` 12.0.0 always announces a fixed list of
standard names, even when the extension contributes its own through
`semanticTokenTypes` or `semanticTokenModifiers` in `package.json`. Opt in to
send your custom names to such an editor:

```blood
semantic: heme.SemanticHandlers {
    legend: heme.SemanticTokensLegend { token_types: ["todo", "variable"] }
    send_custom_tokens: true
    semantic_tokens_full: .Some(full)
}
```

- This applies to custom types and custom modifiers in full, range and delta
  results. The legend, its indices and the 31 modifier limit stay the same.
- A standard name that the editor did not list is still filtered. For example,
  `vscode-languageclient` omits `modifier`, and clients written for LSP 3.17
  omit `label`.
- The choice applies to every editor that connects. An editor without a style
  for a custom name decides how to show it. In VS Code, give each contributed
  type a standard `superType` so that themes have a fallback color.
- To keep the server's default and opt in from one editor, add the custom names
  to `textDocument.semanticTokens.tokenTypes` and `tokenModifiers` in the
  capabilities that the editor sends.

## Debugger values and hints

To show results before the provider finishes, pass a vector of inline values or inlay hints to [`client.stream`](partial-results.md). Use `Handlers.partial_batch_size` for automatic batches of these items. The separate `semantic.partial_batch_size` controls semantic tokens.

[Inline values](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/language/inlineValue.md)
receive a signed `frame_id` and an independently checked `stopped_location`.
Return `.Text`, `.VariableLookup` or `.EvaluatableExpression` with a range
inside the request. A missing variable name or expression asks the editor
to extract it from the source.

[Inlay hints](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/language/inlayHint.md)
use `.Text` or `.Parts` labels. Each part can carry a tooltip, a location
and a `Command`. Use `command.add_argument(value)` for each typed
argument. A tooltip can be plain text or a `Markup` value with kind
`plaintext` or `markdown`. Heme checks positions, simultaneous text edits,
nonempty labels, locations in open documents and that a command's
identifier is not blank.

Check `ctx.workspace.settings.inlay_hint_resolve_support()` before deferring
a tooltip, text edits or label part properties. For a key tied to the current
document, call `hint.set_snapshot_data(ctx.document, key)`. It returns
`false` for a detached document, invalid position or unknown line.
The list encoder checks exact character boundaries in document order.

In the resolver, `hint.resolve_snapshot<Key>(workspace.documents)` returns
the borrowed source and key together. It checks the open revision, position,
kind, label form, individual label values and any existing text edits.
It returns `.None` on a mismatch or if the document changed, closed or
reopened. See the [glossary example](provider-design.md#resolve-items-on-the-original-document).
Validate the key against your service and call `ready.fits(key.document)`
after adding edits.

For a key with its own lifetime, attach it with `hint.set_data(key)`.
Read it with `hint.data<T>()`. A missing field
returns `.None`. To distinguish an explicit `null`, use an optional type
such as `hint.data<Option<str>>()`, which returns `.Some(.None)` for `null`.

The editor can modify the key. A resolve request has no document identifier,
so if you use `set_data`, keep a `doc.snapshot_id()` in your service and use
`workspace.documents.lookup(key)` to reject closed, changed or reopened
sources. Use `hint.fits(doc)` to check the exact source position and edit
boundaries before and after enrichment. Without that source, Heme can
check only their structure, integer bounds and edit overlap.

Return an enriched copy of the original hint. Only missing properties that
the editor supports may be added; opaque `data` is compared by JSON value
and preserved even if the editor reformatted it, and newly added label
locations are validated against open documents while stale incoming bounds
remain recoverable by the resolver. `.Empty` returns the original hint
unchanged because resolution requires a non-null answer. See the
[typed tests](../heme/features/semantic_tests.blood) for all six handlers.

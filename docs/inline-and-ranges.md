# Inline completion and multi-range formatting

Two LSP 3.18 requests have their own fields on `heme.Handlers<S>`. Each callback gets your state, a `heme.Context`, one value holding all the request's inputs and a final `mut heme.Client`.

| Handler and test client method | Input | Value inside `heme.Answer` |
| --- | --- | --- |
| `inline_completion` | `InlineCompletionParams` | `InlineCompletionList` |
| `ranges_formatting` | `RangesFormattingParams` | `Vec<TextEdit>` |

This server finishes the word `hello` and trims each selection in a single pass.

```blood
namespace sample

priv struct State {}

priv fn suggest(mut _state: State, ctx: heme.Context, input: heme.InlineCompletionParams, mut _client: heme.Client)
    -> heme.Answer<heme.InlineCompletionList> {
    let prefix = ctx.line_prefix(input.position) ?? ""
    if !prefix.ends_with("hel") { return .Empty }
    let plain = heme.InlineCompletionItem.text("lo")
    let call = heme.InlineCompletionItem.snippet("lo(${"$"}{1:name})")
    .Value(heme.InlineCompletionList { items: [move plain, move call] })
}

priv fn trim(ctx: heme.Context, span: heme.Range, mut edits: Vec<heme.TextEdit>) {
    let .Some(start) = ctx.offset_at(span.start) else { return }
    let .Some(end) = ctx.offset_at(span.end) else { return }
    let new_text = ctx.document.text()[start..end].trim()
    edits.push(heme.TextEdit { range: span, new_text })
}

priv fn format_one(mut _state: State, ctx: heme.Context, span: heme.Range, _options: heme.FormattingOptions,
    mut _client: heme.Client) -> heme.Answer<Vec<heme.TextEdit>> {
    let edits: Vec<heme.TextEdit> = []
    trim(ctx, span, mut edits)
    .Value(move edits)
}

priv fn format_many(mut _state: State, ctx: heme.Context, input: heme.RangesFormattingParams, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.TextEdit>> {
    let edits: Vec<heme.TextEdit> = []
    for span in input.ranges {
        trim(ctx, span, mut edits)
    }
    .Value(move edits)
}

priv fn server() -> heme.Server<State> {
    heme.Server.new(move State {}, inline_completion: .Some(suggest),
        range_formatting: .Some(format_one), ranges_formatting: .Some(format_many))
}

test "complete inline and format two selections" {
    let client = heme.TestClient.new(server())?
    let uri = "untitled:sample"
    client.open(uri, "text", "hel\n a  b ")?
    let caret = heme.Position { line: 0, character: 3 }
    let list = client.inline_completion(uri, position: caret, trigger: .Automatic)?.get()?
    assert list.items[0].insert_text == .Text("lo")
    assert list.items[1].insert_text == .Snippet("lo(${"$"}{1:name})")
    let doc = client.workspace().documents.get(uri).get()?
    let left = doc.line_range(1, 0, 3).get()?
    let right = doc.line_range(1, 3, 6).get()?
    let options = heme.FormattingOptions { tab_size: 4, insert_spaces: true }
    let edits = client.ranges_formatting(uri, ranges: [left, right], options: options)?.get()?
    let doc = client.workspace().documents.get(uri).get()?
    assert doc.apply_edits(move edits)? == "hel\nab"
    client.shutdown()?
}
```

## Inline completion

For a suggestion that depends on the current document alone, put `inline_completion` in [`Reads`](parallel.md#choosing-a-provider). An immutable project index can supply more context through [`SnapshotReads<I>`](indexed-reads.md). Both take `ReadContext` and `InlineCompletionParams`. See [the call-site example](assists.md#show-the-active-argument). Use `Handlers.inline_completion` for streaming or access to mutable state.

[Inline completion](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_inlineCompletion) is separate from the completion menu. Registering `completion` does not enable it, or the reverse. Heme advertises `inlineCompletionProvider` only when the handler is present.

`input.trigger` is `.Invoked` for an explicit request and `.Automatic` while the user types. `input.selected` describes the highlighted entry when the completion menu is open. Accepting that entry would replace `selected.range` with `selected.text`, which is not in the document yet. A suggestion should normally extend that text and use the same range. Heme does not require this.

- `InlineCompletionItem.text(value)` inserts the value literally. `.snippet(value)` sends a [StringValue](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#stringValue) with tab stops and placeholders. LSP has no client capability for snippets here, so Heme cannot convert them for an editor that lacks support.
- `range` is the text to replace. It must be on one line.
- `filter_text` replaces the inserted text when the editor checks the item against what the user typed.
- `command` is a `heme.Command` that the editor runs after inserting the item. Its identifier cannot be blank.

An invalid range or command rejects the entire list with an internal error.

## Multi-range formatting

[Ranges formatting](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_rangesFormatting) extends the range formatting capability. Heme enables it only when all three conditions hold:

1. `range_formatting` is registered. The LSP capability always promises the single-range method too.
2. `ranges_formatting` is registered.
3. The editor sets `textDocument.rangeFormatting.rangesSupport` to true.

The server then advertises `{"rangesSupport":true}`. Otherwise `range_formatting` keeps its plain `true` capability, and the multi-range method yields `MethodNotFound`. Registering `ranges_formatting` alone advertises nothing.

Ranges arrive in the editor's order and can overlap or repeat. Each one is resolved like the range of `range_formatting`, as described in [Rename and formatting](editing.md#formatting-the-whole-document-or-a-selection). One invalid range rejects the request. An empty list returns no edits without calling the handler. The returned edits all refer to the original document and must not overlap, so merge overlapping ranges first if your formatter would edit the same text twice.

## Shared behavior

Return `.Empty` for a successful null, or `.Error` with a code and message. An unopened document returns null. A document that needs a full update yields `CONTENT_MODIFIED`. Malformed parameters yield `INVALID_PARAMS` before the handler runs. In a slow handler, poll between units of work with `if ctx.is_cancelled() { return .Empty }`. Heme then sends the cancellation error in place of the answer.

Heme sends one complete result. It does not stream partial inline completions.

The default `TestClient` offers both features. To test an older editor, pass `TestOptions` with `capabilities_json: .Some("{}")`.

# Send a long list in parts

A search through many files takes time. An editor that offers a `partialResultToken` with its request can show the first matches while the server looks for the rest. Heme supports this in two independent ways. Both are off until you use them.

| To do this | Use |
| --- | --- |
| Show matches before the search ends | `client.stream(ctx, mut found)` in the provider |
| Show calls or related types during a hierarchy search | `client.stream_hierarchy(workspace, item, mut found)` |
| Split a long list that is already complete | `Handlers.partial_batch_size` |

Both approaches work with the [20 list methods](#lists-that-can-arrive-in-parts) below. Automatic batching also works with [completions](#batch-a-completion-menu) and [code actions](#batch-a-code-action-menu). Provider signatures stay the same, and an editor without a token gets one ordinary reply.

## Show matches while the search runs

Collect matches in a vector and pass it to `client.stream` after each step of the search. At the end return the same vector.

Save this example as `pages_tests.blood` in the [greeting package](../README.md#build-your-first-server) and run `blood test --frozen -k 'one search serves'`.

```blood
namespace greeting

@derive(Copy)
priv struct Notes {}

// Find the lines with the same text in every open document.
priv fn find_uses(mut _state: Notes, ctx: heme.Context, query: heme.ReferenceParams, mut client: heme.Client)
    -> heme.Answer<Vec<heme.Location>> {
    let .Some(name) = ctx.document.line(query.position.line) else { return .Empty }
    let documents = ctx.workspace.documents
    let found: Vec<heme.Location> = []
    for uri in documents.uris() {
        if ctx.is_cancelled() { return .Empty }
        let .Some(doc) = documents.get(uri) else { continue }
        for n in 0..doc.line_count() {
            if doc.line(n) != .Some(name) { continue }
            let .Some(range) = doc.line_range(n, 0, name.len()) else { continue }
            found.push(doc.location(range))
        }
        client.stream(ctx, mut found)
    }
    .Value(move found)
}

test "one search serves editors with and without partial results" {
    let server = heme.Server.checked(move Notes {}, references: .Some(find_uses))?
    let editor = heme.TestClient.new(move server)?
    editor.open("untitled:a", "notes", "water\nfire\nwater")?
    editor.open("untitled:b", "notes", "water")?
    let start = heme.Position { line: 0, character: 0 }

    let plain = editor.references("untitled:a", position: start)?.get()?
    assert plain.len() == 3
    assert editor.messages().is_empty()

    editor.next_request(move heme.TestRequestOptions { partial_result_token: .Some(.String("uses")) })?
    let rest = editor.references("untitled:a", position: start)?.get()?
    let pages: Vec<Vec<heme.Location>> = editor.partial_results(.String("uses"))?
    assert rest.is_empty() && pages.len() == 2
    assert pages[0].len() == 2 && pages[1][0].uri == "untitled:b"
    let matches = editor.collect_items(.String("uses"), move rest)?
    assert matches.len() == plain.len()
    for i in 0..matches.len() {
        assert matches[i].uri == plain[i].uri && matches[i].range == plain[i].range
    }
    editor.shutdown()?
}
```

Use `collect_items` when the test cares about the list the editor displays.
Pass the token and the items from the final reply. Heme appends those items
after all matching pages, preserving order and duplicates. The same call
works when the provider sends the whole list in one reply. Use
`partial_results` to check page boundaries or read object payloads.
Both read only the most recent exchange, so call them before the next
request or notification.

Pass the request's `ctx` to `stream`, even while looking in other documents. Heme checks ranges against the original snapshot. If the editor accepts the page and there is room for it, `stream` sends the matches and empties `found`. When the token is missing, the queue is busy or the context points at another document, `found` keeps the items. Return whatever is left.

In the test the editor receives these messages, shown without their ranges.

```text
{"method":"$/progress","params":{"token":"uses","value":[{"uri":"untitled:a",…},{"uri":"untitled:a",…}]}}
{"method":"$/progress","params":{"token":"uses","value":[{"uri":"untitled:b",…}]}}
{"id":2,"result":[]}
```

- Pass the `ctx` that the provider received.
- `found` holds only what has not been sent. To skip duplicates across files, keep the keys you have seen in a separate set.
- Send after a useful amount of work, such as a file, and not after every match. Each part is a message of its own.
- A search that several providers share can take the send as a closure, `{ mut found => client.stream(ctx, mut found) }`.
- The [concurrent runner](../README.md#report-progress-and-stop-early) delivers each part while the search goes on, and `stream` can wait there for a slow editor. `Server.serve_stdio` and `TestClient` deliver everything when the provider returns.

## Split a finished list

Set a batch size if a provider builds its whole list anyway and an editor should not have to decode it in one piece.

```blood
let handlers = heme.Handlers<Notes> {
    references: .Some(find_uses)
    partial_batch_size: 500
}
```

Heme checks the complete list before it sends the first batch. A list of up to 500 visible items stays an ordinary reply. Heme counts folds after applying the editor’s line and range limits. Batches do not make the first match appear before the provider returns.

One size applies to all these methods. It also splits a longer list passed to `stream` or `stream_hierarchy`. Zero, the default, turns off automatic batching. `Server.checked` rejects a batch size if no registered handler can use it.

### Batch a completion menu

Set `partial_batch_size` alongside `completion` in `Handlers`. Heme checks every item and supplies the fields this editor needs immediately before sending the first page. The editor gets arrays of `CompletionItem` followed by an empty `[]` reply. Each item includes its own edit, commit characters and resolution data when applicable. There are no list defaults to apply to a page.

An `is_incomplete: true` list always stays in one reply so the editor knows to ask again. If the expanded pages exceed the queue budget, the ordinary reply still benefits from [list defaults](completion.md#large-lists).

The [downstream example](../tests/consumer/completion_tests.blood) checks both editor profiles and resolves an item from the second page.

### Batch a code action menu

Set `partial_batch_size` alongside `code_actions`. Return your usual list of choices. Heme filters by requested kind and resolves any fields the editor needs immediately. If a late action is broken, even the first page must omit preferred flags. This is why `Client.stream` cannot send an action early.

The editor gets arrays of actions, or arrays of commands in [legacy mode](actions.md). A paged menu ends with `[]`. When a page would exceed a queue or nesting limit, Heme can combine pages or keep the entire menu in the reply.

In a [test](../tests/consumer/local_actions_tests.blood), call `editor.code_action_pages(uri, token)?` before sending another message. It connects each edit to the document revision you requested. Apply a choice with `editor.apply_action(pages[1][0])?`. For a legacy menu, use `let pages: Vec<Vec<heme.Command>> = editor.partial_results(token)?`.

## Lists that can arrive in parts

| Provider | Items | What Heme checks or adapts in each part |
| --- | --- | --- |
| `references` | `Location` | Nothing |
| `definition`, `structure.declaration`, `structure.type_definition`, `structure.implementation` | `Location` or `LocationLink` | Links become locations if the editor lacks `linkSupport` for this method |
| `structure.document_highlight` | `DocumentHighlight` | Nothing |
| `structure.selection_range` | `SelectionRange` | One result per caret across all pages, in request order. Each parent must enclose the preceding range |
| `structure.folding_range` | `FoldingRange` | Columns, kinds and labels follow the editor. `rangeLimit` counts the folds of all parts together |
| `assists.document_links` | `DocumentLink` | Tooltips need `tooltipSupport` |
| `assists.code_lenses` | `CodeLens` | Nothing |
| `assists.document_colors` | `ColorInformation` | The color and its range must be valid |
| `assists.color_presentations` | `ColorPresentation` | Each choice must produce a valid set of edits for the requested range |
| `semantic.inlay_hint` | `InlayHint` | Each position must touch the requested range. Heme checks label links and edits |
| `semantic.inline_value` | `InlineValue` | Each value must fit in the requested range |
| `structure.moniker` | `Moniker` | The scheme and identifier must be present |
| `inline_completion` | `InlineCompletionItem` | Each range must fit on one line. Each command must have an identifier |
| `structure.incoming_calls` | `IncomingCall` | Call sites belong to the caller in each row |
| `structure.outgoing_calls` | `OutgoingCall` | Call sites belong to the input symbol's document |
| `structure.supertypes`, `structure.subtypes` | `HierarchyItem` | Selection, extent, document boundaries and depth of the lookup data |

For [selection ranges](structure.md#expand-a-selection), keep the original request context when calling `stream`. A progress message adds one object around an array result. A selection with exactly `MAX_SELECTION_PARENTS` can travel only in an ordinary reply. The same limit can affect deeply nested lookup data and command arguments in document links, code lenses and inlay hints.

If a page exceeds this nesting limit, `stream` leaves the vector intact, including tooltips the editor would omit. Return those items with the rest. Heme sends one ordinary reply when it fits. If you already sent a page, the request ends with `RequestFailed` so the editor can discard the incomplete result.

For inline completion, stream a vector of items and return the remaining items in `InlineCompletionList`. The progress messages carry arrays. The ordinary reply keeps its `items` wrapper. After a stream, `TestClient.inline_completion` decodes the final `[]` as an empty list. See the [downstream test for inline suggestions and hints](../tests/consumer/partial_results_tests.blood).

The two color methods return arrays even when the provider returns `.Empty`. A list that has already sent a page always ends with `[]` on success.

Anywhere else, and for items of another method, `stream` leaves the vector alone. A type outside this table does not compile.

These lists have a batch size of their own: [symbols](symbols.md#partial-results), [workspace diagnostics](pull.md#partial-results) and [semantic tokens](semantic.md). For any other method, `client.send_partial_result` sends a value unchanged. Its shape is then up to you. [Parallel](parallel.md) and [indexed reads](indexed-reads.md) send one answer, so register a provider that streams in `Handlers`.

## Stream a hierarchy

Pass the callback's workspace and its original input item to `stream_hierarchy`. An input may come from a dependency outside the open buffers. Heme checks positions against every available document and checks range ordering even for external files. Preparation returns one complete reply. The four [follow-up methods](structure.md#follow-a-hierarchy-across-files) can stream.

In this example the first line names a base type and each later line names a subtype. Save it as `subtype_tests.blood` in the [greeting package](../README.md#build-your-first-server).

```blood
namespace greeting

priv fn class_at(doc: heme.Document, line: u64) -> Option<heme.HierarchyItem> from {} {
    let name = doc.line(line)?
    if name.is_empty() { return .None }
    let range = doc.full_line_range(line)?
    let node = doc.hierarchy_item(name, .Class, range, range)
    if !node.set_snapshot_data(doc, line) { return .None }
    .Some(move node)
}

priv fn derived_types(mut _s: Greeting, workspace: heme.Workspace, item: heme.HierarchyItem, mut client: heme.Client)
    -> heme.Answer<Vec<heme.HierarchyItem>> {
    let .Some(0) = item.snapshot_data<u64>(workspace.documents) else { return .Empty }
    let .Some(doc) = workspace.documents.get(item.uri) else { return .Empty }
    let found: Vec<heme.HierarchyItem> = []
    for line in 1..doc.line_count() {
        if workspace.is_cancelled() { return .Empty }
        if class_at(doc, line) is .Some(node) { found.push(move node) }
        if found.len() == 2 { client.stream_hierarchy(workspace, item, mut found) }
    }
    .Value(move found)
}

test "a type hierarchy streams the first two names and returns the rest" {
    let structure = heme.StructureHandlers<Greeting> {
        prepare_type_hierarchy: .Some({ mut _s, ctx, point, mut _c =>
            let .Some(node) = class_at(ctx.document, point.line) else { return .Empty }
            .Value([move node])
        })
        subtypes: .Some(derived_types)
        supertypes: .Some({ mut _s, _ws, _item, mut _c => .Empty })
    }
    let server = heme.Server.checked(move Greeting {}, structure: move structure)?
    let c = heme.TestClient.new(move server)?
    let uri = "untitled:shapes"
    c.open(uri, "text", "Shape\nCircle\nTriangle\nSquare")?
    let roots = c.prepare_type_hierarchy(uri, .{ line: 0, character: 0 })?.get()?
    c.next_request(move heme.TestRequestOptions { partial_result_token: .Some(.Integer(7)) })?
    assert c.subtypes(roots[0])?.get()?.is_empty()
    let pages: Vec<Vec<heme.HierarchyItem>> = c.partial_results(.Integer(7))?
    assert pages.len() == 2 && pages[0].len() == 2 && pages[1][0].name == "Square"
    assert c.subtypes(roots[0])?.get()?.len() == 3
    c.shutdown()?
}
```

Here the provider returns the last name to Heme. Heme sends that name as the last page and ends the request with `[]`. Without a token the same provider returns all three names together. A progress message adds a level of nesting around lookup data. A page too deep to send stays in the vector. Return it with the remaining results so Heme can send a complete reply or report a failed stream.

## What the editor can rely on

- **Same items.** The parts, appended in order, equal the list that an editor without a token would get.
- **An empty end.** After the first part the reply is `[]`, even if the provider returns `.Empty`. LSP requires an empty result, and null would mean that nothing was found.
- **One shape.** A request sends locations or links and never both. A provider that mixes them fails the request.
- **Checked items.** Every part passes the checks of a complete reply. After an invalid item Heme sends no further parts and answers with `-32603`. A subsequent provider error cannot hide the validation failure.
- **Errors.** `.Error` after valid parts keeps its code, message and data. [LSP](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#partialResults) tells the editor to discard the parts of a failed request. After a cancellation it may show them as incomplete.
- **Cancellation.** Both streaming methods stop sending when the request is cancelled. Heme drops the parts still in the queue.

The outgoing queue allows 256 messages and 16 MiB per batch of checked sends. Heme counts the encoded bytes of each page, including the escaped token. It combines small batches to fit and reserves one message for any remaining matches from `client.stream`. An early flush in the concurrent runner frees the queue for the next page.

The automatic batches for symbols, semantic tokens and workspace diagnostics follow the same queue limits. Heme checks the full set of pages first. If even a combined page cannot fit, the answer stays in the ordinary reply.

When there is no room for the first page, the provider can still return a single ordinary answer. After the first page, all remaining matches must also travel in progress messages. If those matches cannot fit, Heme ends the request with `RequestFailed` (`-32803`) so the editor discards the incomplete list. For large searches, call `stream` regularly and keep other messages short.

## What it costs

A request without a token takes the same path as before. A [test](../heme/features/partial_items_performance_tests.blood) holds the extra check to zero allocations, however long the list. A part is written from your vector into one buffer of the exact size, without a copy of any item. Fold kinds and link tooltip preferences are read at initialization and reused across requests and pages.

```sh
blood bench --frozen --json -k bench_list_ --samples 7 --warmup-ms 50 --min-ms 50
```

The cases send 10,000 references as one reply, in batches of 500 and as streamed pages of 500. [Progress models](progress-verification.md#lists-in-parts) describes how the rules above are checked.

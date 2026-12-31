# Document and Workspace Symbols

Providers describe symbols once. Heme adapts each answer to the editor's capabilities, including its tags, symbol kinds, result shape and partial results.

```blood
priv fn outline(mut _s: Index, ctx: heme.Context, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.DocumentSymbol>> {
    let doc = ctx.document
    let .Some(whole) = doc.range(0, doc.text().len()) else { return .Empty }
    let .Some(name) = doc.line_range(0, 0, 1) else { return .Empty }
    .Value([heme.DocumentSymbol {
        name: "old_name", kind: .Struct, range: whole, selection_range: name
        tags: [.Deprecated]
    }])
}

let handlers = heme.Handlers<Index> {
    document_symbols: .Some(outline)
    document_symbol_label: .Some("Notes")
    document_symbol_batch_size: 200
}
```

Only `document_symbols` is required. The label and the batch size are optional.

## Deprecated symbols

Set `tags: [.Deprecated]` on a `DocumentSymbol`, including nested children, or on a `WorkspaceSymbol`. Heme sends one form of the marker.

| Editor | Document symbols | Workspace symbols |
| --- | --- | --- |
| `tagSupport.valueSet` contains 1 | `tags: [1]` | `tags: [1]` |
| No usable `tagSupport` | `deprecated: true` | `deprecated: true`, or no marker when the editor resolves ranges lazily |

LSP has no capability for the older `deprecated` flag, so Heme sends it whenever tags are unavailable. The flag belongs to `DocumentSymbol` and `SymbolInformation`. `WorkspaceSymbol`, the type used for lazy resolution, does not have it.

`textDocument.documentSymbol` and `workspace.symbol` each have their own `tagSupport`. One never enables the other.

## Symbol kinds

`symbolKind.valueSet` is also separate for each request. Heme sends a listed kind unchanged. Without a usable list, LSP allows only `File` through `Array`, so Heme replaces a newer kind.

| Kind | Replacement |
| --- | --- |
| `Object`, `Struct` | `Class` |
| `Key` | `Property` |
| `Null`, `EnumMember` | `Constant` |
| `Event`, `Operator` | `Function` |
| `TypeParameter` | `Variable` |

An unlisted newer kind gets the same replacement. An unlisted kind from the original range is sent as is, because an editor that supplies a list must handle other values.

## Trees and lists

Always return a tree. An editor without `hierarchicalDocumentSymbolSupport` receives `SymbolInformation[]` in depth-first order. Each location is the symbol's `selection_range`, and `containerName` is the parent's name. The flat form has no `detail`.

Heme validates every node against the immutable document used by the provider before sending any results. The same checks apply to ordinary handlers and parallel reads, for both tree and flat output.

- Keep `selection_range` inside `range`. Both must use exact scalar boundaries in the negotiated encoding and stop before the line terminator. Empty ranges are allowed, including `(0, 0)..(0, 0)` on an empty document.
- Count the root as level one. Hierarchical output allows `heme.MAX_DOCUMENT_SYMBOL_LEVELS` levels (62) so the complete JSON response and each progress message fit the decoder’s nesting limit. Flat output accepts trees up to 64 levels deep. Use the hierarchical limit for a provider serving both client types.
- Heme preserves the order you return. Siblings in document order or reverse order allow efficient range checks. An invalid endpoint or excessive depth rejects the whole request with an internal error.

## Label

An editor may show several outlines for one document. `document_symbol_label` names yours. Heme advertises it only to an editor with `labelSupport`, and other editors see `documentSymbolProvider: true`. With [work-done progress](work-done.md), the options combine.

```json
{ "documentSymbolProvider": { "label": "Notes", "workDoneProgress": true } }
```

`Server.checked` rejects a blank or multi-line label. `Server.new` leaves it out.

## Partial results

Set `document_symbol_batch_size` or `project.workspace_symbol_batch_size` to split a large answer when the request carries a `partialResultToken`. Zero, the default, always sends one reply.

- A batch counts top-level trees, flat entries or workspace symbols. A tree is never split.
- Heme checks and adapts the whole answer first. An invalid symbol or a failed range produces only an error.
- If a workspace symbol's lookup data fits the reply but exceeds the JSON nesting limit in a progress message, Heme keeps all the symbols in the reply. Editors without lazy range support receive eager locations and no lookup data.
- The reply after the batches is an empty array. A null or empty answer produces no batches.
- Batches grow to fit the remaining message slots. Heme counts the bytes of each page, including its escaped progress token. If only a single page fits, Heme joins the pages. If that page is also too large for the outgoing queue, the entire list stays in the ordinary reply.

The provider still returns the whole answer, so batching does not make the first symbols appear earlier. `client.send_partial_result` sends its value unchanged. If you use it for symbols, you must match the editor's shape, kinds and tags yourself. `client.stream` sends [references and other flat lists](partial-results.md) during a search. It does not take symbols.

## Match workspace labels

`WorkspaceSymbolParams.matches(name)` checks for an ordered subsequence.
Case uses simple Unicode folding. For example, `ks` can match `Kelvin ſcale`.
An empty query accepts every name. The client can rank the survivors.

If the label has several parts, check them together before allocating a
display string. `matches_parts` treats the pieces as a single name and adds
no separators of its own. A match can start in one piece and finish in another.

```blood
namespace greeting

priv fn matched_label(params: heme.WorkspaceSymbolParams, number: view str, title: view str) -> Option<str> from {} {
    if !params.matches_parts(["§ ", number, ". ", title]) { return .None }
    .Some("§ $number. $title")
}

test "only build the workspace label when its parts match" {
    let doc = heme.Document.new("untitled:chapter", "text", 1, "15\nTransport Act", .Utf16)
    let number = doc.line(0).get()?
    let title = doc.line(1).get()?
    let by_number = heme.WorkspaceSymbolParams { query: "5act" }
    let result = matched_label(by_number, number, title).get()?
    assert result == "§ 15. Transport Act" && by_number.matches(result)
    assert matched_label(heme.WorkspaceSymbolParams { query: "act5" }, number, title).is_none()
}
```

## Deferred workspace ranges

Return `WorkspaceSymbol.deferred` and register `resolve_workspace_symbol` to postpone a range. [Workspace providers](project.md) describes the callbacks. An editor whose `resolveSupport.properties` includes `location.range` receives `WorkspaceSymbol[]` with your data. For any other editor, Heme resolves every range during the search and sends `SymbolInformation[]`.

For an open file, each concrete workspace range must land on exact
character boundaries in the editor's encoding. Heme checks the entire
search before sending the first page, even when it resolves missing
ranges eagerly. A file awaiting a full text refresh cannot supply a
concrete range. For a closed file, Heme checks coordinate bounds and
ordering. The provider is responsible for matching its contents.

An editor can send a range from an earlier revision to
`workspaceSymbol/resolve`. A structurally valid range reaches the resolver
so it can refresh the location. If the resolver returns `.Empty` and the
old range no longer fits, Heme returns `ContentModified`. A newly supplied
range that does not fit produces `InternalError`. For open sources, use
[snapshot keys](provider-design.md#resolve-items-on-the-original-document)
to detect stale symbols even when the old coordinates still fit.

## Test it

`TestClient` advertises tags, all 26 kinds, hierarchy and labels in the default and `Modern` profiles. Read the label from `client.capabilities().symbols`. The `Minimal` [profile](test-profiles.md) has none of these, so use `flat_symbols` with it.

```sh
blood test --frozen -k 'symbol'
blood test --frozen --engine vm -k 'symbol'
```

The [capability matrix](../verification/symbols_tests.blood) compares every answer with values written from the specification.

| Matrix | Requests | Axes |
| --- | ---: | --- |
| Document symbols | 288 | 3 hierarchy, 6 tag and 4 kind offers, batch size, token |
| Workspace symbols | 576 | 3 resolve, 6 tag and 4 kind offers, resolver, batch size, token |
| Provider options | 36 sessions | Label or resolve offer, registration, work-done progress |

The offers include absent, empty, unrelated and malformed values. The matrix uses fixed symbols and one batch size, and it does not cover cancellation, dynamic registration or the concurrent runner.

See the LSP 3.18 definitions of [document symbols](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_documentSymbol) and [workspace symbols](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_symbol).

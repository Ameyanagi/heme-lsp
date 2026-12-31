# Navigation, document structure and hierarchies

Register providers in `Handlers<S>.structure`. The callbacks see the connection's service state and negotiated document coordinates. A callback returns `Answer.Value`, `Answer.Empty` for a successful null, or `Answer.Error` with an application code and message. The ordinary [definition and references handlers](../heme/features/handlers.blood) remain available alongside this group.

The top-level `definition` handler uses the same `Answer<GotoResult>` as declaration, type definition and implementation. The same function can be registered for all four. Use `.Location` for one location, `.Locations` for a list or `.Links` to distinguish a symbol's full range from its selection. Heme checks each target against available snapshots and converts links to selection locations for editors that lack link support for that method.

`references` takes `ReferenceParams` after the document context. The `position` is resolved against the current document. `include_declaration` defaults to false in the test editor. A call such as `client.references(uri, position: point, include_declaration: true)?` requests both uses and declarations.

Read-only navigation providers (`definition`, `references`, `document_highlight`, `declaration`, `type_definition` and `implementation`) can also run on worker threads via [parallel reads](parallel.md) or [indexed reads](indexed-reads.md) when they do not mutate service state or talk to `Client`.

## Expand a selection

This example offers the caret, then its line and then the document. The callback receives all requested positions in the original order, including duplicate carets. Heme resolves the positions before calling the service.

```blood
namespace outline

priv struct State {}

priv fn expand(mut _state: State, ctx: heme.Context, points: [heme.Position], mut _client: heme.Client)
    -> heme.Answer<Vec<heme.SelectionRange>> {
    let doc = ctx.document
    let whole = doc.full_range()
    let results: Vec<heme.SelectionRange> = []
    for point in points {
        let .Some(line) = doc.full_line_range(point.line) else { return .Empty }
        let item = heme.SelectionRange.at(point)
        let _ = item.widen(line)
        let _ = item.widen(whole)
        results.push(move item)
    }
    .Value(move results)
}

priv fn outline_server() -> heme.Server<State> {
    let structure = heme.StructureHandlers<State> { selection_range: .Some(expand) }
    let handlers = heme.Handlers<State> { structure: move structure }
    heme.Server.new(move State {}, move handlers)
}
```

`full_line_range` excludes the line break. `full_range()` covers the entire snapshot through `doc.end_position()`, including a trailing line break. `widen` skips a step when it would repeat the last selection, for instance on a one-line file.

Put the following test in a sibling `*_tests.blood` file. Each of the 14 requests has a typed `TestClient` method with the same name as its provider field.

```blood
namespace outline

test "expand the second line" {
    let client = heme.TestClient.new(outline_server())?
    let uri = "untitled:sample"
    client.open(uri, "text", "heading\r\n水🔬")?
    let point = heme.Position { line: 1, character: 1 }
    let items = client.selection_range(uri, [point])?.get()?
    assert items[0].range.start == point
    assert items[0].parents[0].end.character == 3
    assert items[0].parents[1].start.line == 0
    client.shutdown()?
}
```

## Provider signatures

The first argument is always `mut S` and the last is `mut Client`. The table shows the parameters between them and the type inside `Answer`. The [handler group](../heme/features/structure.blood) defaults every callback to `.None`.

| Provider and test client method | Callback arguments between state and client | Value |
| --- | --- | --- |
| `declaration`, `type_definition`, `implementation` | `Context, Position` | `GotoResult` |
| `document_highlight` | `Context, Position` | `Vec<DocumentHighlight>` |
| `moniker` | `Context, Position` | `Vec<Moniker>` |
| `folding_range` | `Context, FoldingSupport` | `Vec<FoldingRange>` |
| `selection_range` | `Context, [Position]` | `Vec<SelectionRange>` |
| `linked_editing_range` | `Context, Position` | `LinkedEditingRanges` |
| `prepare_call_hierarchy`, `prepare_type_hierarchy` | `Context, Position` | `Vec<HierarchyItem>` |
| `incoming_calls` | `Workspace, HierarchyItem` | `Vec<IncomingCall>` |
| `outgoing_calls` | `Workspace, HierarchyItem` | `Vec<OutgoingCall>` |
| `supertypes`, `subtypes` | `Workspace, HierarchyItem` | `Vec<HierarchyItem>` |

## Return the right span

- For a single jump return `.Value(.Location(doc.location(span)))`. For a list use `.Locations`. For a full symbol plus its name use `.Links` with `doc.location_link(whole, name)`. You can set `origin_selection_range` on the link. Heme checks each method's `linkSupport` independently and sends ordinary locations at the target selections when links are unavailable. An empty array decodes as `.Locations([])`. See [LocationLink](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#locationLink).
- `DocumentHighlight.kind` accepts `.Some(.Text)`, `.Some(.Read)` and `.Some(.Write)`. Omission means text. A `Moniker` carries a scheme, an opaque identifier and a uniqueness level. Its optional kind distinguishes imports, exports and local names.
- Build folds with `FoldingRange.lines(first, last)` or `FoldingRange.from_range(span)`. An omitted character means the end of that line. Like [gopls](https://github.com/golang/tools/blob/master/gopls/internal/golang/folding_range.go), a service can choose different boundaries for editors that fold whole lines. Check `support.line_folding_only`, `support.range_limit`, `support.supports_kind(kind)` and `support.collapsed_text`. Heme removes single-line folds and columns in line-only mode, drops unsupported kinds and labels, then keeps the first requested number of folds. Put important folds first.
- Return one selection per input position. Use `SelectionRange.new(span)` or `SelectionRange.at(point)` for a caret with no selection. The leaf must cover the caret. Append enclosing spans nearest first. `push_parent` returns false without changing the item if containment fails or the chain reaches `MAX_SELECTION_PARENTS`. Heme emits nested [parent objects](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_selectionRange) iteratively. The limit reserves space for the response and position fields within Blood's JSON depth bound.
- `LinkedEditingRanges` includes the range touching the requested caret and the other matching occurrences. Supply disjoint spans containing identical text, in the order the editor should receive them. The optional `word_pattern` goes to the editor for interpretation.

## Follow a hierarchy across files

Each hierarchy advertises one capability. Register preparation and both directions for that family. Incomplete families stay disabled. Call and type hierarchies are independent.

Preparation starts at a caret. Register it in `Handlers.structure`, [`Reads`](parallel.md#choosing-a-provider) or [`SnapshotReads`](indexed-reads.md). Keep `incoming_calls` and `outgoing_calls`, or `supertypes` and `subtypes`, in `Handlers.structure`. These callbacks receive the current workspace even if a worker prepared the original symbol. A dynamic registration enables all three methods together. A family with worker preparation can stream follow-ups and cannot advertise work-done progress.

Use `doc.hierarchy_item(name, kind, whole, selection)` or `HierarchyItem.new(name, kind, move location, selection)` for a service-managed dependency. The selected name must be inside the symbol's extent. Both hierarchy protocols use the [same item fields](../heme/features/hierarchy.blood). Optional `detail` and `tags` can describe the symbol, including `.Deprecated`.

As in [gopls call hierarchy](https://github.com/golang/tools/blob/master/gopls/internal/golang/call_hierarchy.go), group call sites for the same edge in `from_ranges`. These coordinates always belong to the caller's document. For an incoming edge that is `IncomingCall.caller.uri`. For an outgoing edge it is the input item's URI, even if `OutgoingCall.callee` points into a different file.

Attach a typed lookup key with `item.set_data(key)`. A follow-up can recover it with `item.data<MyKey>()`. Missing data yields `.None`. To distinguish an explicit null use `item.data<Option<MyKey>>()`. Heme retains the opaque value across decoding and re-encoding. Treat every field as client input. Check any version, project identity or cache key against live state before using it. A valid item alone cannot identify a document revision.

The editor can send an old item after the document shrinks. Heme checks the item's shape and that the selected name fits inside its extent. Check the key before using either range in the current document. Return `Answer.content_modified("Refresh the hierarchy")` for a stale lookup. Heme checks the ranges you return against the current text in open documents.

### Keep a lookup key valid for one open revision

An editor can close a file and reopen it at version 1. Use `item.set_snapshot_data(doc, key)` when your index belongs to the current open document. It stores a typed key with the document revision and a check over the URI, symbol name, kind and both ranges. It reads no document text. A different URI or a detached `Document.new` returns false and leaves the item unchanged.

In a follow-up, `item.snapshot_data<MyKey>(workspace.documents)` returns `.None` after an edit, a lost update or a close and reopen. It also returns `.None` for missing, malformed or mismatched data. The editor can omit presentation fields such as `detail` and `tags`. The check catches mixed-up fields. A client can still supply arbitrary data, so validate the key against your index. Keep these keys within one server connection.

In this example each line names a class that extends the previous one. A read provider identifies the class at the caret. The service follows the saved key up or down the hierarchy. Save the example as `hierarchy_key_tests.blood` in the [greeting package](../README.md#build-your-first-server) and run `blood test --frozen -k 'hierarchy keys expire'`.

```blood
namespace greeting

priv fn line_symbol(doc: heme.Document, line: u64) -> Option<heme.HierarchyItem> from {} {
    let name = doc.line(line)?
    if name.trim_view().is_empty() { return .None }
    let span = doc.full_line_range(line)?
    let item = doc.hierarchy_item(name, .Class, span, span)
    if !item.set_snapshot_data(doc, line) { return .None }
    .Some(move item)
}

priv fn type_reads() -> heme.Reads {
    heme.Reads { prepare_type_hierarchy: .Some({ ctx, at =>
        let .Some(item) = line_symbol(ctx.document, at.line) else { return heme.Answer.Empty }
        heme.Answer.Value([move item])
    }) }
}

priv fn adjacent(ws: heme.Workspace, item: heme.HierarchyItem, parent: bool)
    -> heme.Answer<Vec<heme.HierarchyItem>> {
    let .Some(line) = item.snapshot_data<u64>(ws.documents) else { return .Empty }
    let .Some(doc) = ws.documents.get(item.uri) else { return .Empty }
    let .Some(name) = doc.line(line) else { return .Empty }
    if name != item.name { return .Empty }
    if parent && line == 0 { return .Value([]) }
    let next = if parent { line - 1 } else { line + 1 }
    let .Some(found) = line_symbol(doc, next) else { return .Value([]) }
    .Value([move found])
}

test "hierarchy keys expire when the same file reopens" {
    let server = heme.Server.checked_with_reads(move Greeting {}, type_reads, structure: .{
        supertypes: .Some({ mut _s, ws, item, mut _c => adjacent(ws, item, true) })
        subtypes: .Some({ mut _s, ws, item, mut _c => adjacent(ws, item, false) })
    })?
    let c = heme.TestClient.new(move server)?
    let uri = "untitled:example"
    c.open(uri, "text", "Node\nCall")?
    let items = c.prepare_type_hierarchy(uri, .{ line: 1, character: 0 })?.get()?
    let parents = c.supertypes(items[0])?.get()?
    assert parents[0].name == "Node"
    assert c.subtypes(parents[0])?.get()?[0].name == "Call"
    c.close(uri)?
    c.open(uri, "text", "Node\nCall")?
    assert c.supertypes(items[0])?.is_none()
    c.shutdown()?
}
```

Document requests use the open overlay. Unopened and excluded targets return null. Hierarchy follow-ups may name external items, so the callback receives the workspace and no file is implicitly opened. A target awaiting a full update yields `CONTENT_MODIFIED`. Numeric bounds and range ordering apply everywhere. On the service, Heme also checks encoded character boundaries in each open document. A worker can check those boundaries only in its own document.

Malformed parameters yield `INVALID_PARAMS`. Invalid provider output yields an internal error before any result is sent. Disabled requests yield `MethodNotFound` before parameter decoding. Notifications for these request methods are ignored.

A provider returns its complete result unless you opt in. Definition, declaration, type definition, implementation, references, highlights, selections, monikers and folds can also [arrive in parts](partial-results.md), either while a search runs or split by a batch size. For incoming calls, outgoing calls, supertypes and subtypes, use [`client.stream_hierarchy(workspace, item, mut rows)`](partial-results.md#stream-a-hierarchy) with the callback's original input. Preparation always returns a single result.

This group covers the corresponding [Tower LSP Server 0.23.0 methods](https://docs.rs/tower-lsp-server/0.23.0/tower_lsp_server/trait.LanguageServer.html) using the [LSP language features](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#languageFeatures).

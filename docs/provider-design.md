# Designing a Blood provider

A useful default for Heme is a **functional core with a small mutable session**. Write the rule that computes an answer as a function over borrowed inputs. Give the connection its own state, and have callbacks read or update just the entries they need. Put editor messages in the callbacks that own those effects.

For example, a hover provider can count Unicode scalars when a document opens. Most keystrokes replace a single range. Subtract the number of removed scalars and add the number inserted. For a full replacement or a batch, count the final text once.

Save this as `counts_tests.blood` in the [greeting package](../README.md#build-your-first-server). Run `blood test --frozen -k 'the incremental count'`.

```blood
namespace greeting

priv fn count_after(ctx: heme.Context, edits: [heme.ContentChange], cached: Option<u64>) -> u64 {
    if cached is .Some(total) {
        if edits.is_empty() { return total }
        if edits.len() == 1 && edits[0] is .Ranged && ctx.previous is .Some(old) &&
            edits[0].byte_change(old) is .Some(change) {
            return total - change.removed.char_count() + change.inserted.char_count()
        }
    }
    ctx.document.text().char_count()
}

priv struct ScalarIndex { counts: Map<str, u64> = Map.new<str, u64>() }

priv fn open_text(mut index: ScalarIndex, ctx: heme.Context, mut _client: heme.Client) {
    index.counts.insert_str_view(ctx.document.uri(), ctx.document.text().char_count())
}

priv fn count_text(mut index: ScalarIndex, ctx: heme.Context, event: heme.DocumentChange, mut _client: heme.Client) {
    let uri: view str = ctx.document.uri()
    let total = count_after(ctx, event.edits, index.counts.lookup(uri))
    index.counts.insert_str_view(uri, total)
}

priv fn forget_text(mut index: ScalarIndex, _ws: heme.Workspace, uri: str,
    _why: heme.Removal, mut _client: heme.Client) {
    let _ = index.counts.remove(uri)
}

priv fn count_hover(mut index: ScalarIndex, ctx: heme.Context, _at: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.Hover> {
    let count = heme.Answer.from_option(index.counts.lookup(ctx.document.uri()))
    count.map { move n => heme.Hover { text: "$n scalars" } }
}

priv fn count_editor() -> heme.TestClient<ScalarIndex> fails { heme.TestError } {
    let server = heme.Server.new(move ScalarIndex {}, did_open: .Some(open_text), did_change: .Some(count_text),
        removed: .Some(forget_text), hover: .Some(count_hover))
    heme.TestClient.new(move server)?
}

test "the incremental count agrees with a clean open and forgets closed files" {
    let live = count_editor()?
    let uri = "untitled:count"
    let start = heme.Position { line: 0, character: 0 }
    live.open(uri, "text", "a🔬\r\nb")?
    assert live.hover(uri, start)?.get()?.contents.value == "5 scalars"
    let span = live.find(uri, "🔬")?
    live.change(uri, move [heme.TextEdit { range: span, new_text: "水槽" }])?
    live.check_rebuild(count_editor()?, uri, "a水槽\r\nb", |mut editor, path| {
        editor.hover(path, start)?
    })?
    assert live.hover(uri, start)?.get()?.contents.value == "6 scalars"
    live.change_content(uri, [])?
    assert live.hover(uri, start)?.get()?.contents.value == "6 scalars"
    live.change_content(uri, [heme.ContentChange.Full("first"), heme.ContentChange.Full("最後")])?
    assert live.hover(uri, start)?.get()?.contents.value == "2 scalars"
    live.close(uri)?
    assert live.state().counts.is_empty()
    live.shutdown()?
}
```

## What the example relies on

- The cache holds one count for each readable text document. `removed` discards the count on invalidation as well as close. A full replacement can restore the text after a lost edit. An empty version change leaves the text and the count intact.
- `byte_change(old)` uses the supplied range and borrows the removed and inserted text. Only the first edit in a batch refers to `ctx.previous`. That is why the example counts the final text for a batch.
- The edit removes an emoji that occupies two UTF-16 units and replaces it with two scalars. The test checks an independent expected answer as well as agreement with a fresh server. A shared bug can otherwise make both paths agree.

If you have only two snapshots, `doc.byte_change_since(old)` gives one replacement covering all the differences. It can scan the entire file. [Measure both approaches](verification.md#benchmarks) when a fresh computation is cheap. See [document events](document-events.md) for exact sequences and [Blood verification](verify-provider.md#use-bloods-model-interface) for checking a policy over every transition in a finite model.

## Compose provider results

In `count_hover`, `Answer.from_option` turns a missing index entry into a successful null reply. An empty list inside `Some` stays a list. Use `map` when a value always produces another value. Use `and_then` when the next step can return its own `Answer`, such as a lookup that can detect a stale version.

Both operations move the value into the callback. They skip the callback for `.Empty` and `.Error` and retain the error code, message and optional JSON data. A Blood failure raised by the callback propagates to the caller through `?`.

## Find a token at the caret

Suppose you want to show a hover over the number in `第１２条`. Choose which characters belong to the number. Heme finds the matching run on both sides of the caret, borrows the text and supplies the range to highlight. The same code works when the editor counts UTF-8 bytes, UTF-16 units or Unicode scalars.

Save this as `numbers_tests.blood` in the [greeting package](../README.md#build-your-first-server).

```blood
namespace greeting

@derive(Copy)
priv struct Numbers {}

priv fn number_hover(mut _s: Numbers, ctx: heme.Context, point: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.Hover> {
    let .Some(caret) = ctx.caret(point) else { return .Empty }
    let number = caret.token({ c => (c >= '0' && c <= '9') || (c >= 0xff10 && c <= 0xff19) })
    let .Some(found) = number else { return .Empty }
    .Value(heme.Hover { text: "Article ${found.text}", range: .Some(found.range) })
}

test "a hover covers only the article number" {
    let server = heme.Server.new(move Numbers {}, hover: .Some(number_hover))
    let client = heme.TestClient.new(move server)?
    let uri = "untitled:article"
    let point = client.open_at(uri, "notes", "🔬 第１|２条")?
    let result = client.hover(uri, point)?.get()?
    assert result.contents.value == "Article １２"
    assert result.range == .Some(client.find(uri, "１２")?)
    client.shutdown()?
}
```

`caret.token` includes the matching run just before a trailing caret. It returns `None` when neither neighbor matches. For a language with context-sensitive boundaries, run your scanner on `caret.line()` at `caret.byte_in_line()`. Pass its line-local byte offsets to `caret.span(start, end)` to get the same `LineSpan` with `text` and `range`. The line, `caret.prefix()` and `caret.suffix()` exclude the line break.

`Context` and `ReadContext` reuse the position already checked during dispatch. `doc.caret(point)` also works on a standalone snapshot. `caret.position()` gives the clamped editor position and `caret.offset()` gives the byte offset from the start of the file.

For a selection across lines, `doc.slice(range)` preserves the original line breaks. `doc.byte_range(range)` returns `(start, end)` with an exclusive end. Both follow `doc.replace` for editor input. Long columns clamp to the line end and `(doc.line_count(), 0)` means EOF. Reversed ranges, invalid lines and split scalars give `None`. Keep a copy with `.to_owned()` only if you need the text after the callback returns.

When a custom request takes a selection, `doc.normalize_selection(range)` gives you the same editor coordinates a formatting or code action provider receives. The selection must start on an existing line. Its end can be `(doc.line_count(), 0)`, which Heme converts to `doc.end_position()`. For example, selecting the last line of `"ab\nxyz"` from `(1, 0)` to `(2, 0)` gives the range from `(1, 0)` to `(1, 3)`.

## Resolve items on the original document

An editor can ask for a tooltip after the underlying text has changed. A version number alone is insufficient because the editor can close and reopen a file at version 1.

For open documents, attach a small lookup key with `item.set_snapshot_data(doc, key)`. In the resolver, `item.resolve_snapshot<Key>(workspace.documents)` returns the borrowed source and the key together. The same pair of methods works on [inlay hints](semantic.md), [workspace symbols](project.md#search-and-resolve-workspace-symbols), [links and code lenses](assists.md). For [hierarchy items](structure.md), use `snapshot_data<Key>` to retrieve the key alone.

This glossary has a term on line 0 and its definition on line 1. The hint looks up the definition only when the editor asks for its tooltip. The workspace symbol defers the location of the term. Neither resolver needs a second table of open documents.

```blood
namespace greeting

@derive(Copy)
priv struct Glossary {}

priv fn glossary_server() -> heme.Server<Glossary> {
    let h = heme.Handlers<Glossary> {}
    h.semantic.inlay_hint = .Some({ mut _s, ctx, span, mut _c =>
        let hint = heme.InlayHint { position: span.end, label: .Text(" (definition)") }
        if !hint.set_snapshot_data(ctx.document, 1u64) { return .Empty }
        .Value([move hint])
    })
    h.semantic.inlay_hint_resolve = .Some({ mut _s, workspace, hint, mut _c =>
        if !workspace.settings.inlay_hint_resolve_support().tooltip { return .Empty }
        let .Some(key) = hint.resolve_snapshot<u64>(workspace.documents) else {
            return .Error { code: heme.CONTENT_MODIFIED, message: "Refresh the glossary" }
        }
        let .Some(text) = key.document.line(key.value) else { return .Empty }
        let ready = hint.clone()
        ready.tooltip = .Some(.Text(text.to_owned()))
        .Value(move ready)
    })
    h.project.workspace_symbols = .Some({ mut _s, workspace, query, mut _c =>
        let .Some(doc) = workspace.documents.get("untitled:glossary") else { return .Empty }
        let .Some(term) = doc.line(0) else { return .Empty }
        if term.trim_view().is_empty() || !query.matches(term) { return .Value([]) }
        let symbol = heme.WorkspaceSymbol.deferred(term.to_owned(), .String, doc.uri().to_owned())
        if !symbol.set_snapshot_data(doc, 0u64) { return .Empty }
        .Value([move symbol])
    })
    h.project.resolve_workspace_symbol = .Some({ mut _s, workspace, symbol, mut _c =>
        let .Some(key) = symbol.resolve_snapshot<u64>(workspace.documents) else {
            return .Error { code: heme.CONTENT_MODIFIED, message: "Refresh the glossary" }
        }
        heme.Answer.from_option(key.document.full_line_range(key.value))
    })
    heme.Server.new(move Glossary {}, move h)
}

test "a glossary resolves a current definition and rejects a stale location" {
    let c = heme.TestClient.with_options(move glossary_server(), profile: .Modern)?
    let uri = "untitled:glossary"
    c.open(uri, "text", "Cedar\nAn evergreen tree")?
    let span = c.find(uri, "Cedar")?
    let hints = c.inlay_hint(uri, span)?.get()?
    let symbols = c.workspace_symbols("Cedar")?.get()?
    let ready = c.inlay_hint_resolve(hints[0])?
    assert ready.tooltip is .Some(.Text(text)) && text == "An evergreen tree"
    assert c.resolve_workspace_symbol(symbols[0])?.location.range == .Some(span)
    c.replace(uri, "Pine\nA conifer")?
    let stale = try c.resolve_workspace_symbol(symbols[0])
    assert stale is .Err(.Rejected { code, .. }) && code == heme.CONTENT_MODIFIED
    c.shutdown()?
}
```

The key belongs to one connection and one open revision. The editor controls the returned data. Validate the key against the live index and check any coordinates you add. For files that can stay closed, use `set_data` and your index's own revision check.

## Keep a selection after an edit

A tokenizer usually works in UTF-8 bytes. Editors often use UTF-16 columns.
Here a microscope takes four bytes and two UTF-16 units. The caret after
the following space is at byte five of its line, even though the editor
sent column three. Ask the caret for the span so the two units stay
separate.

Store byte offsets if the token can survive an edit on the same line.
`ByteChange.shift_span` keeps the original bytes together. For whole-line
updates, `LineChange.shift_range` moves editor positions directly when both
snapshots use the same position encoding. Recompute the token if either
mapping you use returns `None`. Recheck rules that depend on earlier text,
such as whether a token is inside a comment.

```blood
namespace greeting

test "a cached token follows its unchanged line across a multiline edit" {
    let before = heme.Document.new("untitled:note", "text", 1, "old\r\n🔬 TODO", .Utf16)
    let point = heme.Position { line: 1, character: 3 }
    let caret = before.caret(point).get()?
    let column = caret.byte_in_line()
    assert column == 5
    let token = caret.span(column, column + 4).get()?
    assert token.text == "TODO"
    let (start, end) = before.byte_range(token.range).get()?
    assert start == 10 && end == 14

    // An insertion immediately before the token moves its starting byte.
    let inline = heme.Document.new("untitled:note", "text", 2, "old\r\n🔬 urgent TODO", .Utf16)
    let delta = inline.byte_change_since(before).get()?
    let (first, last) = delta.shift_span(start, end).get()?
    assert delta.shift_offset(start) == .Some(first)
    assert inline.text()[first..last] == token.text
    assert inline.range(first, last).get()?.start.character == 10

    // An editor can end a whole-line selection one line past the file.
    let line = before.normalize_selection(heme.Range {
        start: .{ line: 1, character: 0 }, end: .{ line: 2, character: 0 }
    }).get()?
    assert line.end == before.end_position()
    let selection = heme.SelectionRange.new(token.range)
    assert selection.push_parent(line)
    assert selection.widen(before.full_range())
    let preview = heme.markdown_fence(caret.line())
    assert preview.contains("🔬 TODO")

    let after = heme.Document.new("untitled:note", "text", 2, "updated\r\ncontext\r\n🔬 TODO", .Utf16)
    let change = after.changes_since(before).get()?
    assert change.shift_line(0).is_none()
    assert change.shift_line(1) == .Some(2)
    let moved = change.shift_range(token.range).get()?
    assert change.shift_position(point) == .Some(moved.start)
    assert moved.start.line == 2 && moved.start.character == 3
    let (a, b) = after.byte_range(moved).get()?
    assert after.text()[a..b] == token.text
}
```

## Convert token coordinates

A tokenizer often reports UTF-8 byte offsets from the start of a line.
Use `doc.line_range(line, start, end)` for one token. For a stream, keep a
cursor from `doc.positions()`. Its `line_range` method accepts the same
arguments and reuses nearby columns even when a provider visits an earlier
token. You can switch between both directions on the same cursor.
Create a fresh cursor after an edit.

| Starting point | Cursor method | Result |
| --- | --- | --- |
| Absolute byte offset | `at(offset)` | Editor position |
| Absolute byte span | `range(start, end)` | Editor range |
| Bytes within a line | `line_range(line, start, end)` | Editor range |
| Editor position | `offset_at(point)` | Absolute byte offset |
| Editor range | `byte_range(range)` | Absolute byte span |

```blood
namespace greeting

test "a tokenizer reports line-local bytes and the editor receives UTF-16 columns" {
    let doc = heme.Document.new("untitled:expr", "text", 1, "defs\r\n🔬 水 = a", .Utf16)
    let cursor = doc.positions()
    let right = cursor.line_range(1, 11, 12).get()?
    let left = cursor.line_range(1, 5, 8).get()?
    assert right.start.character == 7 && left.start.character == 3
    assert doc.slice(left).get()? == "水"
    let icon = cursor.range(6, 10).get()?
    assert icon.start.line == 1 && icon.end.character == 2
    assert cursor.byte_range(left).get()? == (11u64, 14u64)
    assert cursor.offset_at(right.start).get()? == 17
    assert cursor.at(17).get()? == right.start
    assert cursor.line_range(1, 1, 4).is_none()
}
```

Line-relative ranges exclude the line terminator. A reversed span, a missing
line or an endpoint inside a UTF-8 scalar returns `None`. Converting from editor
coordinates clamps a long column to the end of the line and rejects a split
UTF-16 pair. Only `byte_range` accepts `(line_count, 0)` as an alternative EOF.

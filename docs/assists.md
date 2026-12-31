# Document links, code lenses, signatures and colors

Set `assists` on [`heme.Handlers<S>`](../heme/features/handlers.blood) to a [`heme.AssistHandlers<S>`](../heme/features/assist.blood) record. Each callback takes `mut S` first and `mut Client` last, and returns `heme.Answer<T>`. Register only the features your service implements.

| Handler | Arguments between them | Value of `T` |
| --- | --- | --- |
| [`document_links`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_documentLink) | `Context` | `Vec<DocumentLink>` |
| [`resolve_document_link`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#documentLink_resolve) | `Workspace, DocumentLink` | `DocumentLinkResolution` (`target` and/or `tooltip`) |
| [`code_lenses`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_codeLens) | `Context` | `Vec<CodeLens>` |
| [`resolve_code_lens`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#codeLens_resolve) | `Workspace, CodeLens` | `Command` |
| [`signature_help`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_signatureHelp) | `Context, Position, SignatureHelpContext` | `SignatureHelp` |
| [`document_colors`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_documentColor) | `Context` | `Vec<ColorInformation>` |
| [`color_presentations`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_colorPresentation) | `Context, Range, Color` | `Vec<ColorPresentation>` |

## Show a count without a button

Return `heme.CodeLens.label(range, "3 references")` from `code_lenses` for a single-line range. The resulting lens includes a title and an empty command ID. [VS Code renders the title as text](https://github.com/microsoft/vscode/blob/main/src/vs/editor/contrib/codelens/browser/codelensWidget.ts#L90-L97). Other editors decide how to display it. A resolver can return `heme.Command { title: "3 references", command: "" }` for the same effect.

Leaving the whole `command` field absent requests lazy resolution. A blank title or a command ID consisting only of spaces is invalid.

## Resolve a lens on demand

This example puts a lens on the first line. When the editor asks for a command, the resolver checks that the lens still belongs to the same open document. Closing and reopening the file invalidates the lens even if the text and editor version stay the same.

```blood
namespace downstream

@derive(Copy)
priv struct Lookup {}

priv fn lenses(mut _state: Lookup, ctx: heme.Context, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.CodeLens>> {
    let doc = ctx.document
    let .Some(range) = doc.full_line_range(0) else { return .Empty }
    if range.start == range.end { return .Value([]) }
    let lens = heme.CodeLens { range }
    if !lens.set_snapshot_data(doc, 0u64) { return .Empty }
    .Value([move lens])
}

priv fn lookup(mut _state: Lookup, workspace: heme.Workspace, lens: heme.CodeLens, mut _client: heme.Client)
    -> heme.Answer<heme.Command> {
    let .Some(key) = lens.resolve_snapshot<u64>(workspace.documents) else {
        return heme.Answer.content_modified("Refresh the code lenses")
    }
    if key.value != 0 || key.document.full_line_range(key.value) != .Some(lens.range) {
        return .Empty
    }
    let command = heme.Command { title: "Look up", command: "example.lookup" }
    command.add_argument(key.document.uri().to_owned())
    command.add_argument(lens.range)
    .Value(move command)
}

test "the editor can resolve a lens after an emoji" {
    let handlers = heme.Handlers<Lookup> {
        assists: heme.AssistHandlers {
            code_lenses: .Some(lenses)
            resolve_code_lens: .Some(lookup)
        }
    }
    let server = heme.Server.new(move Lookup {}, move handlers)
    let client = heme.TestClient.new(move server)?
    let uri = "untitled:entry"
    client.open(uri, "sample", "🔬水")?
    let items = client.code_lenses(uri)?.get()?
    assert items[0].command.is_none()
    let resolved = client.resolve_code_lens(items[0])?
    let command = resolved.command.get()?
    assert command.argument<str>(0)?.get()? == uri
    assert command.argument<heme.Range>(1)?.get()?.end.character == 3
    client.close(uri)?
    client.open(uri, "sample", "🔬水")?
    let stale = try client.resolve_code_lens(items[0])
    assert stale is .Err(.Rejected { code, .. }) && code == heme.CONTENT_MODIFIED
    client.shutdown()?
}
```

Both links and lenses support `set_snapshot_data(doc, value)`. Use a small key such as a line number or an index entry. It can be any `std.Json` value. The method returns `false` for a detached document, invalid line numbers or a multiline lens. Heme validates character boundaries when it encodes the list.

Use `let .Some(key) = item.resolve_snapshot<T>(workspace.documents) else { ... }` in the resolver. The returned `SnapshotData<T>` holds a borrowed `document` and the decoded `value`. Missing or malformed data, a mismatched range or method, and an expired document revision give `.None`. Keep these keys on one connection. The editor controls the returned JSON, so check the value and any relevant text against your own index before acting on it.

To show links or lenses while a slow provider is still running, [send them in parts](partial-results.md).

For an eager lens, set `command: .Some(command)` when constructing the item. An eager link uses `heme.DocumentLink { range, target: .Some(uri) }`. Omit the target or command only if its resolver is registered. Heme advertises `resolveProvider` separately for links and lenses. A resolver alone leaves the feature disabled.

`resolve_document_link` returns `heme.DocumentLinkResolution`, where omitted fields keep what the editor sent. Use `heme.DocumentLinkResolution.target(uri)` for only a target URI, `heme.DocumentLinkResolution.with_tooltip(uri, tooltip)` for both, or `heme.DocumentLinkResolution.tooltip(tooltip)` to supply or update only the tooltip on an existing link. Check `client.support().document_link_tooltips` before computing an expensive tooltip. This flag is cached at initialization. A helper with only `Settings` can use `settings.document_link_tooltip_support()`. Link tooltips may span multiple lines (including `\n`, `\r`, and `\t`) and contain Unicode. Heme rejects blank tooltips, non-formatting control characters (`0x00`–`0x1F` other than `\t`/`\n`/`\r`, `0x7F`, and `0x80`–`0x9F`), and non-string/structured JSON values on both provider output and inbound `documentLink/resolve`. Valid tooltips travel only to editors offering `textDocument.documentLink.tooltipSupport` and are omitted on downlevel while preserving the links.

## Discover links and lenses on workers

Put `document_links` or `code_lenses` in [`Reads`](parallel.md#choosing-a-provider) for a single-document calculation. Use [`SnapshotReads<I>`](indexed-reads.md) when the calculation also needs an immutable index. Both callbacks take `ReadContext` and return the same lists as the service handlers. Keep `resolve_document_link` and `resolve_code_lens` in `Handlers.assists`. A worker can omit a target or command only when the matching resolver exists.

Here the worker attaches the text under the link as its key. The resolver runs later on the service thread. It can compare the key with the current document even if the editor kept typing while the worker ran.

```blood
priv fn water_links(ctx: heme.ReadContext) -> heme.Answer<Vec<heme.DocumentLink>> {
    let .Some(range) = ctx.document.full_line_range(0) else { return .Empty }
    if ctx.document.slice(range) != .Some("水") { return .Value([]) }
    let link = heme.DocumentLink { range }
    if ctx.support.document_link_tooltips { link.tooltip = .Some("Look up 水") }
    if !link.set_snapshot_data(ctx.document, "水") { return .Empty }
    .Value([move link])
}

priv fn water_reads() -> heme.Reads {
    heme.Reads { document_links: .Some(water_links) }
}

priv fn resolve_link(mut _state: Lookup, workspace: heme.Workspace, link: heme.DocumentLink,
    mut client: heme.Client) -> heme.Answer<heme.DocumentLinkResolution> {
    let .Some(key) = link.resolve_snapshot<str>(workspace.documents) else {
        return heme.Answer.content_modified("Refresh the document links")
    }
    if key.value != "水" || key.document.slice(link.range) != .Some("水") { return .Empty }
    if client.support().document_link_tooltips {
        .Value(heme.DocumentLinkResolution.with_tooltip("untitled:water", "Open water"))
    } else {
        .Value(heme.DocumentLinkResolution.target("untitled:water"))
    }
}

test "a document link belongs to its source revision" {
    let server = heme.Server.checked_with_reads(move Lookup {}, water_reads, assists: .{
        resolve_document_link: .Some(resolve_link)
    })?
    let client = heme.TestClient.new(move server)?
    let uri = "untitled:entry"
    client.open(uri, "sample", "水")?
    let links = client.document_links(uri)?.get()?
    assert client.resolve_document_link(links[0])?.target == .Some("untitled:water")
    client.replace(uri, "海")?
    let stale = try client.resolve_document_link(links[0])
    assert stale is .Err(.Rejected { code, .. }) && code == heme.CONTENT_MODIFIED
    client.shutdown()?
}
```

For a key with a lifetime independent of an open document, use `set_data(value)` and `data<T>()`. A missing attachment and an explicit null both yield `.None` in this API, and Heme sends either one back as it came. Any other value must decode as `T`. Resolve requests carry the item without a document identifier. Include any required identity in your key. Heme preserves the range and data when filling in a target or command.

[`Command`](../heme/features/assist_items.blood) can hold different types in adjacent argument slots. Use `command.set_arguments(["one", "two"])` to replace the whole list with values of a single type. With no arguments the field is absent. An explicitly empty list remains `[]`. Returning a command does not execute it.

## Show the active argument

`client.support().reads.signature_help()` and `workspace.settings.signature_help_support()` report what the editor can use. Check `context` for trigger information, `markdown` for documentation and `offsets` for numeric parameter labels. With `per_signature`, each overload can highlight a different parameter. With `inactive`, the editor can explicitly clear the highlight. Heme adapts the reply even if you always return the richest form.

Set `signature_triggers` and `signature_retriggers` in `Handlers.assists`, including when the provider runs on a worker. Each trigger must be one Unicode scalar. Checked construction rejects duplicates and invalid entries. The callback receives `.Invoked`, `.Character(c)` or `.ContentChange` in `context.trigger`. Use `context.is_retrigger` and `context.active_signature_help` to keep the overload the user selected. Check `signatures` before indexing it, because an editor can send an empty list. Missing context means a manual invocation.

In the previous popup, an omitted `activeParameter` means `.Default`. An explicit `null` means `.Inactive`. Heme also recognizes the `-1` that VS Code can send back for an inactive popup. That exception applies only to `activeSignatureHelp.activeParameter`. Return `.Inactive` to clear the highlight in supporting editors.

Use `ctx.line_prefix(at)` for the call site. Its position uses the document's negotiated encoding. **Offsets inside a signature label always use UTF-16**, even in a UTF-8 or UTF-32 document. In the label below the bytes at 9 through 11 form 水. The corresponding label offsets are `[7, 8]`.

This example uses the same call site for signature help and an [inline suggestion](inline-and-ranges.md#inline-completion). Add it beside `Lookup` above. A worker can check `ctx.support.signature_help()` before formatting documentation.

```blood
priv fn water_signature(ctx: heme.ReadContext, at: heme.Position,
    _context: heme.SignatureHelpContext) -> heme.Answer<heme.SignatureHelp> {
    let prefix = ctx.line_prefix(at) ?? ""
    if !prefix.ends_with("fn(🔬, ") { return .Empty }
    let label = "fn(🔬, 水)"
    let parameters = heme.ParameterCursor.new(label)
    let .Some(scope) = parameters.parameter(3, 7) else { return .Empty }
    let .Some(water) = parameters.parameter(9, 12) else { return .Empty }
    let item = heme.SignatureInformation {
        label, documentation: .Some(.Text("Two inputs"))
        parameters: [move scope, move water]
        active_parameter: .Index(1)
    }
    .Value(heme.SignatureHelp { signatures: [move item], active_signature: .Some(0) })
}

priv fn water_suggestion(ctx: heme.ReadContext, input: heme.InlineCompletionParams)
    -> heme.Answer<heme.InlineCompletionList> {
    let prefix = ctx.line_prefix(input.position) ?? ""
    if input.selected.is_some() || !prefix.ends_with("fn(🔬, ") { return .Empty }
    .Value(heme.InlineCompletionList { items: [heme.InlineCompletionItem.text("水)")] })
}

priv fn call_reads() -> heme.Reads {
    heme.Reads { signature_help: .Some(water_signature), inline_completion: .Some(water_suggestion) }
}

test "two read providers describe the same call site" {
    let server = heme.Server.checked_with_reads(move Lookup {}, call_reads, assists: .{
        signature_triggers: ["("], signature_retriggers: [","]
    })?
    let editor = heme.TestClient.new(move server)?
    let uri = "untitled:call"
    editor.open(uri, "sample", "fn(🔬, ")?
    let position = heme.Position { line: 0, character: 7 }
    let help = editor.signature_help(uri, position)?.get()?
    assert help.signatures[0].label == "fn(🔬, 水)"
    let list = editor.inline_completion(uri, heme.InlineCompletionParams { position })?.get()?
    assert list.items[0].insert_text == .Text("水)")
    editor.shutdown()?
}
```

Use `ParameterInformation.named("water")` when the name appears in the label. For one byte span, `ParameterInformation.from_bytes(label, start, end)` works directly. A `ParameterCursor` reuses the preceding scan when you have several spans in byte order. To inspect an editor's previous signature, `cursor.text(parameter.label)` borrows the matching text and `cursor.span(parameter.label)` returns its UTF-8 byte offsets. For repeated names, both methods look for the next match and wrap to the start if needed. Numeric offsets identify the exact occurrence.

Use `.Index(i)` for a zero-based parameter, `.Default` to omit the field and `.Inactive` for an explicit lack of selection. Heme sends null only to clients supporting it. When the client lacks per-signature selection, Heme copies the selected overload's choice to the top level. Editors without label-offset support get the corresponding substring. Use `.Markdown(text)` for formatted documentation. Clients preferring plain text get the source as a string.

Heme reads these preferences once at initialization. A repeated `signatureInformation` group disables all four options. A repeated leaf such as `activeParameterSupport` disables only that option.

Parameter order determines what an active index selects. You can supply overlapping spans, repeat a name, or list arguments in a different order from the declaration. Heme validates these cases in both provider replies and the previous popup supplied on a retrigger. It preserves the list order when it converts offsets to text.

Ordered spans share one scan. For earlier offsets into Unicode text, Heme records a byte position roughly every 128 UTF-16 units. A position inside a surrogate pair is always invalid. Text parameters can share the same occurrence. Heme checks forward and reversed lists without an index and groups mixed names for a single search per group.

The 16 MiB reply limit includes the request ID, JSON escapes and the labels each client receives. If the same long span appears many times, sending text in place of offsets can put the reply over the limit. Heme returns `-32603` with the request ID in that case.

## Offer colors and replacements

Register `document_colors` and `color_presentations` independently in `Handlers.assists`, [`Reads`](parallel.md#choosing-a-provider) or [`SnapshotReads<I>`](indexed-reads.md). A worker sees an immutable document. Its presentation callback receives the normalized range and the chosen color, and `ctx.caret(range.start)` reuses the checked position. A missing document or index produces `[]` for either method.

Service handlers can send [partial results](partial-results.md). Pass a vector of colors or presentations to `client.stream` during the search, or set `Handlers.partial_batch_size` to split a long answer automatically. A worker returns the list in one reply.

Register both color handlers. They share the LSP `colorProvider` capability. Use `Color.rgb(r, g, b)` for opaque normalized components, `Color.rgba8(r, g, b, a)` for byte channels, or a `Color` record with all four components in `[0, 1]`. The color passed to the presentation provider may be a new value chosen by the user.

A `ColorPresentation` with only a `label` replaces the requested range with that label. Set `text_edit` to insert different text or replace another span. Every `additional_text_edits` entry refers to the same original document. Heme checks all edits together for exact coordinates, overlap and size. Preview the choice with `doc.apply_edits(move choice.edits(requested))?`. The server waits for an editor change before updating its document.

## Test the wire contract

The [typed test client](../heme/features/assist_client.blood) uses the handler names in the table. Pass a URI for document queries, an item for resolution, a URI and position for signature help, and a URI, range and color for presentations. Use `signature_help_with(uri, at, move context)` to simulate a trigger or retrigger. See the [complete round trip](../heme/features/assist_client_tests.blood).

- `.Empty` returns null for links, lenses and signatures, the original item for a resolver, and `[]` for either color method. Zero signatures also produce null.
- Heme rejects unavailable methods with `-32601` before inspecting parameters. An invalid request to a registered handler gets `-32602`. A lost snapshot gets `-32801`.
- Provider ranges must be exact, even when an editor supplies an overlong column that Heme clamps on input. A lens must fit on one line, as the specification recommends. For a multi-line declaration use the range of its name. A resolved lens needs a title. Use a command that reveals the counted items if the editor does not support informational labels. Invalid provider output gets `-32603`. Return `.Error { code, message }` for application failures.

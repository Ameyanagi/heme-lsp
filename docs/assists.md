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

This example puts a lens on the first line. The editor returns the lens when it needs the command. The resolver checks the current document before sending a URI and range to a command implemented by an editor extension.

```blood
namespace downstream

@derive(Copy)
priv struct Lookup {}

@derive(std.Json)
priv struct LensKey { uri: str, version: i32 }

priv fn lenses(mut _state: Lookup, ctx: heme.Context, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.CodeLens>> {
    let doc = ctx.document
    let .Some(first) = doc.line(0) else { return .Empty }
    if first.is_empty() { return .Value([]) }
    let .Some(range) = doc.line_range(0, 0, first.len()) else { return .Empty }
    let lens = heme.CodeLens { range }
    lens.set_data(LensKey { uri: doc.uri().to_owned(), version: doc.version() })
    .Value([move lens])
}

priv fn lookup(mut _state: Lookup, workspace: heme.Workspace, lens: heme.CodeLens, mut _client: heme.Client)
    -> heme.Answer<heme.Command> {
    let .Some(key) = lens.data<LensKey>() ?? .None else {
        return .Error { code: heme.INVALID_PARAMS, message: "Missing lookup key" }
    }
    let .Some(doc) = workspace.documents.get(key.uri) else { return .Empty }
    let .Some(first) = doc.line(0) else { return .Empty }
    if key.version != doc.version() || doc.line_range(0, 0, first.len()) != .Some(lens.range) {
        return .Error { code: heme.CONTENT_MODIFIED, message: "The first line changed" }
    }
    let command = heme.Command { title: "Look up", command: "example.lookup" }
    command.add_argument(key.uri)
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
    assert command.argument<str>(0)? == .Some(uri)
    assert command.argument<heme.Range>(1)?.get()?.end.character == 3
    client.shutdown()?
}
```

To show links or lenses while a slow provider is still running, [send them in parts](partial-results.md).

For an eager lens, set `command: .Some(command)` when constructing the item. An eager link uses `heme.DocumentLink { range, target: .Some(uri) }`. Omit the target or command only if its resolver is registered. Heme advertises `resolveProvider` separately for links and lenses. A resolver alone leaves the feature disabled.

`resolve_document_link` returns `heme.DocumentLinkResolution`, where omitted fields keep what the editor sent. Use `heme.DocumentLinkResolution.target(uri)` for only a target URI, `heme.DocumentLinkResolution.with_tooltip(uri, tooltip)` for both, or `heme.DocumentLinkResolution.tooltip(tooltip)` to supply or update only the tooltip on an existing link. Check `client.support().document_link_tooltips` before computing an expensive tooltip. This flag is cached at initialization. A helper with only `Settings` can use `settings.document_link_tooltip_support()`. Link tooltips may span multiple lines (including `\n`, `\r`, and `\t`) and contain Unicode. Heme rejects blank tooltips, non-formatting control characters (`0x00`–`0x1F` other than `\t`/`\n`/`\r`, `0x7F`, and `0x80`–`0x9F`), and non-string/structured JSON values on both provider output and inbound `documentLink/resolve`. Valid tooltips travel only to editors offering `textDocument.documentLink.tooltipSupport` and are omitted on downlevel while preserving the links.

```blood
priv fn resolve_link(mut _state: Lookup, workspace: heme.Workspace, link: heme.DocumentLink,
    mut client: heme.Client) -> heme.Answer<heme.DocumentLinkResolution> {
    let .Some(key) = link.data<LensKey>() ?? .None else {
        return .Error { code: heme.INVALID_PARAMS, message: "Missing link key" }
    }
    if workspace.documents.version(key.uri) != .Some(key.version) {
        return .Error { code: heme.CONTENT_MODIFIED, message: "The link target changed" }
    }
    if client.support().document_link_tooltips {
        .Value(heme.DocumentLinkResolution.with_tooltip("untitled:water", "Open water"))
    } else {
        .Value(heme.DocumentLinkResolution.target("untitled:water"))
    }
}
```

Resolve requests carry the item without a document identifier. Use `set_data(value)` and `data<T>()` on either item for typed state. A missing attachment and an explicit null both yield `.None`, and Heme sends either one back as it came. Any other value must decode as `T`. The editor can alter the item, so check identity, version and any relevant text again. If an operation depends on one specific document lifetime, track a generation in your service as versions can repeat after reopening. Heme keeps the range and data when filling in a target or command. It cannot verify scalar boundaries without a source document.

[`Command`](../heme/features/assist_items.blood) can hold different types in adjacent argument slots. Use `command.set_arguments(["one", "two"])` to replace the whole list with values of a single type. With no arguments the field is absent. An explicitly empty list remains `[]`. Returning a command does not execute it.

## Show the active argument

Set `signature_triggers: ["("]` and `signature_retriggers: [","]` next to `signature_help`. Triggers also work while help is visible. Each advertised character must be one Unicode scalar. Heme drops duplicates and invalid entries. The callback receives `.Invoked`, `.Character(c)` or `.ContentChange` in `context.trigger`. Use `context.is_retrigger` and `context.active_signature_help` to keep the overload the user selected. Check `signatures` before indexing it, because an editor can send an empty list. Missing context means a manual invocation.

Use `ctx.line_prefix(at)` for the call site. Its position uses the document's negotiated encoding. **Offsets inside a signature label always use UTF-16**, even in a UTF-8 or UTF-32 document. In the label below the bytes at 9 through 11 form 水. The corresponding label offsets are `[7, 8]`.

```blood
priv fn signature(mut _state: Lookup, _ctx: heme.Context, _at: heme.Position,
    _context: heme.SignatureHelpContext, mut _client: heme.Client) -> heme.Answer<heme.SignatureHelp> {
    let label = "fn(🔬, 水)"
    let .Some(water) = heme.ParameterInformation.from_bytes(label, 9, 12) else { return .Empty }
    let item = heme.SignatureInformation {
        label, documentation: .Some(.Text("Two inputs"))
        parameters: [heme.ParameterInformation.named("🔬"), move water]
        active_parameter: .Index(1)
    }
    .Value(heme.SignatureHelp { signatures: [move item], active_signature: .Some(0) })
}
```

Use `.Index(i)` for a zero-based parameter, `.Default` to omit the field and `.Inactive` for an explicit lack of selection. Heme sends null only to clients supporting it. When the client lacks per-signature selection, Heme copies the selected overload's choice to the top level. Editors without label-offset support get the corresponding substring. Use `.Markdown(text)` for formatted documentation. Clients preferring plain text get the source as a string.

Heme reads these preferences once at initialization. A repeated `signatureInformation` group disables all four options. A repeated leaf such as `activeParameterSupport` disables only that option.

## Offer colors and replacements

Both color methods support [partial results](partial-results.md). Pass a vector of colors or presentations to `client.stream` during the search, or set `Handlers.partial_batch_size` to split a long answer automatically.

Register both color handlers. They share the LSP `colorProvider` capability. Use `Color.rgb(r, g, b)` for opaque normalized components, `Color.rgba8(r, g, b, a)` for byte channels, or a `Color` record with all four components in `[0, 1]`. The color passed to the presentation provider may be a new value chosen by the user.

A `ColorPresentation` with only a `label` replaces the requested range with that label. Set `text_edit` to insert different text or replace another span. Every `additional_text_edits` entry refers to the same original document. Heme checks all edits together for exact coordinates, overlap and size. Preview the choice with `doc.apply_edits(move choice.edits(requested))?`. The server waits for an editor change before updating its document.

## Test the wire contract

The [typed test client](../heme/features/assist_client.blood) uses the handler names in the table. Pass a URI for document queries, an item for resolution, a URI and position for signature help, and a URI, range and color for presentations. Use `signature_help_with(uri, at, move context)` to simulate a trigger or retrigger. See the [complete round trip](../heme/features/assist_client_tests.blood).

- `.Empty` returns null for links, lenses and signatures, the original item for a resolver, and `[]` for either color method. Zero signatures also produce null.
- Heme rejects unavailable methods with `-32601` before inspecting parameters. An invalid request to a registered handler gets `-32602`. A lost snapshot gets `-32801`.
- Provider ranges must be exact, even when an editor supplies an overlong column that Heme clamps on input. A lens must fit on one line, as the specification recommends. For a multi-line declaration use the range of its name. A resolved lens needs a title. Use a command that reveals the counted items if the editor does not support informational labels. Invalid provider output gets `-32603`. Return `.Error { code, message }` for application failures.

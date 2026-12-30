# Virtual documents and folding refresh

Register a virtual-document content provider on [`Handlers.project`](../heme/features/project.blood) with `project.text_document_content` and trigger editor refreshes through [`Client`](../heme/session/virtual_documents.blood). Both features are opt-in and follow the [LSP 3.18 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_textDocumentContent) and Tower LSP Server 0.24 RC conventions.

No callback grants filesystem, network or external server access. Virtual document content comes solely from your service state `S` and the read-only `Workspace` view.

## Serve virtual documents

Declare the URI schemes your server handles and supply a typed provider inline. Its `run` function receives `mut S`, `Workspace`, `TextDocumentContentParams` and `mut Client`. Register it with `Server.new(move State {}, project: .{ ... })`.

To discover schemes after initialization, select `dynamic_providers: [.TextDocumentContent]` and use [`client.register_content_schemes`](dynamic-registration.md#choose-what-to-register). Editors with dynamic registration use the acknowledged schemes as their allowlist. Other editors use the static behavior below.

```blood
namespace virtual_demo

priv struct Store {
    revision: u64 = 1
}

priv fn read_virtual(mut store: Store, _workspace: heme.Workspace, params: heme.TextDocumentContentParams,
    mut _client: heme.Client) -> heme.Answer<heme.TextDocumentContentResult> {
    if params.uri == "virtual:missing" { return .Empty }
    .Value(heme.TextDocumentContentResult { text: "generated revision ${store.revision}\n" })
}

priv fn on_config(mut store: Store, workspace: heme.Workspace, mut client: heme.Client) {
    let .Ok(.Some(rev)) = try workspace.settings.configuration<u64>() else { return }
    store.revision = rev
    let _ = try client.text_document_content_refresh("virtual:generated.txt")
    let _ = try client.folding_range_refresh()
}

test "virtual documents and refreshes" {
    let server = heme.Server.new(move Store {}, project: .{
        did_change_configuration: .Some(on_config)
        text_document_content: .Some(.{
            schemes: ["virtual"]
            run: read_virtual
        })
    })
    let editor = heme.TestClient.new(move server)?
    assert editor.text_document_content("virtual:generated.txt")?.text == "generated revision 1\n"
    editor.did_change_configuration(2u64)?
    let refreshes = editor.text_document_content_refreshes()?
    assert refreshes.len() == 1 && refreshes[0].uri == "virtual:generated.txt"
    editor.respond_null(refreshes[0].id)?
    assert editor.text_document_content("virtual:generated.txt")?.text == "generated revision 2\n"
    editor.shutdown()?
}
```

### Capability negotiation and scheme filters

Heme follows the [initialization rule for missing client capabilities](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/general/initialize.md#clientCapabilities). Use an [empty capability object](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/workspace/textDocumentContent.md) to request static support. An omitted object leaves the provider and refresh request disabled.

- **Client capability:** Heme enables `workspace/textDocumentContent` only when the editor advertises a valid `capabilities.workspace.textDocumentContent` object (`TextDocumentContentClientCapabilities`, including `{}` or `{"dynamicRegistration": false | true}`). Missing, null, non-object, duplicate or malformed entries disable the feature without affecting unrelated workspace capabilities.
- **Derived server capability:** When enabled with at least one valid scheme, Heme advertises `capabilities.workspace.textDocumentContent` (`TextDocumentContentOptions { schemes }`) nested alongside any enabled `workspaceFolders` and `fileOperations` under `capabilities.workspace`. Leaving `text_document_content` unset keeps `capabilities.workspace` unchanged.
- **Scheme validation:** Declared schemes are validated against RFC 3986 scheme syntax (`ALPHA *( ALPHA / DIGIT / "+" / "-" / "." )`, bounded to 4,096 bytes) and deduplicated in declaration order. An empty list or a list with no valid schemes disables the provider.
- **Request validation:** Incoming `workspace/textDocumentContent` requests must supply a unique string `uri` with valid RFC 3986 scheme syntax and no whitespace or control characters, and its exact scheme must appear in the declared `schemes` allowlist. Undeclared schemes and malformed parameters return `InvalidParams` (`-32602`) before invoking the callback. Disabled or unnegotiated requests return `MethodNotFound` (`-32601`) before parsing parameters. Notifications without an `id` stay silent.
- **Response and error validation:** LSP 3.18 requires a `TextDocumentContentResult { text }` object, never `null`.
  - `.Value(TextDocumentContentResult { text })` returns `{"text": ...}` (including empty text `""` and Unicode/CRLF content). Responses exceeding `MAX_MESSAGE_BYTES` (16 MiB) fail with `-32603`.
  - `.Empty` returns `RequestFailed` (`-32803`) rather than `null`.
  - `.Error { code, message, data }` preserves the error code, message (using a non-empty fallback if empty) and optional `JsonValue` data (`Answer.error_with_data`, `Answer.cancelled`). Invalid error data or oversized error payloads fail with `-32603`.
- **Open overlay separation:** Serving `workspace/textDocumentContent` never modifies `Server.documents()`. If the editor subsequently opens the virtual URI, it synchronizes it through ordinary `textDocument/didOpen` / `didChange` / `didClose` notifications.

## Refresh virtual documents and folding ranges

Both server-to-client refresh APIs sit on [`Client`](../heme/session/virtual_documents.blood) and share the common bounded outbound client RPC queue (`MAX_CLIENT_REQUESTS`, `MAX_CLIENT_MESSAGES`, `MAX_MESSAGE_BYTES`, monotonic non-wrapping IDs, `cancel_request`, `Handlers.response` correlation and shutdown/EOF cleanup).

| Method on `Client` | LSP method | Required editor capability | Parameters |
| --- | --- | --- | --- |
| `text_document_content_refresh(uri)` | `workspace/textDocumentContent/refresh` | `capabilities.workspace.textDocumentContent` object (`ClientFeatures.text_document_content_refresh`) | `TextDocumentContentRefreshParams { uri }` |
| `folding_range_refresh()` | `workspace/foldingRange/refresh` | `capabilities.workspace.foldingRange.refreshSupport == true` (`ClientFeatures.folding_range_refresh`) | Omitted (no params) |

- Calling either method before `initialized` or after `shutdown` fails with `ClientError.NotReady`.
- Missing, disabled, misplaced (for example `textDocument.foldingRange`), duplicate or malformed capability flags fail with `ClientError.Unsupported`.
- `text_document_content_refresh` validates `uri` syntax before sending and fails with `ClientError.InvalidParams` on invalid URIs. Failed admission consumes no request ID or queue slot.
- Both methods expect a `null` acknowledgement (`reply.is_null()`) or a JSON-RPC error in `Handlers.response`.

## Test with `TestClient`

[`heme/testing/virtual_documents.blood`](../heme/testing/virtual_documents.blood) adds typed test helpers on `TestClient`:

- `text_document_content(uri)` sends `workspace/textDocumentContent` and decodes `TextDocumentContentResult`.
- `text_document_content_refreshes()` returns all `TextDocumentContentRefresh { id, uri }` requests emitted by the last action.
- `folding_range_refreshes()` returns the request IDs of all `workspace/foldingRange/refresh` requests emitted by the last action.
- `pending_client_requests()` inspects outstanding server-to-client requests.

`TestClient.new` advertises `workspace.textDocumentContent: {}` by default so virtual document providers work out of the box. Use `TestOptions.set_capabilities(...)` to enable `workspace.foldingRange.refreshSupport` or to simulate minimal editors without virtual document support.

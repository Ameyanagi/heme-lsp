# Saves and workspace providers

Register the callbacks you need on [`Handlers.project`](../heme/features/project.blood). Each server owns its handlers, settings and open documents. Leaving the group empty preserves the original initialization reply. An unavailable request returns `MethodNotFound` (`-32601`). Malformed parameters on an available request return `InvalidParams` (`-32602`). Notifications never get a JSON-RPC response. A callback can still publish diagnostics or send a message through `Client`.

## Propose an edit before saving

This sibling test enables a final newline through configuration. It asks for the save edits, checks the original version, then applies the edits as the editor would.

```blood
namespace project_demo

@derive(Copy)
priv struct Service { newline: bool = false }

@derive(Copy, std.Json)
priv struct Preferences { newline: bool }

priv fn configure(mut service: Service, workspace: heme.Workspace, mut _client: heme.Client) {
    let .Ok(settings) = try workspace.settings.configuration<Preferences>() else { return }
    service.newline = settings is .Some(p) && p.newline
}

priv fn before_save(mut service: Service, ctx: heme.Context, reason: heme.TextDocumentSaveReason,
    mut _client: heme.Client)
    -> heme.Answer<Vec<heme.TextEdit>> {
    let doc = ctx.document
    if !service.newline || !(reason is .Manual) || doc.text().ends_with("\n") { return .Empty }
    let end = doc.text().len()
    let .Some(range) = doc.range(end, end) else { return .Empty }
    .Value([heme.TextEdit { range, new_text: "\n" }])
}

test "save edits are proposals" {
    let handlers = heme.Handlers<Service> { project: heme.ProjectHandlers {
        did_change_configuration: .Some(configure)
        will_save_wait_until: .Some(before_save)
    } }
    let editor = heme.TestClient.new(heme.Server.new(move Service {}, move handlers))?
    let uri = "untitled:draft"
    editor.open(uri, "text", "水🔬")?
    editor.did_change_configuration(Preferences { newline: true })?
    let edits = editor.will_save_wait_until(uri, .Manual)?.get()?
    assert editor.workspace().documents.get(uri).get()?.version() == 1
    editor.apply_edits(uri, move edits)?
    assert editor.workspace().documents.get(uri).get()?.text() == "水🔬\n"
    editor.shutdown()?
}
```

Heme negotiates the three [save methods](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_willSave) independently using the corresponding flags under `textDocument.synchronization`.

| Handler | Callback input after service state | Result or effect |
| --- | --- | --- |
| `will_save` | `Context`, `TextDocumentSaveReason`, `mut Client` | Observe a pending save |
| `will_save_wait_until` | `Context`, `TextDocumentSaveReason`, `mut Client` | `Answer<Vec<TextEdit>>` with simultaneous edits in the negotiated encoding |
| `did_save` | `Context`, `Option<str>`, `mut Client` | Observe a completed save. Set `save_include_text: true` to request a copy of the saved text |

The reasons are `.Manual`, `.AfterDelay` and `.FocusOut`. Save notifications require a readable open document. Its URI must match the one used to open it, and can contain spaces or lack a scheme. Heme checks the syntax of every other URI. The text in `did_save` is `.None` if the editor omits it or sends null. A wait request returns null for a missing document and `ContentModified` (`-32801`) for an invalidated one. Heme checks edit boundaries, size and overlap. Save events never replace the open text, advance its version or repair a lost change. Even when the editor includes different text in [`didSave`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_didSave), only a synchronized document change can update the snapshot.

## Search and resolve workspace symbols

Register `workspace_symbols` to receive `Workspace`, `WorkspaceSymbolParams` and `mut Client`. Return `Answer<Vec<WorkspaceSymbol>>`. The query can be empty. `params.matches(name)` implements an ordered subsequence match with simple Unicode case folding. The handler decides which index or open documents to search.

Use [`params.matches_parts`](symbols.md#match-workspace-labels) to search a
label composed of borrowed strings before allocating the final name.

- Use `WorkspaceSymbol.at(name, kind, move doc.location(range))` for a known location. Set `container` and `tags` as needed. Heme adapts symbol kinds and the `.Deprecated` tag to the client's workspace symbol capabilities. [Document and workspace symbols](symbols.md) lists the fallbacks and the batching option.
- Use `WorkspaceSymbol.deferred(name, kind, uri)` and `symbol.set_data(key)` to postpone computing the range. Register `resolve_workspace_symbol` with `Workspace`, `WorkspaceSymbol` and `mut Client` arguments. Read the key with `symbol.data<Key>()`, recheck it against your index and return `Answer<Range>`. Heme fills in the range and preserves the other fields. An empty answer keeps a range the editor already sent. Without one it becomes `RequestFailed` because a [resolve response](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_symbolResolve) requires a symbol.
- Heme advertises `workspaceSymbolProvider.resolveProvider` only when both callbacks exist and `workspace.symbol.resolveSupport.properties` includes `location.range`. For other clients it resolves deferred entries during search and omits private data. A missing range without a resolver is a provider error.
- Optional progress tokens use `ProgressToken.Integer` or `ProgressToken.String`. Return one complete list. Heme can [send it in batches](symbols.md#partial-results) when the request includes a partial result token.

If the symbol comes from an open document, call `symbol.set_snapshot_data(doc, key)`
instead of `set_data`. A detached document or mismatched URI leaves existing
data in place and returns `false`. In either eager or deferred resolution,
`symbol.resolve_snapshot<Key>(workspace.documents)` checks that the source
revision, name, container and compatible symbol kind still match. A legacy
kind such as `Class` for `Struct` is valid. An existing range must fit the
source. A successful match returns the borrowed document and lookup key.
Check the key against your index before using it. See the
[glossary example](provider-design.md#resolve-items-on-the-original-document).

## Receive workspace events

Every callback below receives `mut S`, the current `Workspace` and a final `mut Client`. Register each event explicitly. Heme validates a whole event before invoking its callback.

| Handler | Additional argument before `mut Client` | Behavior |
| --- | --- | --- |
| `did_change_configuration` | None | `workspace.settings.configuration<T>()` decodes the latest `settings` value. Null clears it. `settings.options<T>()` still returns initialization options. |
| `did_change_workspace_folders` | `WorkspaceFoldersChangeEvent` | With client support for `workspace.workspaceFolders`, Heme advertises `supported` and `changeNotifications` and updates the roots before the callback. |
| `did_change_watched_files` | `DidChangeWatchedFilesParams` | Iterate `changes` in order. Each `FileEvent` has a URI and a `.Created`, `.Changed` or `.Deleted` kind. |

Use `settings.workspace_folders()` to borrow the current folders. Removals match the exact URI. Additions follow in input order and update the name for a repeated URI. Folder removals and file events leave open documents alone.

### Find the current root URIs

Call `workspace.settings.root_uris(.Posix)?` or `root_uris(.Windows)?` for an owned list of URIs. Use the editor's path format, which can differ from the server's.

1. When the editor supplies workspace folders, Heme preserves their order and exact URIs, including virtual schemes. Removing the last folder leaves an empty list.
2. Otherwise Heme uses the original `root_uri` when present.
3. Older clients may send only `rootPath`. Heme keeps the path in `settings.root_path` and converts it with [`file_uri`](file-uris.md) on demand. A relative or invalid path returns `FileUriError` from `root_uris`.
4. With no folder, URI or path, the list is empty.

The original `root_uri` and `root_path` stay available after folder changes. Enable folder tracking below to keep the list current.

## Keep settings and folders current

If providers only need the latest values, opt in to tracking without adding event callbacks. Both switches default to `false`. Installing either callback already enables its corresponding update. Whichever path you choose, Heme applies only complete, valid events.

```blood
priv struct State { subscription: Option<i64> = .None }

priv fn ready(mut state: State, _workspace: heme.Workspace, mut client: heme.Client) {
    if (try client.register_configuration("format", ["example.format"])) is .Ok(id) {
        state.subscription = .Some(id)
    }
}

priv fn handlers() -> heme.Handlers<State> {
    heme.Handlers<State> {
        initialized: .Some(ready)
        project: heme.ProjectHandlers { track_configuration: true, track_workspace_folders: true }
    }
}
```

The two kinds of updates have different negotiation rules.

- **Folders.** With `workspace.workspaceFolders`, Heme requests change notifications during initialization. If you opt into [dynamic registration](dynamic-registration.md) for `.DidChangeWorkspaceFolders`, tracking starts when the editor accepts the registration. Otherwise the initial roots remain available even when the editor cannot send changes.
- **Settings.** Tracking records the [configuration notifications](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_didChangeConfiguration) the editor sends. The example also asks for notifications once the client is ready. This requires `workspace.didChangeConfiguration.dynamicRegistration`. An editor that sends changes on its own can still update the cache. To request values immediately, use [`client.configuration`](client.md). That operation requires the separate `workspace.configuration` flag.

The registration ID `"format"` names the subscription. The returned integer identifies the pending request. Check its reply in `Handlers.response` before treating the subscription as accepted. A successful registration returns JSON null. Call `client.unregister_configuration("format")` to stop it.

**To track values without a callback**, name the sections you need. A single name becomes `section: "example.format"` on the wire. Several names become an array. Names must be distinct, nonblank and free of control characters. Heme stores the complete settings value, so a push such as `{"example":{"format":{"width":96}}}` needs a matching nested type.

**To refresh on any change**, omit the sections argument. Some editors, including the [VS Code language client](https://github.com/microsoft/vscode-languageserver-node/blob/main/client/src/common/configuration.ts), can then send `settings: null`. Null clears the tracked value. Use `did_change_configuration` to request fresh values with `client.configuration_section` and make an initial request in `initialized`. The [client example](client.md#load-a-setting) shows how to keep the latest reply.

For a single subscription, `client.register_configuration(id, sections)`
borrows the names only for the call. You can reuse that list immediately.
If the queue is full, the call fails with `.QueueFull` and leaves the next
request ID available for a retry.

To combine requests, pass `Registration.configuration(id, sections)` and other registrations to `client.register_capability`. Keep `reg.unregistration()` or construct `Unregistration.configuration(id)` to remove it later. The typed options are `DidChangeConfigurationRegistrationOptions`.

See the [downstream example](../tests/consumer/client_tests.blood) for the request and the following changes. Use [watched files](watched-files.md) to subscribe to file events separately.

## Respond to file operations

Each [file operation](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_willCreateFiles) has its own registration. Supply a `FileRequest` for the before callback and a `FileNotification` for the after callback. Both contain a named function in `run` and a nonempty list of `filters`.

| Before | After | Parameters after `Workspace` |
| --- | --- | --- |
| `will_create_files` | `did_create_files` | `CreateFilesParams.files` contains `FileCreate { uri }` |
| `will_rename_files` | `did_rename_files` | `RenameFilesParams.files` contains `FileRename { old_uri, new_uri }` |
| `will_delete_files` | `did_delete_files` | `DeleteFilesParams.files` contains `FileDelete { uri }` |

Use `FileOperationFilter.files("**/*.txt")` for files under the `file` scheme. Construct `FileOperationFilter` directly for a different scheme, a folder pattern or an optional `ignore_case` setting. Heme advertises valid filters under the matching `workspace.fileOperations` field only when the editor supports that operation. The editor performs glob matching. Treat every received URI as untrusted input.

Before callbacks return `Answer<WorkspaceEdit>`. Build edits using `doc.edit`, `doc.edits` or `WorkspaceEdit.add`. Both kinds receive a final `mut Client`. No callback implicitly reads, writes, creates, renames or deletes a file.

The before callbacks require `workspace.workspaceEdit.documentChanges`. Heme checks each open snapshot and any [resource operations](resource-edits.md) in order. A callback cannot interfere with a pending file operation. An edit for a changed, closed or reopened snapshot fails with `-32801`. Unsupported file operations fail with `-32803`. Invalid provider edits fail with `-32603`. Return `.Empty` when no edit is needed.

## Dispatch a command

When the command needs an editor response before it can answer, register `commands` and [`execute_command_roundtrip`](roundtrips.md). This lets an edit arrive before the editor acknowledges the request that produced it.

By default, register both `commands` and `execute_command`. Heme advertises the deduplicated list of valid identifiers under [`executeCommandProvider.commands`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_executeCommand). It rejects unlisted names before calling the provider. It never invokes a shell or an operating-system command.

If commands depend on the workspace, select `dynamic_providers: [.ExecuteCommand]` and use [`client.register_commands`](dynamic-registration.md#choose-what-to-register). Editors without dynamic support receive the original list. Leave it empty if no commands are available at startup.

The provider receives `mut S`, `Workspace`, `ExecuteCommandParams` and `mut Client`. Inspect `params.command`, check `params.argument_count()` and decode individual arguments with `params.argument<T>(index)`. An absent index returns `.None`. A mismatched value fails decoding. Use `argument<Option<T>>` for an argument that may explicitly be null. Validate all arguments before changing state. Return `.Value(JsonValue.new(result))`, `.Empty` or `.Error { code: INVALID_PARAMS, message: "..." }` as appropriate.

## Test the integration

The [typed test client](../heme/session/project_client.blood) has a method for each handler. Its default capabilities enable the project features. Use `TestOptions.set_capabilities` for an older or more limited editor. A returned file-operation edit can be applied explicitly with `editor.apply(move edit)?`. The client checks the version and document lifetime first.

The [public API model](../verification/project_tests.blood) explores 12 combinations of configuration, workspace root and document version with 12 events each. It checks all 144 transitions and verifies that deliberately dropping a configuration reset produces a counterexample. The [sibling tests](../heme/session/project_client_tests.blood) also exercise edits, deferred symbols, commands and notification delivery.

# Dynamic watched-file registrations

LSP defines no static server capability for [`workspace/didChangeWatchedFiles`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_didChangeWatchedFiles). Servers receive events through `Handlers.project.did_change_watched_files` and ask the editor to watch patterns dynamically through [`Client`](../heme/session/client_watched_files.blood).

Heme does not run an operating-system filesystem watcher. The editor owns glob matching and filesystem watching and delivers `FileEvent` notifications back to the server.

## Register and unregister watchers

Wait for `Handlers.initialized`, check `client.watched_files_support()`, and register one or more `FileSystemWatcher` entries under a chosen registration ID.

```blood
namespace watched_demo

priv struct Index {
    watch_reg_id: Option<i64> = .None
    active: bool = false
}

priv fn on_ready(mut s: Index, workspace: heme.Workspace, mut client: heme.Client) {
    let support = client.watched_files_support()
    if !support.dynamic_registration { return }
    let watchers: Vec<heme.FileSystemWatcher> = []
    if support.relative_pattern && workspace.settings.workspace_folders() is .Some(folders) && !folders.is_empty() {
        watchers.push(
            heme.FileSystemWatcher.relative_folder(folders[0], "**/*.blood")
                .with_kind(heme.WatchKind.create().union(heme.WatchKind.change()))
        )
    } else {
        watchers.push(heme.FileSystemWatcher.glob("**/*.blood"))
    }
    if (try client.register_watched_files("watch-blood", move watchers)) is .Ok(id) {
        s.watch_reg_id = .Some(id)
    }
}

priv fn on_reply(mut s: Index, _workspace: heme.Workspace, reply: heme.ClientResponse, mut _client: heme.Client) {
    if s.watch_reg_id == .Some(reply.id) && reply.is_null() {
        s.active = true
    }
}

priv fn stop_watching(mut _s: Index, mut client: heme.Client) {
    let _ = try client.unregister_watched_files("watch-blood")
}
```

## Types and constructors

| Type | Purpose | Wire shape |
| --- | --- | --- |
| `WatchedFilesSupport` | Returned by `client.watched_files_support()` (`dynamic_registration`, `relative_pattern`) | Read from `capabilities.workspace.didChangeWatchedFiles` |
| `WatchKind` | Bitmask struct (`create`, `change`, `delete`), helpers `.create()`, `.change()`, `.delete()`, `.all()`, `.union()`, `.bits()`, `.from_bits(u32)` | Unsigned integer `1..=7` (`Create = 1`, `Change = 2`, `Delete = 4`) |
| `RelativePatternBase` | `.Uri(uri)` or `.Folder(WorkspaceFolder)` | JSON string `URI` or `WorkspaceFolder` object |
| `RelativePattern` | Anchored glob (`base_uri`, `pattern`), constructors `.from_uri`, `.from_folder` | `{"baseUri": ..., "pattern": "..."}` |
| `GlobPattern` | `.Pattern(pattern)` or `.Relative(RelativePattern)`, helpers `.pattern`, `.relative_uri`, `.relative_folder`, `.is_relative()` | JSON string or `RelativePattern` object |
| `FileSystemWatcher` | `{ glob_pattern, kind: Option<WatchKind> = .None }`, helpers `.glob`, `.relative_uri`, `.relative_folder`, `.with_kind` | `{"globPattern": ...}` (`kind` omitted when `.None`, defaulting to `7` per LSP) |
| `DidChangeWatchedFilesRegistrationOptions` | `{ watchers: Vec<FileSystemWatcher> }` | `{"watchers": [...]}` |
| `RegistrationParams` / `UnregistrationParams` | Typed request params for `client/registerCapability` and `client/unregisterCapability` | `{"registrations": [...]}` / `{"unregisterations": [...]}` |

## Batching and raw registrations

`Client.register_watched_files(id, move watchers)` and `Client.unregister_watched_files(id)` send single-item `client/registerCapability` and `client/unregisterCapability` requests. To combine watched-file registrations with other dynamic capabilities in one request, build typed items with `Registration.watched_files(id, move watchers)` and `Unregistration.watched_files(id)` (or `reg.unregistration()`) and pass them to `client.register_capability` / `client.unregister_capability`.

Custom raw registrations created with `Registration.new(id, "workspace/didChangeWatchedFiles")` and arbitrary custom options (without a `"watchers"` member) or omitted options continue to work unchanged through `Client.register_capability`. Any `"workspace/didChangeWatchedFiles"` registration whose `registerOptions` object contains `"watchers"` receives the full watched-files validation and capability checks.

## Capability checks and validation

- **Lifecycle:** Calls before `initialized` (including inside `Handlers.initialize`) or after `shutdown` fail with `ClientError.NotReady`. A refused `initialize` resets both watched-file flags.
- **Dynamic registration:** Missing, `false`, non-boolean, duplicate or malformed `capabilities.workspace.didChangeWatchedFiles.dynamicRegistration` (or a duplicate `didChangeWatchedFiles` / `workspace` object) fails with `ClientError.Unsupported`.
- **Relative patterns:** Any watcher using `GlobPattern.Relative` requires both `dynamicRegistration: true` and `relativePatternSupport: true` under `capabilities.workspace.didChangeWatchedFiles`. Misplaced flags such as `textDocument.filters.relativePatternSupport` are ignored; damaged `relativePatternSupport` disables only relative patterns while keeping string globs available. Unregistration requires only `dynamicRegistration`.
- **Validation:** Registration IDs and glob patterns must be non-empty, non-blank single-line strings without control characters. `watchers` must be non-empty. Every `RelativePattern` base URI (direct or inside `WorkspaceFolder`) must have a valid RFC 3986 scheme and no whitespace or control characters. When present, `WatchKind` must have at least one flag set (`1..=7`); `kind: null` and `0` are rejected on decode. Invalid inputs fail with `ClientError.InvalidParams`.
- **Atomicity:** Every rejected call leaves the outbound queue, pending map and next request ID untouched.

## Test with `TestClient`

Enable `relativePatternSupport` on `TestOptions` with `patch_capability_group(.Workspace, ...)`, inspect emitted messages with `editor.messages()[i].params<heme.RegistrationParams>()?` and `params<heme.UnregistrationParams>()?`, acknowledge with `editor.respond_null(id)?`, and deliver simulated events with `editor.did_change_watched_files(...)`.

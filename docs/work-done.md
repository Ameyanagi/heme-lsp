# Advertise Work-Done Progress

A provider can report progress whenever a request carries a `workDoneToken`. Some editors send that token only to a provider whose capability says `workDoneProgress: true`. List the providers that report.

```blood
let handlers = heme.Handlers<Index> {
    references: .Some(find_references)
    work_done_progress: [.References, .WorkspaceSymbols]
}
handlers.project.workspace_symbols = .Some(find_symbols)
```

The editor receives this.

```json
{
    "referencesProvider": { "workDoneProgress": true },
    "workspaceSymbolProvider": { "workDoneProgress": true }
}
```

List a provider only if it reports. An editor may open a progress display before it sends the request. In the callback, use `client.work_done_token()` as described in [client messages](client.md). A token still works for a provider that is not listed.

## Entries

| Handlers | `heme.WorkDoneProvider` |
| --- | --- |
| `Handlers` | `Hover`, `Definition`, `References`, `DocumentSymbols`, `CodeActions`, `Completion`, `InlineCompletion`, `Rename`, `Formatting`, `RangeFormatting` |
| `structure` | `Declaration`, `TypeDefinition`, `Implementation`, `DocumentHighlight`, `FoldingRange`, `SelectionRange`, `LinkedEditingRange`, `Moniker`, `CallHierarchy`, `TypeHierarchy` |
| `assists` | `DocumentLinks`, `CodeLenses`, `SignatureHelp`, `DocumentColors` |
| `semantic` | `SemanticTokens`, `InlineValue`, `InlayHint` |
| `pull` | `Diagnostics` |
| `project` | `WorkspaceSymbols`, `ExecuteCommand` |

These are the 30 LSP 3.18 capabilities with this option. One entry covers every request of its capability. `SemanticTokens` includes full, delta and range requests, and `CallHierarchy` includes incoming and outgoing calls. On-type formatting, the resolvers, file operations and virtual documents have no such option in LSP, so they have no entry.

## Rules

- An empty list, the default, leaves the initialize response unchanged.
- An entry only adds to a capability that Heme already advertises. It keeps the other options and never enables a provider that is unregistered or that the editor cannot use.
- `Rename` needs an editor with `rename.prepareSupport`, and `CodeActions` needs `codeActionLiteralSupport`. LSP allows only `true` for other editors, so Heme sends that.
- `Server.checked` rejects a repeated entry or one without its provider. `Server.new` ignores both.
- Heme does not look at `window.workDoneProgress`. LSP requires it for progress that the server starts with `create_work_done_progress`. The LSP comment on that flag also ties it to this option, but editors that only send request tokens may leave it out.

## Test it

`client.reports_work_done(.References)` on a `TestClient` returns whether the server marked that capability. The typed values from `client.capabilities()` stay the same with or without the option, so `capabilities().references == .Some(true)` holds in both cases.

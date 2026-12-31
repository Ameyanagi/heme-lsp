# Insert interactive snippets in workspace edits

An [LSP 3.18 snippet edit](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#snippetTextEdit) lets the user step through placeholders in the active editor. Heme sends it only when the editor advertises both `documentChanges` and `snippetEditSupport` under `workspace.workspaceEdit`.

Start with a `Snippet` when the action should also work in older editors. Its `edit(range)` method builds the snippet and plain text from the same parts. This action offers an editable name or inserts `fn name()` with no placeholders. It also offers a second action that requires interactive snippet support and confirmation.

```blood
priv fn stub_actions(mut _service: Mirror, ctx: heme.Context, selection: heme.Range, _req: heme.CodeActionContext,
    mut _client: heme.Client) -> heme.Answer<Vec<heme.CodeAction>> {
    let .Some(span) = ctx.document.range(0, 4) else { return .Value([]) }
    if !span.touches(selection.start) { return .Value([]) }
    let template = heme.Snippet.new()
    template.text("fn ")
    template.placeholder(1, "name")
    template.text("()")
    template.stop(0)
    let adaptive = ctx.document.snippet_edits(move [template.edit(span)])
    let actions: Vec<heme.CodeAction> = [heme.CodeAction.quick_fix("Generate stub", move adaptive)]
    if ctx.supports_snippet_edits() {
        let interactive = heme.WorkspaceEdit.new()
        let note = heme.ChangeAnnotation { label: "Insert interactive stub", needs_confirmation: true }
        interactive.add_snippets_annotated(ctx.document, move [
            heme.SnippetTextEdit.new(span, r#"pub fn ${1:name}(${2:arg}) -> ${3:()} { $0 }"#)
        ], note)
        actions.push(heme.CodeAction.edit_for("refactor", "Insert confirmed stub", move interactive))
    }
    .Value(move actions)
}
```

## Build snippet edits

| Constructor or method | Behavior when `snippetEditSupport` is absent |
| --- | --- |
| `template.edit(range)` | Uses `template.plain()` with placeholder defaults and [editor variable fallbacks](completion.md#snippets) |
| `SnippetTextEdit.new(range, snippet)` | Refuses the whole edit with `EditError.Unsupported` |
| `SnippetTextEdit.or_plain(range, snippet, plain)` | Downgrades cleanly to a plain `TextEdit` |
| `doc.snippet_edit(range, snippet)` | Single-edit `WorkspaceEdit` requiring `snippetEditSupport` |
| `doc.snippet_edit_or_plain(range, snippet, plain)` | Single-edit `WorkspaceEdit` with a plain-text fallback |
| `doc.snippet_edits(move edits)` | Multi-edit `WorkspaceEdit` on one open document |
| `edit.add_snippets(doc, move edits)` | Add snippet edits to an existing `WorkspaceEdit` |
| `edit.add_snippets_annotated(doc, move edits, note)` | Add snippet edits carrying a [change annotation](change-annotations.md) |
| `edit.add_closed_snippets(closed, move edits)` | Add snippet edits for a [closed file](closed-files.md) |
| `edit.add_closed_snippets_annotated(closed, move edits, note)` | Add annotated snippet edits for a closed file |

For hand-written snippets, use a raw string such as `r#"fn ${1:name}()"#` to keep the placeholder literal in Blood.

You can mix plain `add`, `add_annotated`, `add_snippets` and `add_snippets_annotated` on the same document in any order. Heme validates all ranges, encodings, size bounds and non-overlap rules together, and preserves input order for zero-width inserts at the same position. Both the active snippet and any plain `fallback` are checked against the 16 MiB message limit.

## Negotiated workspace edit capabilities

Inspect all LSP 3.18 [`WorkspaceEditClientCapabilities`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspaceEditClientCapabilities) fields together with `workspace.workspace_edit_support()`, `ctx.workspace_edit_support()` or `settings.workspace_edit_support()`.

Heme reads the editor's offer once during initialization. These accessors and the individual checks below read the same value without allocating. Application-specific fields remain available through `settings.capabilities<T>()`. File confirmation also depends on `settings.client_info`, so a Neovim session keeps its file-operation safeguards regardless of the order of the initialization fields.

| Field on `WorkspaceEditSupport` | Client capability | Notes |
| --- | --- | --- |
| `document_changes` | `workspace.workspaceEdit.documentChanges` | Required for versioned edits, files, annotations and snippets |
| `resources` | `workspace.workspaceEdit.resourceOperations` | Same `ResourceSupport` as `workspace.resource_support()` |
| `failure_handling` | `workspace.workspaceEdit.failureHandling` | `Option<FailureHandlingKind>`: `.Abort`, `.Transactional`, `.TextOnlyTransactional` or `.Undo` |
| `normalizes_line_endings` | `workspace.workspaceEdit.normalizesLineEndings` | Parsed independently of `documentChanges` |
| `annotations` | `workspace.workspaceEdit.changeAnnotationSupport` | Same `AnnotationSupport` as `workspace.annotation_support()` |
| `metadata_support` | `workspace.workspaceEdit.metadataSupport` | Matches `client.support().edit_metadata` |
| `snippet_edits` | `workspace.workspaceEdit.snippetEditSupport` | Requires both `documentChanges` and `snippetEditSupport` |

For a quick boolean check, call `ctx.supports_snippet_edits()`, `workspace.snippet_edit_support()` or `settings.snippet_edit_support()`. Each optional field is parsed independently, so a malformed, null or duplicate sibling never disables unrelated capabilities.

## What each editor receives

An editor that accepts snippet edits receives `{"range":…,"snippet":{"kind":"snippet","value":…}}`. An editor without support receives `newText` when the provider supplied a fallback. A plain, unannotated fallback can use the legacy single-document `changes` form of a rename.

A strict edit without a fallback fails with `EditError.Unsupported` on an older editor. Heme omits unavailable code actions and preserves the preferred status of their siblings. A rename, a selected action being resolved, or a file operation request fails with `-32803` (`REQUEST_FAILED`). The client API reports `ClientError.InvalidEdit(.Unsupported)` for an unsupported edit on a connection that otherwise accepts `workspace/applyEdit`.

Heme checks required [confirmations](change-annotations.md) before choosing a replacement. A fallback cannot bypass this check. A code action that needs confirmation loses `isPreferred`. On Neovim, Heme refuses a confirmed snippet edit combined with file operations.

## Read a prepared edit and test it

`TextDocumentEdit.snippets` and `ExternalTextEdit.snippets` hold `PreparedSnippetEdit` entries (`after`, `after_annotated`, `range`, `snippet`, `annotation`), kept apart from plain `edits` and `annotated`. `edit.has_snippets()` reports whether any snippet edit is present, `edit.is_text_only()` is `false` whenever snippets are present, and `edit.needs_confirmation()` includes confirmed snippet edits.

Each edit object must have either `"newText"` or `"snippet"` (never both, even with `null`), `"snippet"` must be `{"kind":"snippet","value":<string>}` without duplicate keys, and a null-version snippet edit is never folded into `CreateFile` initial contents.

The `Modern` [test profile](test-profiles.md) advertises `snippetEditSupport: true`, `normalizesLineEndings: true` and `failureHandling: "transactional"`. `Standard` and `Minimal` advertise none of them, so they test your fallback path. `TestClient.apply`, `apply_reviewed`, `apply_external`, `apply_external_reviewed` and `apply_action` refuse edits where `has_snippets()` is true without modifying any open document. Inspect `edit.changes[i].snippets` instead.

## Limits

- LSP specifies that interactive snippets apply only to the file open in the active editor. For other open or closed files, clients downgrade snippets to non-interactive edits without opening arbitrary files.
- Only one snippet edit in the active file should define a final cursor position (`$0`). If several do, the editor chooses the final cursor position.
- Heme validates UTF-8, ranges, overlap, size limits and annotations. The editor interprets snippet syntax.
- The 16 MiB limit applies to each replacement and the resulting document. If every snippet in a document has a fallback, Heme checks both complete versions. One strict snippet rules out the plain version, so unused fallbacks count only toward their individual limits.

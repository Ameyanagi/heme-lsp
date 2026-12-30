# Rename and formatting

Register these callbacks on `heme.Handlers<S>`. The framework passes your
state and a `heme.Context` first, and a `mut heme.Client` last. All positions use the open document's
negotiated encoding. Return `.Empty` for a successful null response or
`.Error { code: heme.REQUEST_FAILED, message: "Name already in use" }` to explain a refusal.

| Handler | Additional arguments | Value inside `heme.Answer` |
| --- | --- | --- |
| `prepare_rename` | `Position` | `PrepareRename` |
| `rename` | `Position`, new name as `str` | `WorkspaceEdit` |
| `formatting` | `FormattingOptions` | `Vec<TextEdit>` |
| `range_formatting` | `Range`, `FormattingOptions` | `Vec<TextEdit>` |
| `on_type_formatting` | `Position`, character as `str`, `FormattingOptions` | `Vec<TextEdit>` |

## Renaming a symbol

The editor can ask which token to select before prompting for a new name.
[Prepare rename](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_prepareRename)
requires a registered rename provider and a client that offers
`textDocument.rename.prepareSupport`.

Return `.Value(heme.PrepareRename { range })` for an exact nonempty selection
on one line. The caret can sit at either edge. To show a different name in
the input box, add `placeholder: .Some(name)`. Use a visible, single-line
label without control characters. A quoted source token might display its
unquoted name.

An editor can send [rename](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_rename)
directly. Resolve the symbol again on the current snapshot. Heme passes the
new name unchanged. Check your language's naming and collision rules and
reject an unsafe rename. Return `.Empty` if no changes are needed.

For one replacement, use `ctx.document.edit(range, move text)`. For multiple
occurrences, build one list of simultaneous edits per open document. Start
with `let patch = heme.WorkspaceEdit.new()`, call
`patch.add(doc, move edits)` once for each affected document, then return
`.Value(move patch)`.

Heme checks all targets before sending any edits. Closing, replacing or
reopening a target can invalidate a proposal even if its editor version
matches again. A stale target yields `CONTENT_MODIFIED`. With
`workspace.workspaceEdit.documentChanges` the response includes the version
of each target. Without that capability, Heme uses the unversioned
`changes` map only for a single edit group on the request document.
Any other target requires versioned edits and yields `REQUEST_FAILED`.

## Formatting the whole document or a selection

Both [document formatting](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_formatting)
and [range formatting](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_rangeFormatting)
supply a positive `tab_size` up to 2,147,483,647 and a required
`insert_spaces` flag. The three optional flags are
`trim_trailing_whitespace`, `insert_final_newline` and
`trim_final_newlines`. Each distinguishes `.Some(false)` from `.None`.
Additional editor-specific settings are ignored.

For a selection, Heme clamps excessive columns to the line end and maps
a linewise end just past the last line to the actual file end. Return the
smallest edits your formatter needs. It may expand the selection to cover
a syntactic unit. An already formatted document can return `.Value([])`.

## Format as the user types

Set `formatting_triggers` on `Handlers` and register `on_type_formatting`.
Heme keeps one copy of each single-character trigger, in order. A newline
is a valid trigger. An empty list disables the feature. The callback gets
the position **after** the typed character and the document containing it.
An unadvertised trigger is rejected before the callback runs.

## Rejecting stale work

Use `doc.snapshot_id()` for an analysis that may outlive a callback. This
retains the URI and a connection-local revision without copying the buffer.
At delivery, `workspace.documents.lookup(key)` returns the original document
only if it is still current. For an analysis with more than one input, pass
the array of keys to `workspace.documents.current(inputs)`. Editing a file
outside that array leaves the result usable. Changes to external configuration
and files outside the open overlay need a separate invalidation policy.

Keep keys inside one connection. A manually constructed `Document` has no
live identity. Closing a document and reopening the same URI at the same
version creates a new identity, even when the text is identical.

## Test the interaction

`TestClient` exposes the same five method names. The default test editor
supports prepare-rename and versioned edits. For an older client, pass
`TestOptions` with `capabilities_json: .Some("{}")`. Both variants return
an optional `PreparedEdit` from `rename`. Inspect the proposed changes and
call `apply` explicitly. For formatting, use `apply_edits` on the returned
list. A stale rename is rejected even if a document closes and reopens at
the same URI and version.

## Edit coordinates

Use `doc.range(start_byte, end_byte)` to convert byte boundaries. All edit
ranges refer to the same original snapshot. They must stay within the
document, use exact scalar boundaries and avoid overlaps. At a shared
start position, list insertions in the desired order before a replacement.
Heme rejects the entire result for an invalid edit. It never writes a
file or mutates a document while responding. The editor applies accepted
edits and sends subsequent changes.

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
| `ranges_formatting` | `RangesFormattingParams` | `Vec<TextEdit>` |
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

To let editors that advertise `textDocument.rename.prepareSupportDefaultBehavior`
(`1`, `PrepareSupportDefaultBehavior.Identifier`) select the identifier using
their own syntax rule, return `heme.PrepareRename.default_or(range)` or
`heme.PrepareRename.default_or_placeholder(range, name)` (or set
`behavior: .DefaultOrFallback` on `PrepareRename`). Supporting editors receive
`{"defaultBehavior":true}`; editors that only offer `prepareSupport` receive
the fallback range (and placeholder if set). If no fallback range is available,
check `ctx.prepare_rename_default_behavior()` (or
`workspace.settings.prepare_rename_default_behavior()`) and return
`heme.PrepareRename.default_behavior()` only when it is `.Some(.Identifier)`.
Returning `PrepareRename.default_behavior()` to an editor without
`prepareSupportDefaultBehavior` yields `-32603` instead of an unsupported wire
payload. Fallback ranges and placeholders are always validated even when
`{"defaultBehavior":true}` is sent.

```blood
priv fn prepare(mut _state: Service, ctx: heme.Context, at: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.PrepareRename> {
    let .Some(range) = identifier_at(ctx.document, at) else { return .Empty }
    .Value(heme.PrepareRename.default_or(range))
}
```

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

To rename in files that are not open, [supply their contents](closed-files.md).
The editor cannot check those edits, so they need a separate call.

## Formatting the whole document or a selection

[Document formatting](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_formatting),
[range formatting](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_rangeFormatting),
[multi-range formatting](inline-and-ranges.md#multi-range-formatting) and
on-type formatting supply a positive `tab_size` up to 2,147,483,647 and a
required `insert_spaces` flag. The three optional flags are
`trim_trailing_whitespace`, `insert_final_newline` and
`trim_final_newlines`. Each distinguishes `.Some(false)` from `.None`.

Additional editor-specific `boolean`, signed 32-bit `integer` and `string`
options permitted by LSP 3.18 are preserved losslessly on every formatting
path without raw JSON. Read them in a formatter with `bool_option`,
`integer_option`, `string_option`, `option` (returning
`FormattingOptionValue`), `option_view`, `custom_options`, `has_custom_options`
and `custom_len`. Standard construction (`FormattingOptions { tab_size: 4,
insert_spaces: true }`) stays unchanged and allocates nothing for custom
options when none are present.

Attach or update custom options in tests and `TestClient` calls with
`set_bool`, `set_integer`, `set_string`, `set_option` (or the chaining
`with_bool`, `with_integer`, `with_string`, `with_option`), and clear them
with `remove_option` or `clear_custom_options`. Keys colliding with the five
standard fields return `FormattingOptionError.ReservedKey`; empty,
whitespace-only, control-character or overlong keys (> 4096 bytes) return
`FormattingOptionError.InvalidKey`. On the wire, Heme rejects malformed custom
values (`null`, floats, out-of-range integers, arrays or objects), invalid
keys and duplicate standard or custom keys (including escaped duplicates) with
`INVALID_PARAMS` (`-32602`) before invoking the handler.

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

`TestClient` exposes `prepare_rename`, `rename`, `formatting`,
`range_formatting`, `ranges_formatting` and `on_type_formatting`. The default
test editor supports prepare-rename, versioned edits and multi-range
formatting. It advertises `prepareSupportDefaultBehavior: 1`. Inspect
`is_default_behavior()` and `selection_range()` on a `PrepareRename` answer
to tell whether the editor should choose the range. For an older client, pass `TestOptions` with `profile: .Minimal`
or `capabilities_json: .Some("{}")`. Pass standard or customized
`FormattingOptions` directly to emit editor-specific options cleanly on the
wire. Both variants return an optional `PreparedEdit` from `rename`. Inspect
the proposed changes and call `apply` explicitly. For formatting, use
`apply_edits` on the returned list. A stale rename is rejected even if a
document closes and reopens at the same URI and version.

## Edit coordinates

Use `doc.range(start_byte, end_byte)` to convert byte boundaries. All edit
ranges refer to the same original snapshot. They must stay within the
document, use exact scalar boundaries and avoid overlaps. At a shared
start position, list insertions in the desired order before a replacement.
Heme rejects the entire result for an invalid edit. It never writes a
file or mutates a document while responding. The editor applies accepted
edits and sends subsequent changes.

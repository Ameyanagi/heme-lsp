# Describe and confirm changes

An annotation tells the user why part of an edit exists. It can also ask the editor to get the user's approval first. Pass a `ChangeAnnotation` next to each group of related edits.

```blood
// Rename the title. Ask before changing possible mentions in the body.
priv fn careful(mut _service: Mirror, ctx: heme.Context, _at: heme.Position, name: str, mut _client: heme.Client)
    -> heme.Answer<heme.WorkspaceEdit> {
    let .Some(title) = ctx.document.range(0, 5) else { return .Empty }
    let .Some(mention) = ctx.document.range(6, 11) else { return .Empty }
    let edit = ctx.document.edit(title, name.clone())
    let review = heme.ChangeAnnotation {
        label: "Also change mentions"
        description: .Some("These may refer to something else")
        needs_confirmation: true
    }
    if ctx.workspace.annotation_support().can_confirm(.Rename) {
        edit.add_annotated(ctx.document, move [heme.TextEdit { range: mention, new_text: name.clone() }], review)
    }
    .Value(edit)
}
```

`label` and `description` must each be one visible line. Give several edits an equal annotation to group them. Heme writes the protocol identifiers, so there is none to choose, misspell or reuse.

| Plain | Annotated |
| --- | --- |
| `edit.add(doc, edits)` | `edit.add_annotated(doc, edits, note)` |
| `edit.add_snippets(doc, edits)` | `edit.add_snippets_annotated(doc, edits, note)` |
| `edit.add_closed(closed, edits)` | `edit.add_closed_annotated(closed, edits, note)` |
| `edit.add_closed_snippets(closed, edits)` | `edit.add_closed_snippets_annotated(closed, edits, note)` |
| `edit.create_file(uri, ...)` | `edit.create_file_annotated(uri, note, ...)` |
| `edit.rename_file(old, new, ...)` | `edit.rename_file_annotated(old, new, note, ...)` |
| `edit.delete_file(uri, ...)` | `edit.delete_file_annotated(uri, note, ...)` |

The plain methods write the same messages as before. A document still takes one plain `add`, plus any number of annotated groups in any order. Heme combines them into one change for the document, at the place of its first group. Ranges cannot overlap between groups. The other [rules for edits](resource-edits.md#rules) also apply.

## What each editor receives

| Annotation | Editor can honor it | Editor cannot |
| --- | --- | --- |
| Needs confirmation | Sent | **The whole edit is refused** |
| Description only | Sent | The edit is sent without the description |

When the editor cannot ask, Heme refuses the whole proposed edit. For a rename, file request or action resolution this produces `-32803` (`REQUEST_FAILED`). For `client.apply_edit` it produces `ClientError.InvalidEdit(.ConfirmationUnsupported)`. When building the initial action list, Heme quietly omits unavailable choices and leaves unrelated actions unchanged. Check `can_confirm` first to offer a smaller edit, as in the example.

An editor needs `workspace.workspaceEdit.documentChanges` and a [`changeAnnotationSupport`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspaceEditClientCapabilities) object. Each route has its own additional requirements.

| Route | Used for | Additional capability for a confirmation |
| --- | --- | --- |
| `.Rename` | `rename` | `textDocument.rename.honorsChangeAnnotations` |
| `.CodeAction` | `code_actions`, `resolve_code_action` | `textDocument.codeAction.honorsChangeAnnotations` |
| `.FileOperation` | `will_create_files`, `will_rename_files`, `will_delete_files` | None in LSP 3.18 |
| `.ApplyEdit` | `client.apply_edit` | None in LSP 3.18 |

Heme picks the route for each reply. `workspace.prepare_edit(move edit, .Rename)` runs the same check yourself. Without a route it uses `.ApplyEdit`. `annotation_support().groups_on_label` tells you whether the editor groups edits by label.

Use `can_confirm_files(route)` when the same workspace edit includes a file operation. Check [file-operation support](resource-edits.md) separately. Heme blocks the whole proposal if an editor identifying itself as Neovim or nvim would receive both a required confirmation and a file operation, even when only the text is annotated. In a test with Neovim 0.13.0, declining the text changes still deleted a directory in the same group. Its [workspace edit implementation](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/util.lua) handles confirmations for text and dispatches file operations separately.

A code action that needs confirmation is never marked preferred. If only the resolved edit shows this, Heme removes the mark from the resolved action.

## Read a prepared edit

`change.edits` holds only the plain edits. `change.annotated` holds the others, each with its `annotation`, the `edit`, and `after`, the number of plain edits before it. [Closed files](closed-files.md) in `edit.external` have the same two lists. A file operation has an `annotation` field. `edit.is_text_only()` is false if any text edit is annotated, so existing code that checks it does not apply half of an edit. Use `edit.needs_confirmation()` before you carry out anything.

Decoding is strict. It fails for an unknown, null or repeated identifier, a repeated or damaged definition, and a confirmation that no edit refers to.

## Test it

The `Modern` [test profile](test-profiles.md) promises to honor annotations. `Standard` and `Minimal` do not, so they test your fallback. `TestClient.apply` and `apply_action` refuse an edit that needs confirmation. Answer it with `apply_reviewed`:

```blood
test "the user decides about the mentions" {
    let client = heme.TestClient.with_options(careful_server(), move heme.TestOptions { profile: .Modern })?
    client.open("file:///a", "example", "draft draft")?
    let edit = client.rename("file:///a", heme.Position { line: 0, character: 0 }, "final")?.get()?
    assert edit.needs_confirmation() && edit.changes[0].annotated[0].annotation.label == "Also change mentions"
    assert edit.resources.is_empty()
    assert (try client.apply(move edit.clone())).is_err()
    client.apply_reviewed(move edit, |note: heme.ChangeAnnotation| -> bool { note.label != "Also change mentions" })?
    assert client.workspace().documents.get("file:///a").get()?.text() == "final draft"
    client.shutdown()?
}
```

The function runs once per distinct annotation that needs confirmation. `false` leaves out its edits. If nothing remains, no message is sent.

For an edit that includes [closed files](closed-files.md), pass their contents and the same callback to `client.apply_external_reviewed(move edit, files, approve)`. A single decision covers the entire group, including any open buffers. The result maps each changed closed file URI to its new text.

## Limits

- The editor controls the prompt. Treat its reply as a client report. For instance, [Neovim 0.13.0](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/handlers.lua) can report `applied: true` when execution finishes without an error, even if the user declined. Never use the reply as proof of consent.
- An action's [command](command-actions.md) follows its edit. LSP does not say whether it still runs after the user declines. Do not attach a command that depends on a confirmed change.
- LSP has no promise to honor confirmations for file operations and `workspace/applyEdit`. Heme checks `changeAnnotationSupport` and the known client exception above. A missing or misleading client identity can prevent recognition.
- An editor may let the user decline some edits and apply the rest. Make each group useful on its own. A later operation cannot assume that a [move or deletion requiring confirmation](resource-edits.md#which-files-are-protected) freed its original path.
- Completion edits and formatting edits have no annotations. For annotated [snippet text edits](snippet-edits.md), use `add_snippets_annotated` or `add_closed_snippets_annotated`.

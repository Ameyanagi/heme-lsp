# Describe and confirm changes

An annotation tells the user why part of an edit exists. It can also ask the editor to get the user's approval first. Pass a `ChangeAnnotation` next to the edits it describes:

```blood
// Rename the title. Ask before touching the body or deleting the old cache.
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
        edit.delete_file_annotated("file:///notes/cache", review, recursive: true)
    }
    .Value(edit)
}
```

`label` and `description` must each be one visible line. Give several edits an equal annotation to group them. Heme writes the protocol identifiers, so there is none to choose, misspell or reuse.

| Plain | Annotated |
| --- | --- |
| `edit.add(doc, edits)` | `edit.add_annotated(doc, edits, note)` |
| `edit.create_file(uri, ...)` | `edit.create_file_annotated(uri, note, ...)` |
| `edit.rename_file(old, new, ...)` | `edit.rename_file_annotated(old, new, note, ...)` |
| `edit.delete_file(uri, ...)` | `edit.delete_file_annotated(uri, note, ...)` |

The plain methods write the same messages as before. A document still takes one plain `add`, plus any number of annotated groups in any order. Heme combines them into one change for the document, at the place of its first group. Ranges cannot overlap between groups. The other [rules for edits](resource-edits.md#rules) also apply.

## What each editor receives

| Annotation | Editor can honor it | Editor cannot |
| --- | --- | --- |
| Needs confirmation | Sent | **The whole edit is refused** |
| Description only | Sent | The edit is sent without the description |

A required confirmation is never dropped. The refusal is `-32803` (`REQUEST_FAILED`), or `ClientError.InvalidEdit(.ConfirmationUnsupported)` from `client.apply_edit`. In a list of code actions only the affected action is skipped, with a warning in the log. Check `can_confirm` first to offer a smaller edit, as the example does.

An editor needs `workspace.workspaceEdit.documentChanges` and a [`changeAnnotationSupport`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspaceEditClientCapabilities) object. A confirmation also needs the promise for its route:

| Route | Used for | Additional capability for a confirmation |
| --- | --- | --- |
| `.Rename` | `rename` | `textDocument.rename.honorsChangeAnnotations` |
| `.CodeAction` | `code_actions`, `resolve_code_action` | `textDocument.codeAction.honorsChangeAnnotations` |
| `.FileOperation` | `will_create_files`, `will_rename_files`, `will_delete_files` | None in LSP 3.18 |
| `.ApplyEdit` | `client.apply_edit` | None in LSP 3.18 |

Heme picks the route for each reply. `workspace.prepare_edit(move edit, .Rename)` runs the same check yourself. Without a route it uses `.ApplyEdit`. `annotation_support().groups_on_label` tells you whether the editor groups edits by label.

A code action that needs confirmation is never marked preferred. If only the resolved edit shows this, Heme removes the mark from the resolved action.

## Read a prepared edit

`change.edits` holds only the plain edits. `change.annotated` holds the others, each with its `annotation`, the `edit`, and `after`, the number of plain edits before it. A file operation has an `annotation` field. `edit.is_text_only()` is false if any text edit is annotated, so existing code that checks it does not apply half of an edit. Use `edit.needs_confirmation()` before you carry out anything.

Decoding is strict. It fails for an unknown, null or repeated identifier, a repeated or damaged definition, and a confirmation that no edit refers to.

## Test it

The `Modern` [test profile](test-profiles.md) promises to honor annotations. `Standard` and `Minimal` do not, so they test your fallback. `TestClient.apply` and `apply_action` refuse an edit that needs confirmation. Answer it with `apply_reviewed`:

```blood
test "the user decides about the mentions" {
    let client = heme.TestClient.with_options(careful_server(), move heme.TestOptions { profile: .Modern })?
    client.open("file:///a", "example", "draft draft")?
    let edit = client.rename("file:///a", heme.Position { line: 0, character: 0 }, "final")?.get()?
    assert edit.needs_confirmation() && edit.changes[0].annotated[0].annotation.label == "Also change mentions"
    assert edit.resources[0].annotation.is_some()
    // TestClient has no file tree. Review the text changes alone.
    edit.resources.clear()
    assert (try client.apply(move edit.clone())).is_err()
    client.apply_reviewed(move edit, |note: heme.ChangeAnnotation| -> bool { note.label != "Also change mentions" })?
    assert client.workspace().documents.get("file:///a").get()?.text() == "final draft"
    client.shutdown()?
}
```

The function runs once per distinct annotation that needs confirmation. `false` leaves out its edits. If nothing remains, no message is sent.

## Limits

- The editor asks the user, not Heme. `client.apply_edit` reports `applied: false` if the editor says the edit was not applied. No other route reports the user's answer.
- An action's [command](command-actions.md) follows its edit. LSP does not say whether it still runs after the user declines. Do not attach a command that depends on a confirmed change.
- LSP has no promise to honor confirmations for file operations and `workspace/applyEdit`. Heme relies on `changeAnnotationSupport` there.
- An editor may let the user decline some edits and apply the rest. Make each group useful on its own.
- Snippet text edits, completion edits and formatting edits have no annotations.

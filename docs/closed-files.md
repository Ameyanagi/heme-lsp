# Edit files that are not open

A project-wide rename often reaches files the editor has not opened. Heme has no snapshot or version of them, so it cannot check such an edit against the file. You can still send one by supplying the current contents yourself. Heme never reads or writes the file.

Use [`heme.file_uri(path, flavor)`](file-uris.md) to encode absolute paths from a project scan. For open documents keep the URI spelling the editor sent.

```blood
priv fn rename_everywhere(mut _service: Mirror, ctx: heme.Context, _at: heme.Position, name: str, mut _client: heme.Client)
    -> heme.Answer<heme.WorkspaceEdit> {
    if !ctx.workspace.can_edit_closed() {
        return .Error { code: heme.REQUEST_FAILED, message: "This editor cannot rename across files" }
    }
    let .Some(title) = ctx.document.range(0, 5) else { return .Empty }
    let edit = ctx.document.edit(title, name.clone())
    // The path and contents come from the server's own project reader.
    let closed = ctx.workspace.closed_document("file:///notes/index", "See draft") catch {
        heme.EditError.DocumentOpen => {
            return .Error { code: heme.REQUEST_FAILED, message: "Save and close notes/index, then rename again" }
        },
        error => return .Error { code: heme.REQUEST_FAILED, message: "Cannot edit notes/index ($error)" },
    }
    let .Some(mention) = closed.document().range(4, 9) else { return .Empty }
    edit.add_closed(closed, move [heme.TextEdit { range: mention, new_text: name.clone() }])
    .Value(edit)
}
```

If `workspace.documents.get(uri)` returns a document, use that snapshot with `edit.add`. Call `closed_document` only for the other files. Read the file again in the same callback instead of keeping its text from an earlier analysis.

| You have | Use | What protects it |
| --- | --- | --- |
| An open document | `edit.add(doc, edits)` | Its version and revision. A later change makes the edit stale |
| A new file | `edit.create_file(uri, contents: text)` | The create fails if the file exists |
| A closed file | `edit.add_closed(closed, edits)` | Only the contents you supplied |

`add_closed_annotated(closed, edits, note)` adds a [change annotation](change-annotations.md). A required confirmation works as it does for an open document, with the same capability for each route.

## Change several closed files

For a project-wide operation, index the open buffer names once at the
start of the callback. The batch stores aliases and the revision the
editor was at. It contains no file contents.

```blood
let files = ctx.workspace.closed_files()
let index = files.document("file:///notes/index", "See draft")?
let summary = files.document("file:///notes/summary", "draft")?
```

The two results are ordinary `ClosedDocument` values. Pass each one to
`edit.add_closed` or `edit.add_closed_annotated`. Rebuild the batch for a
new request. Heme checks the current workspace again before returning
any edit to the editor. For one file, keep using `workspace.closed_document`.

## What Heme checks

`workspace.closed_document(uri, text)` and `files.document(uri, text)` use the same errors.

| Error | Reason |
| --- | --- |
| `DocumentOpen` | The file is open, or Heme cannot rule it out |
| `InvalidUri` | The URI must be an absolute `file:` path with a filename. Roots, bare UNC shares, folders, queries, fragments, dot segments and damaged escapes are rejected |
| `InvalidText` | The text starts with a byte order mark. Editors hide it, which would shift the first line |
| `TooLarge` | The text exceeds the message limit |

These files count as open.

- The editor opened it under another spelling. Heme ignores letter case, percent encoding, a `localhost` authority, backslashes and repeated slashes.
- `language_ids` excludes it, or its text was too large or damaged.
- It lost synchronization and needs a full update.
- The file is an open notebook or one of its cells. When a cell also has its own open text document, closing either one leaves the other open. Heme tracks these files even when notebook sync is off.
- An earlier message may have opened an unidentified file or cell. This can happen when an oversized notebook exceeds the space for tracking cell names. Heme refuses closed-file edits until the editor reconnects.

Heme refuses the whole edit for any of the following reasons.

- The editor lacks `workspace.workspaceEdit.documentChanges` (`Unsupported`, sent as `-32803`). Heme never falls back to the `changes` map.
- The receiving workspace has the target open or uses a different position encoding. Revision counters are local to one connection, so Heme checks the target again even when the counter matches (`Stale`).
- Any document was opened, changed or closed after `closed_document`, including a change to notebook metadata (`Stale`, sent as `-32801`). Closed contents are meant for one callback.
- A range is outside the contents, splits a character or overlaps another (`InvalidRange`, `Overlap`).
- A file occurs twice, under any spelling (`DuplicateDocument`), or annotated groups were computed from different contents (`Stale`).
- An earlier step created, renamed or deleted the file or its folder (`LateTextEdit`). A later step may move or delete the file, but cannot put another one in its place (`TargetExists`). This [protection](resource-edits.md#which-files-are-protected) follows the file when it moves, and a change of letter case does not free its old name.
- A before callback edits a file at the pending target (`-32603`).

## Read a prepared edit

The decoder preserves step order. An insertion at the start of a new file
can supply its initial contents only when it immediately follows the create.
An intervening edit makes that sequence invalid. A single file cannot be
both a versioned and an external target, including through an alias. Each
external target must have at least one text edit.

`PreparedEdit.external` holds these edits. They never appear in `changes`, so code that applies `changes` with a version check cannot mistake one for a checked edit. `is_text_only()` is false. `after_changes` and `after_resources` give the position between the other entries. On the wire each is a text document edit with `"version": null`.

`TestClient.apply` and `apply_reviewed` refuse such an edit. Supply the files to `apply_external`, which returns their new contents by URI:

```blood
let index = client.workspace().closed_document("file:///notes/index", "See draft")?
let files = client.apply_external(move edit, [index])?
assert files.lookup("file:///notes/index") == .Some("See final")
```

For an edit that needs confirmation, use `apply_external_reviewed`. The callback sees each distinct required annotation once. Its answer applies across all open and closed files in the group.

```blood
let wanted = "Names"
let changed = client.apply_external_reviewed(move prepared, [b], |note: heme.ChangeAnnotation| -> bool { note.label == wanted })?
assert changed.lookup("file:///b") == .Some("aBc")
```

Both helpers return only the closed files with accepted edits. They refuse file operations. Plain `apply_external` also refuses required confirmations. Supply one reading per file, using exactly the URI from the edit and the test client’s current encoding. The test client checks the accepted edits for open buffers, duplicate aliases and stale versions before changing any text.

## Limits

- **The editor does not check the contents.** If the file changes on disk after you read it, the edit lands in the wrong place. LSP has no precondition for a closed file.
- **An editor can hold a buffer it never reported**, for instance for a language your client extension does not select. A null version applies to that buffer, including its unsaved text. Edit only files whose language the extension synchronizes.
- An open path containing `..` can reach a different directory through a
  symbolic link. Heme checks the lexical path and also blocks files on
  that host whose path ends with the segments after the last `..`. This
  can refuse more than one file. A final `..` blocks the entire host until
  that buffer is closed. Closed targets themselves cannot contain `..`.
- Links, short file names and different Unicode normalization can give a
  file a second name. Heme cannot discover these without filesystem access.
- On a case-sensitive disk, `Notes` and `notes` are separate files. Heme still refuses to edit one while the other is open, and to edit both at once.
- The editor may leave edited files open and unsaved. Its `failureHandling` strategy decides what happens if one of several files fails.

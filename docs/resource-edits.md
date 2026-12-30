# Create, rename and delete files

A `WorkspaceEdit` can mix text edits with file operations. The editor applies the steps in the order you add them. Heme checks the proposal and encodes it. It never reads, writes, moves or deletes a file.

```blood
namespace greeting

priv struct NoteFiles {}

priv fn rename(mut _service: NoteFiles, ctx: heme.Context, _at: heme.Position, name: str, mut _client: heme.Client)
    -> heme.Answer<heme.WorkspaceEdit> {
    if name.contains("/") || name.contains("\\") { return .Empty }
    let .Ok(target) = try heme.file_uri("/notes/$name", .Posix) else { return .Empty }
    let .Some(title) = ctx.document.range(0, 5) else { return .Empty }
    let edit = heme.WorkspaceEdit.new()
    edit.add(ctx.document, move [heme.TextEdit { range: title, new_text: name.clone() }])
    edit.rename_file(ctx.document.uri(), target)
    edit.create_file("file:///notes/index", contents: "See $name")
    edit.delete_file("file:///notes/cache", recursive: true, ignore_missing: true)
    .Value(edit)
}
```

The example accepts a single file name and uses [`file_uri`](file-uris.md) to encode spaces, `%` and `#`. The same value works for renames, code actions, resolved code actions and the `will_create_files`, `will_rename_files` and `will_delete_files` callbacks.

| Method | Options | Default |
| --- | --- | --- |
| `create_file(uri)` | `if_exists`, `contents` | Fail if the file exists, create it empty |
| `rename_file(old_uri, new_uri)` | `if_exists` | Fail if the target exists |
| `delete_file(uri)` | `recursive`, `ignore_missing` | Fail if the file is missing or the folder has children |

`if_exists` is `.Fail`, `.Ignore` or `.Overwrite`.

## Editor support

The editor must advertise `workspace.workspaceEdit.documentChanges` and list each operation used in [`workspaceEdit.resourceOperations`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspaceEditClientCapabilities). Otherwise Heme refuses the whole proposal with `-32803` (`REQUEST_FAILED`). It does not send the text edits alone. In a list of code actions only the affected action is skipped, with a warning in the log.

Check `ctx.workspace.resource_support()` to offer an alternative. It returns a `ResourceSupport` with `create`, `rename` and `delete` flags.

## Rules

One invalid step rejects the entire edit. `workspace.prepare_edit(move edit)` runs the same checks and fails with an `EditError`.

- Text edits need a current snapshot of an open document or the [contents of a closed file](closed-files.md), and each document appears once, apart from [annotated groups](change-annotations.md). Add them **before** any file operation that affects the document. A later one fails with `LateTextEdit`.
- A file operation needs an absolute URI that names something below the root. Heme checks file paths after decoding percent escapes once. A root such as `file:///%2f` or a dot segment such as `file:///a%2f..%2fb` fails with `InvalidUri`.
- A rename cannot target itself, its parent or its own child (`InvalidRename`).
- A step cannot use a file that an earlier step deleted or renamed (`TargetMissing`). It cannot create a file twice (`TargetExists`).
- A create or rename cannot replace an open buffer, a closed file edited by an earlier step, or a folder containing one, because the editor could not check its version (`TargetExists`). Edit the text, use `.Ignore`, or delete the file in an earlier step to state the intent.
- `contents` needs the default `.Fail` policy (`InvalidOptions`) and a place where no such file is or was, even if an earlier step deleted or moved it (`TargetExists`).

### Which files are protected

Every buffer the editor reported counts as open, with the same rules as for [closed files](closed-files.md#what-heme-checks). This includes files excluded by `language_ids`, files that lost synchronization, notebooks and their cells, and any other spelling of the path. After an open that Heme could not identify, only `.Ignore` and targets deleted or moved away by an earlier step are accepted.

The protection moves with the file. After `rename_file("file:///a", "file:///b")` a later step cannot replace `b`, while `a` is free again. A change of letter case is allowed, but it does not free the old spelling, because both name one file on many disks:

```blood
edit.rename_file("file:///notes", "file:///Notes")
// TargetExists if notes is open or was edited above.
edit.create_file("file:///notes", if_exists: .Overwrite)
```

A rename with `.Ignore` or a required confirmation can leave the file in either place. Both stay protected. If a user can decline a deletion, later steps cannot assume the path is free. For example, Heme refuses an edit that asks to move an open file and then overwrites its original path. Send a separate edit after the editor confirms what moved.

Heme keeps facts that hold for either answer. For example, if an earlier step created a file, declining a second create with `.Ignore` still leaves that file present. A third create with `.Fail` therefore fails with `TargetExists`.

A before callback has one more rule. Its edit runs before the operation the user asked for, so it cannot create, rename or delete the affected files or a parent folder. It also cannot put anything at or below a pending target. Such a proposal fails with `-32603`.

## Initial contents

`contents` is sent as a create operation followed by an insertion at the start of the file, with a `null` document version. The create fails if the file exists, and the editor then stops before the insertion. To change an existing file that is not open, [supply its contents](closed-files.md).

## Read a prepared edit

`PreparedEdit.changes` still holds the text edits. `PreparedEdit.resources` holds the file operations. Each has an `after` field, the number of text changes that come before it. Edits of [closed files](closed-files.md) are in `PreparedEdit.external`. Code that only handles plain text edits must check `edit.is_text_only()` first. Encoding always writes both in order.

`TestClient` advertises all three operations by default. Inspect `resources` in a test. `TestClient.apply` has no file tree, so it refuses an edit with file operations before it sends any change.

```blood
test "a note name stays one file name in the rename target" {
    let server = heme.Server.new(move NoteFiles {}, rename: .Some(rename))
    let client = heme.TestClient.new(move server)?
    let point = heme.Position { line: 0, character: 0 }
    client.open("file:///a", "notes", "Title")?
    for item in [("100%", "100%25"), ("50% done", "50%25%20done"), ("C#", "C%23")] {
        let edit = client.rename("file:///a", point, item.0)?.get()?
        let escaped = item.1
        assert edit.resources[0].operation is .Rename { new_uri, .. } && new_uri == "file:///notes/$escaped"
    }
    assert client.rename("file:///a", point, "other/note")?.is_none()
    client.shutdown()?
}
```

## Limits

- Heme knows only the open documents. The editor finds out whether a closed file exists. If an operation fails there, the editor's `failureHandling` strategy decides whether earlier steps are undone.
- LSP has no version on a delete or rename. A document can change after Heme replies and before the editor acts.
- `TargetMissing` and a repeated create distinguish letter case. Heme also checks for conflicting paths on a disk that ignores case when it checks a late text edit, a rename into a parent or child, or a before callback against the pending files. Equivalent spellings such as `file://localhost/%61` and `file:///a` name the same file. Renaming one to the other fails with `InvalidRename`.
- Heme never knows whether the disk ignores letter case. It refuses a step that would lose text on either kind, so with `Notes` open it does not create `notes` on Linux either.
- A skipped or declined rename can leave a buffer under either name, so Heme protects both. An edit that would copy more than 100,000 possible buffer locations across the two disk policies fails with `TooLarge`. Heme checks the number of buffers under the source before copying a directory. Definite moves and known skips use none of this budget.
- An open path containing `..` may name another directory through a link. Heme protects its lexical path, and any exact target with the same ending. It does not refuse to replace a folder that might contain it.
- Heme accounts for a skipped operation with `needs_confirmation`. An editor can also let a user exclude arbitrary operations in a preview. Heme cannot predict those choices.
- An editor may leave the inserted `contents` unsaved.
- To describe an operation or ask for approval, use a [change annotation](change-annotations.md).

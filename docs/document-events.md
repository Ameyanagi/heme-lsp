# Incremental document events

Use `analyze` if your provider works from a complete snapshot. Add `did_open` and
`did_change` if you maintain an incremental parser or want to forward the exact
[editor changes](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_didChange)
to a second service. Each hook is optional.

| Accepted input | Callbacks in order | What the provider sees |
| --- | --- | --- |
| Open | `did_open`, `analyze` | The new document in `ctx.document` and `ctx.workspace.documents` |
| Nonempty change | `did_change`, `analyze` | The final snapshot and the previous readable snapshot in `ctx.previous` |
| Empty change | `did_change` | A new version with the same text and no `ctx.previous` |
| Lost change | `removed` with `.Invalidated` | The URI has no readable text until recovery |
| Recovery by full replacement | `did_change`, `analyze` | The recovered snapshot and no `ctx.previous` |
| Close | `removed` with `.Closed` | The URI has left the overlay |

Initialize a cache in `did_open`, update it in `did_change` and drop it in
`removed`. Publish diagnostics in `analyze` so Heme also clears them on
invalidation and close. A stale version, duplicate open or rejected batch
never calls `did_open` or `did_change`. [Notebook](notebooks.md) changes
have their own hooks and share the `analyze` and `removed` callbacks.

## Apply the right ranges

`did_change` receives `(mut S, Context, DocumentChange, mut Client)`.
`change.previous_version` is the highest previously observed version,
including changes lost before a recovery. The new version can jump by
more than one. Read it from `ctx.document.version()`.

- `change.edits` contains every input in order. Each `.Ranged` entry has
  `range`, replacement `text` and an optional legacy `range_length` hint.
  Positions use `ctx.document.encoding()` and refer to the text produced by
  all preceding entries. Use the range to find the replaced text.
- `change.effective_edits()` starts at the last `.Full(text)` entry, or
  returns the whole batch if there was no full replacement. Use this
  slice for replay. Earlier edits can refer to a snapshot lost before
  recovery. A `.Full` entry replaces all the text, even for an empty string.
- The change list and strings borrow the current callback's storage. Keep
  only the data your cache needs. For delayed work save a `SnapshotId` and
  check it against `workspace.documents.lookup` before using the result.

For example, if the editor sends a deletion, a full replacement with
`f🔬`, then a UTF-16 edit replacing columns 1 through 3 with `oo`, the hook
sees all three entries. A parser can reset to `f🔬` and apply only the last
range. The document already contains `foo` when the hook runs.

The [consumer test](../tests/consumer/document_events_tests.blood) replays
changes under all three encodings. Use [`TestClient.change_content`](test-client.md)
to send a mixed batch. For edits whose ranges all refer to one original
snapshot, use `TestClient.apply_edits` instead.

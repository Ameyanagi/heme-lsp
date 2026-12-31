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

## Skip a disposable scan during a burst

An expensive diagnostic pass that always starts from the current document
can wait for the next edit. The [Notes benchmark](../example/burst_tests.blood)
uses this wrapper around its complete scan.

```blood
priv fn analyze_latest(mut notes: Notes, ctx: heme.Context, mut client: heme.Client) {
    if ctx.has_pending_change() { return }
    analyze(mut notes, ctx, mut client)
}
```

During a text open or change, `ctx.has_pending_change()` checks the next
message in the concurrent execution queue. It does the same during an
[alarm or a host event](background-work.md). It returns true for a newer
`didChange` on this URI with a nonempty, well-shaped edit list. A request
or any other intervening message stops the check. A cancelled request
already removed from the queue no longer stands in the way.

Treat this as a hint. It checks at most 8 KiB of parameters and does
not apply the ranges or predict future arrivals. An invalid range may
still invalidate the document. A timeout can run before the next message.
The synchronous server, `TestClient`, notebook changes and request handlers
always return false. Poll once before an expensive scan.

This hint skips a scan only if the next edit has already arrived. To wait
until someone stops typing, set an alarm in `analyze`.

**Keep incremental state current on every edit.** Heme still runs each
callback in order. The next `ctx.previous` refers to the last applied
snapshot, even if you skipped its diagnostics. When correctness depends
on every analysis, keep doing the work.

If your server also uses document-only [parallel reads](parallel.md#serve-reads-during-a-slow-analysis),
call `let _ = ctx.offer_reads()` after checking `ctx.has_pending_change()`
so workers can answer hover, completion, outline and navigation requests for the
newly committed document while a long `analyze` runs.

## Compare two snapshots

Use `ctx.document.byte_change_since(old)` when the final text matters more than the intermediate steps. For a readable `old` snapshot it returns `None` only when the bytes are identical. Otherwise `ByteChange` describes one replacement, including the gaps between disjoint edits.

| Snapshot | UTF-8 byte interval | Borrowed text |
| --- | --- | --- |
| `old` | `change.start..change.previous_end()` | `change.removed` |
| `ctx.document` | `change.start..change.end()` | `change.inserted` |

The comparison preserves the longest unchanged prefix and then the longest remaining suffix. Each boundary falls between Unicode scalars and outside a CRLF pair. For an editor range use `old.range(change.start, change.previous_end())`. The comparison allocates no heap storage and can read the entire document. Use `doc.changes_since(old)` for whole lines.

### Move a cached byte span within a line

For a token at old byte offsets `start..end`, call
`change.shift_span(start, end)`. It returns the new offset pair if the
token lies entirely before or after the replacement. Recompute the token
if the result is `None`. Even an insertion in the middle splits a token.
The [provider example](provider-design.md#keep-a-selection-after-an-edit)
converts the new byte offsets to a range in the current snapshot.

`change.shift_offset(offset)` follows the original byte or EOF. An empty
span at an insertion moves after the inserted text. A nonempty span ending
there stays before it. Both helpers run in constant time and reject overflow.
Use offsets from the original snapshot. These helpers have no document
index to check byte boundaries or convert editor columns.

### Move cached ranges after a line change

For a `LineChange` from `doc.changes_since(old)`, use `change.shift_range(old_range)` to move a cached range into the new snapshot. Ranges entirely before the change keep their coordinates. Those entirely after it move by the difference in line counts. A range touching replaced text or spanning newly inserted lines gives `None`, so you can recompute it.

For example, insert two lines before line 5. A range ending at `(5, 0)` from an earlier line keeps that end. A caret at `(5, 0)` moves with the original line to `(7, 0)`. Use `shift_line` or `shift_position` for a single coordinate. All three helpers assume the same position encoding across snapshots. They check where text moved. Your provider still decides whether an earlier edit changed the meaning of that text.

For a single keystroke, `change.edits[0].byte_change(old)` can usually do less work. It uses the supplied range directly, as in the [incremental provider example](provider-design.md). It preserves the requested span even when the text is unchanged. If a change forms a CRLF across its boundary, the exact inserted byte span can end inside the new CRLF. Use the snapshot comparison when you need both ends to convert back to editor positions.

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

# DiagnosticSet

LSP's `textDocument/publishDiagnostics` notification replaces every pushed
diagnostic for a document on each call. When a service runs multiple
independent analyzers on the same document (such as syntax, lint, terminology,
or NLP passes), publishing directly from each analyzer would overwrite the
others or risk publishing stale findings after an edit or reopen.

`heme.DiagnosticSet` is an opt-in, pure-Blood helper stored explicitly in your
service state `S`. It adds no state to `Server` or `Client` and preserves
`Client.publish_diagnostics` unchanged for single-pass services.

Use `Diagnostic.set_data` for an optional lookup key. Editors without data
support receive only the finding. If the key is invalid JSON or too deeply
nested for publication, Heme sends `null` for the key and keeps the message,
range and other supported fields. The stored finding stays unchanged.

## Usage

Store a `heme.DiagnosticSet` field in `S`, pass the document's `SnapshotId`
when updating an analyzer bucket, publish through `Client`, and drop on
`removed`:

```blood
priv struct Service {
    diagnostics: heme.DiagnosticSet = heme.DiagnosticSet.new()
}

priv fn analyze(mut s: Service, ctx: heme.Context, mut client: heme.Client) {
    let key = ctx.document.snapshot_id()
    if (try s.diagnostics.update(ctx.workspace, key, "syntax", move check_syntax(ctx.document))).is_err() {
        client.log_message(.Warning, "Syntax diagnostics exceeded limit")
    }
    if (try s.diagnostics.update(ctx.workspace, key, "style", move check_style(ctx.document))).is_err() {
        client.log_message(.Warning, "Style diagnostics exceeded limit")
    }
    let _ = s.diagnostics.publish(ctx.workspace, key, mut client)
}

priv fn removed(mut s: Service, _ws: heme.Workspace, uri: str, _reason: heme.Removal, mut _client: heme.Client) {
    let _ = s.diagnostics.drop(uri)
}
```

For staged passes (such as a fast pass in `analyze` and a slower pass arriving
later through a custom notification or `response` handler), keep the
`SnapshotId` captured when the work started and call `update_and_publish`:

```blood
match try s.diagnostics.update_and_publish(workspace, key, "nlp", move findings, mut client) {
    .Ok(_) => (),
    .Err(.StaleSnapshot) => (),
    .Err(_) => client.log_message(.Warning, "Diagnostic limit reached"),
}
```

## Checked publication

Use `update` followed by `try_publish` when a service needs to know whether
the merged report reached the outgoing queue. The set retains each analyzer's
results on every outcome.

| Result of `try s.diagnostics.try_publish(ctx.workspace, key, mut client)` | What to do |
| --- | --- |
| `.Ok(true)` | The current report or clear is queued. |
| `.Ok(false)` | Discard this stale job. The snapshot check runs first. |
| `.Err(.QueueFull)` | Retry the same key once the queue drains. Heme rechecks the snapshot. |
| `.Err(.TooLarge)` | Reduce the merged findings. The encoded notification exceeds 16 MiB. |
| `.Err(.NotReady)` | The client cannot accept a report at this stage of the session. |

Heme measures the complete notification after applying the editor's
capabilities. A rejected report leaves existing editor markers untouched.
Each publication replaces all markers for its URI, so sending separate
reports for each analyzer would lose results.

The [Blood retry model](../verification/publication_retry_tests.blood)
checks a service with two analyzers through the public test editor. It
exercises retries after a full queue and after reopening a document at the
same version. Run `blood test --frozen -k 'checked diagnostic retries'`
to replay the model.

## Semantics

- **Snapshot-scoped grouping.** Buckets are keyed by document URI and exact
  `SnapshotId` revision. Updating one named analyzer replaces only that
  analyzer's diagnostics for that snapshot. Updating for a newer snapshot
  replaces any prior revision's entry so older analyzer results cannot mix into
  the new revision.
- **No stale publication.** Both `update` and `publish` verify `SnapshotId`
  with `workspace.documents.lookup(snapshot)`. Edits (including version-only
  changes), invalidation, `didClose`, detached `Document.new` values, and
  close-then-reopen at the identical URI and version all invalidate old keys:
  `update` fails with `DiagnosticSetError.StaleSnapshot`, `publish` returns
  `false` without emitting on the wire, and `diagnostics` returns `None`.
- **Empty findings.** Passing `[]` to `update` clears only that analyzer's
  bucket and drops the document entry once all buckets are empty. Calling
  `publish` for a live snapshot with no stored findings emits
  `textDocument/publishDiagnostics` with `diagnostics: []` and the current
  version so the editor clears prior markers.
- **Stable ordering.** Merged diagnostics are emitted in ascending lexicographic
  order of analyzer source name, preserving each analyzer's internal item order
  within its bucket regardless of arrival order or removals.
- **Client adaptation.** `publish` and `Client.publish_diagnostics` share the
  same writer. It selects Markdown or the plain message and includes only
  supported tags, related locations, code links and data. A link also needs
  a code. All the original fields stay available to the next publication.
- **Ownership.** `publish` borrows each analyzer's list while writing the
  notification. Call `diagnostics` when you need an owned copy of the merged
  results. Replacing a source updates its list in place. Pruning an entirely
  current workspace allocates no memory.
- **Explicit cleanup.** Call `drop(uri)` in `Handlers.removed`, `prune(workspace)`
  to evict any stale entries against the live overlay, or `clear()` to reset all
  retained diagnostics. (Heme clears editor markers on close and invalidation
  automatically when `Handlers.analyze` is registered; services publishing only
  from custom handlers can also call `client.publish_unversioned(uri, move [])`
  in `removed`.)

## API summary

| Method | Behavior |
| --- | --- |
| `DiagnosticSet.new()` | Create a set with default ownership limits. |
| `DiagnosticSet.with_limits(limits)` | Create a set with custom `DiagnosticLimits` (`0` fields fall back to defaults). |
| `update(ws, key, source, move items)` | Replace one analyzer bucket for a current `SnapshotId` (`fails { DiagnosticSetError }`). |
| `publish(ws, key, mut client) -> bool` | Return whether the snapshot is current. A closed client or oversized report queues nothing. |
| `try_publish(ws, key, mut client) -> bool` | Return `true` when queued, `false` when stale, or fail with `ClientError`. |
| `update_and_publish(ws, key, source, move items, mut client)` | Run `update` and immediately `publish` on success (`fails { DiagnosticSetError }`). |
| `diagnostics(ws, key) -> Option<Vec<Diagnostic>>` | Clone stably ordered merged diagnostics for a current `SnapshotId`, or `None` if stale. |
| `drop(uri) -> bool` | Remove all stored buckets for `uri`. |
| `prune(ws) -> u64` | Remove all entries whose `SnapshotId` is no longer current; returns dropped count. |
| `clear()` | Remove all stored entries. |
| `is_empty()`, `document_count()`, `source_count(uri)`, `diagnostic_count(uri)`, `limits()` | Read-only inspection helpers. |

## Limits

`DiagnosticSet` enforces bounded ownership by default and rejects exceeding
updates atomically without mutating live stored buckets:

| Limit | Default | Error on violation |
| --- | --- | --- |
| `MAX_DIAGNOSTIC_SOURCE_BYTES` | `256` bytes (non-empty) | `DiagnosticSetError.InvalidSource` |
| `DiagnosticLimits.max_documents` | `1024` live documents | `DiagnosticSetError.TooManyDocuments` |
| `DiagnosticLimits.max_sources_per_document` | `64` sources per document | `DiagnosticSetError.TooManySources` |
| `DiagnosticLimits.max_diagnostics_per_document` | `4096` diagnostics per document | `DiagnosticSetError.TooManyDiagnostics` |

When inserting a new document at `max_documents`, `DiagnosticSet` prunes stale
entries against `workspace` once before rejecting with `TooManyDocuments`.
`DiagnosticSet` is connection-local because `SnapshotId` revisions are
connection-local; do not persist `SnapshotId` keys or share them across
independent servers.

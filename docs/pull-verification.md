# Pull diagnostics model

The [pull diagnostics model](../verification/pull_diagnostics_tests.blood) checks `textDocument/diagnostic` and `workspace/diagnostic` through Heme's public JSON-RPC wire under explicit pull diagnostic capabilities. Blood's `verify` package explores the finite model to exhaustion, then replays every reachable edge on a fresh server.

```sh
blood test --frozen -k 'pull diagnostics conform' -k 'pull diagnostics fault' -k 'pull diagnostics regression'
blood test --frozen --engine vm -k 'pull diagnostics conform' -k 'pull diagnostics fault' -k 'pull diagnostics regression'
```

## What it covers

The session negotiates explicit pull capabilities (`utf-16`, `relatedDocumentSupport`, `dataSupport`, `relatedInformation`, `codeDescriptionSupport`, `tagSupport: [2]`), restricts open overlays to `language_ids: ["test"]`, and enables `partial_batch_size: 1`. It starts with two open documents—the tracked target `untitled:main` (`"a🔬b"`, version 1) and a live sibling `untitled:peer` (`"peer"`, version 1)—plus one closed application-owned URI `untitled:ext`.

The model has **36 reachable states**, **492 directed transitions**, **depth 4**, and **18 named transition goals**. A state holds:

- the target document status (`Closed`, `Live`, or `Invalid` when `needs_refresh` is set),
- the saved cache/snapshot status (`None`, `Fresh`, `Stale`, or `Reopened` at version 1 with the original text after close and reopen), and
- the last wire outcome (`Silent`, `DocFull`, `DocUnchanged`, `DocEmpty`, `WsFull`, `WsUnchanged`, `WsOmitted`, `WsStreamed`, `ContentModified`, or `InternalError`).

### Heme guarantees vs. application-owned caching

Heme does not own diagnostic result IDs or cache validity; the application decides when to return `.Unchanged` vs `.Full`. In this model the fixture provider implements a snapshot-backed cache keyed by Heme's public `SnapshotId` so matching live pulls return `.Unchanged` while stale, wrong, or reopened IDs return `.Full`. What the model verifies as **Heme guarantees** are:

- exact wire delivery of `previousResultId` and `previousResultIds` and faithful wire encoding of `kind`, `resultId`, `items`, `version`, and `relatedDocuments`;
- pre-provider gating on `textDocument/diagnostic`: closed targets return an empty non-null full report (`{"kind":"full","items":[]}` without `resultId` or `relatedDocuments`), and invalidated targets (`needs_refresh`) fail with `-32801` (`CONTENT_MODIFIED`), even when `previousResultId` is supplied;
- unearned `.Unchanged` rejection (`-32603`) when `previousResultId` is omitted on a primary pull or a URI is absent from `previousResultIds` on a workspace pull, while permitting `.Unchanged` on `relatedDocuments` entries where LSP provides no per-related previous ID;
- snapshot freshness and overlay exclusivity (`-32801`) on workspace and related entries: versioned entries require the exact live snapshot (rejecting edited, invalidated, closed, and same-version reopened snapshots), and unversioned entries require `version(uri)` to be `None` (rejecting both live open and invalidated overlays);
- atomic pre-stream workspace validation before emitting any `$/progress` notification, and single-response non-streaming `textDocument/diagnostic` replies even with `partial_batch_size: 1` and a supplied `partialResultToken`.

### Model inputs

The model offers 14 inputs (13 before a first snapshot is cached, 14 afterward):

- `Open`, `Edit`, `EditPeer`, `Invalidate`, `Recover`, `Close`: document lifecycle, valid UTF-16 edits toggling `"a🔬b"` and `"aXb"`, sibling edits on `untitled:peer` (which must keep `untitled:main`'s snapshot fresh), invalid incremental edits (splitting the surrogate pair or targeting an out-of-range line) that set `needs_refresh` and emit a `window/showMessage` warning, full-text recovery, and close (which clears `needs_refresh` and its version watermark).
- `PullDoc`, `PullDocWrong`, `PullDocUnearned`: `textDocument/diagnostic` with the saved `previousResultId`, with `"wrong-id"`, and with no `previousResultId` while the provider attempts `.Unchanged`. Every document pull sends a `partialResultToken` and checks that zero `$/progress` notifications are emitted, that live pulls include both `untitled:peer` (versioned, no wire `version` key) and `untitled:ext` (unversioned `.Unchanged`), and that closed/invalidated pulls never invoke the provider (no `window/logMessage`).
- `PullWs`, `PullWsWrong`: `workspace/diagnostic` with the saved `previousResultIds` or with `"wrong-id"` for `untitled:main`, checking open versions, `version: null` on `untitled:ext`, and omission of closed or invalidated `untitled:main` from `ws.documents.uris()`.
- `PullWsSaved`, `PullWsUnversioned`, `PullWsUnearned`: `workspace/diagnostic` with `partialResultToken` (`7` or string tokens), placing a valid unversioned `untitled:ext` entry ahead of the tested entry to confirm that Heme rejects stale/reopened snapshots (`-32801`), unversioned open/invalidated targets (`-32801`), and unearned `.Unchanged` entries (`-32603`) before emitting any `$/progress` batch, and streams both batches plus an empty final `{"items":[]}` response when valid.

Each step checks JSON-RPC version, exact request IDs (`"pd-1"` for document pulls, `42` for workspace pulls), message counts, notification silence, diagnostic adaptation (`tagSupport: [2]`, `data`, links, related info), and non-empty error messages. `observe` derives document state and snapshot freshness solely from Heme's public `Server.documents()` API (`needs_refresh`, `get`, `version`, `lookup`).

### Named transition goals

1. `primary full report caches result id`
2. `primary matching id returns unchanged`
3. `primary wrong id refreshes full report`
4. `primary stale id after edit refreshes`
5. `primary reopened document refreshes at version one`
6. `primary unearned unchanged rejected`
7. `closed primary returns empty full report`
8. `invalidated primary rejected before provider`
9. `sibling edit preserves cached snapshot`
10. `workspace matching id returns unchanged`
11. `workspace wrong id refreshes full report`
12. `workspace omits invalidated document`
13. `workspace streams live saved snapshot`
14. `workspace rejects reopened snapshot before streaming`
15. `workspace accepts unversioned closed document`
16. `workspace rejects unversioned invalidated document`
17. `workspace rejects unearned unchanged before streaming`
18. `full update recovers invalidated document`

## Negative controls

Each planted adapter fault runs in its own `@tag("model")` test and must produce an exact shortest `Edge` witness of kind `ConformDrift`.

| Fault | Shortest witness |
| --- | --- |
| Same-version, same-text reopen accepts a pre-close workspace snapshot | `PullDoc`, `Close`, `Open`, `PullWsSaved` |
| Unversioned workspace entry is accepted for an invalidated (`needs_refresh`) document | `Invalidate`, `PullWsUnversioned` |
| Unearned workspace `.Unchanged` is accepted without a matching `previousResultIds` entry | `PullWsUnearned` |
| Invalidated primary document returns an empty full report instead of `-32801` | `Invalidate`, `PullDoc` |

## Regression coverage

A companion `@tag("model")` regression test exercises protocol boundaries kept outside the finite model alphabet:

- **Application-owned `.Unchanged` on mismatched IDs**: confirms Heme forwards `.Unchanged` for both primary and unversioned workspace pulls whenever `previousResultId` / the target URI in `previousResultIds` is present, even if the value differs from the returned `resultId` (verifying Heme does not over-constrain application caching).
- Empty-string `""` `resultId` and `previousResultId` round-tripping on both primary and workspace pulls.
- Related document duplicating the primary URI rejected with `-32603`.
- Related document with a stale snapshot after reopen or an unversioned entry for an open or invalidated peer rejected with `-32801`, while an unversioned closed peer succeeds.
- Duplicate URIs in `workspace/diagnostic` `previousResultIds` rejected with `-32602` before provider execution.
- Language-filtered primary document returning an empty full report without invoking the provider, even with `previousResultId`.
- `relatedDocumentSupport: false` omitting `relatedDocuments` even when the provider populates them.

## Limits

- The model covers one tracked target document (`untitled:main`), one live sibling (`untitled:peer`), and one closed external URI (`untitled:ext`) under one explicit capability set; LSP 3.17 inheritance and LSP 3.18 field opt-outs are covered separately in [pull_tests.blood](../heme/features/pull_tests.blood) and [diagnostic_markup_tests.blood](../verification/diagnostic_markup_tests.blood).
- Multi-URI workspace streaming with repeated URIs, malformed JSON-RPC envelopes, `SERVER_CANCELLED` (`retriggerRequest`), request cancellation, and concurrent execution are outside this model.
- Conformance replays one shortest path to each abstract state; histories collapsing to the same abstract state may differ in version numbers or internal revision counters.
- This is a finite-state safety check over the declared abstraction, not a proof over arbitrary JSON inputs or transport liveness.
- Conformance, each negative control, and the companion regression test are separate `@tag("model")` tests so every run stays well within the Blood VM per-test step budget.

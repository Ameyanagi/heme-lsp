# Notebook synchronization

Use [LSP notebook synchronization](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/notebookDocument/notebook.md) when a provider needs to know which cells belong together, their order or their execution metadata. A notebook owns an ordered collection of cell descriptors. Selected cell text lives in the same `Documents` overlay used by hover, completion, diagnostics and workspace edits.

## Register a service

This server shows the parent notebook and cell index on hover. It logs changes and saves through the LSP client.

```blood
namespace notebook_example

@derive(Copy)
priv struct State {}

priv fn hover(mut _s: State, ctx: heme.Context, _point: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.Hover> {
    let uri = ctx.document.uri()
    let .Some(book) = ctx.workspace.notebooks().for_cell(uri) else { return .Empty }
    let .Some(index) = book.index_of(uri) else { return .Empty }
    .Value(heme.Hover { text: "Cell ${index + 1} of ${book.cells().len()} in ${book.uri()}" })
}

priv fn changed(mut _s: State, ctx: heme.NotebookContext, event: heme.NotebookChange, mut client: heme.Client) {
    client.log_message(.Info, "Notebook advanced from version ${event.previous_version} to ${ctx.notebook.version()}")
}

priv fn saved(mut _s: State, ctx: heme.NotebookContext, mut client: heme.Client) {
    client.log_message(.Info, "Saved notebook version ${ctx.notebook.version()}")
}

pub fn main() -> u8 needs { std.sys.Stdio } {
    let handlers = heme.Handlers<State> {
        language_ids: ["python"]
        notebooks: heme.NotebookHandlers {
            notebook_types: ["jupyter-notebook"]
            did_change: .Some(changed)
            did_save: .Some(saved)
        }
        hover: .Some(hover)
    }
    let server = heme.Server.new(move State {}, move handlers)
    server.serve_stdio() ?? 1u8
}
```

An empty `NotebookHandlers` disables notebook synchronization. Register any hook to enable the whole lifecycle. A nonempty `notebook_types` also enables synchronization on its own, useful for existing text providers. An empty list with a hook, or `["*"]`, matches all notebook types. Other names match exactly. Use [`selectors`](#select-by-scheme-pattern-or-cell-language) for anything more specific.

By default, Heme advertises static `notebookDocumentSync` options with a `notebookSelector` entry per type. Each entry uses the string form of `notebook` and inherits `Handlers.language_ids` as its `cells` filters. An empty language list omits the filter. The `save` flag is true only with `did_save` registered. For an opt-in subscription after startup, see [dynamic notebook synchronization](dynamic-registration.md#subscribe-to-notebooks-after-startup). The example above advertises the following options.

```json
{
  "notebookDocumentSync": {
    "notebookSelector": [
      { "notebook": "jupyter-notebook", "cells": [{ "language": "python" }] }
    ],
    "save": true
  }
}
```

## Select by scheme, pattern or cell language

`selectors` replaces `notebook_types` and covers every `notebookSelector` entry in LSP 3.18. Set one or the other.

```blood
priv fn selected_notebooks() -> Vec<heme.NotebookSelector> {
    [
        // Python cells of Jupyter notebooks on disk below a books directory.
        heme.NotebookSelector.matching(heme.NotebookDocumentFilter {
            notebook_type: .Some("jupyter-notebook")
            scheme: .Some("file")
            pattern: .Some(heme.GlobPattern.pattern("**/books/**"))
        }).with_languages(["python"]),
        // SQL cells of any other notebook.
        heme.NotebookSelector.any_notebook(["sql"]),
    ]
}
```

| Entry | Selects |
| --- | --- |
| `NotebookSelector.of_type("lab")` | Notebooks of one type. `"*"` matches every type. |
| `NotebookSelector.matching(filter)` | Notebooks that match every property set in the `NotebookDocumentFilter`. At least one is required. |
| `NotebookSelector.any_notebook(["sql"])` | Any notebook with at least one matching cell |
| `.with_languages(["python"])` | Limits any entry to these cell languages |

- **Put the most specific entry first.** LSP does not say how overlapping entries combine. VS Code applies only the first one whose notebook matches, so list all cell languages for a notebook in that entry. Heme accepts a cell that any matching entry selects, which suits both readings.
- **`language_ids` still bounds every cell.** An entry without languages inherits the list. An entry cannot name a language outside a nonempty list.
- **The editor evaluates globs.** Heme checks the type exactly and the URI scheme without regard to case, and ignores other notebooks. It does not evaluate `pattern`, because a small difference between glob dialects would silently drop a notebook the editor has opened.
- **Relative patterns are negotiated.** `GlobPattern.relative_uri` and `relative_folder` need the client capability `textDocument.filters.relativePatternSupport`. Without it Heme leaves out the whole entry. If no entry remains, notebook synchronization is off for that session. Add an entry with a plain pattern if you need a fallback.
- **`Server.checked` rejects unusable entries,** including empty filters, `"*"` inside a filter and a scheme that contradicts a relative base. `Server.new` drops them and never widens the rest. See [the rules](registration.md#rules-checked).

## Inspect snapshots and events

Check `client.support().notebook_execution_summary` to learn whether this editor advertises [execution summaries](https://github.com/microsoft/language-server-protocol/blob/f0e04f524315ea1e9d431437c6a566abdc1b59cb/_specifications/lsp/3.18/notebookDocument/notebook.md#L280-L304). This flag is independent of dynamic registration. Read `cell.execution_summary` to see the result for a specific cell. An editor may omit a summary or supply one without advertising the flag. Within a summary, `success: .None` means the outcome is unknown.

`server.notebooks()` and `workspace.notebooks()` borrow the same per-connection collection. Use `len()`, `uris()`, `get(notebook_uri)` or `for_cell(cell_uri)`. A cell URI is opaque. Always look it up directly. A cell can move without changing its URI.

Each `NotebookDocument` exposes `uri()`, `notebook_type()`, `version()`, `cells()`, `cell(uri)` and the zero-based `index_of(uri)`. A `NotebookCell` has a `document` URI, a `kind` of `.Markup` or `.Code`, and an optional `execution_summary` with an execution order and optional success flag. Both the notebook and the cell have a `metadata<T>()` method for application-defined `std.Json` records. Absence yields `.None`. A present object that cannot decode as `T` raises `std.json.Bad`.

The service receives its mutable state, a `NotebookContext` and a mutable `Client`. The change hook also receives a `NotebookChange` before the client argument. Keep owned values in the service. The workspace and notebook views last only for the callback. Like `Context`, `NotebookContext` forwards `is_cancelled()`, `is_progress_cancelled(token)` and `flush(mut client)` to `ctx.workspace`.

| Hook | Snapshot and event |
| --- | --- |
| `did_open` | The new notebook and every selected cell text are available in the workspace. |
| `did_change` | The notebook has its new version. The event records the previous version, metadata replacement, optional splice bounds and the URIs of added, removed and updated cell descriptors. |
| `did_save` | The current notebook is unchanged. Saving neither creates a document nor increments a version. |
| `did_close` | `ctx.notebook` borrows the last descriptor snapshot. The workspace has already released the notebook and its cell text. |
| `did_invalidate` | A missed change made the notebook unusable. `ctx.notebook` borrows the last known snapshot. The workspace already excludes it and its cell text. |

In `NotebookChange`, `structure` gives the splice start, deletion count and insertion count. `opened` and `closed` report membership changes. A move within the splice appears in neither list. `data` identifies full descriptor replacements. `text_content` contains each selected cell's URI, version and ordered `NotebookTextEdit` values. `.Full` carries replacement text. `.Ranged` carries a range, optional `range_length` and inserted text. Repeated batches for one cell remain distinct. A version-only batch has an empty edit list.

## Synchronization rules

- Only ready sessions process the four notifications. Unregistered and unknown notifications stay silent. These methods have no JSON-RPC response. Service messages and diagnostic publications still go to the client.
- The editor sends a complete `notebookDocument` and `cellTextDocuments` on open. A cell URI can belong to only one open notebook, and cannot take over an ordinary open or invalidated text buffer. While owned, ordinary `textDocument/didOpen`, `didChange` and `didClose` cannot change that cell.
- Unless a matching selector filters cell languages, each new descriptor needs one matching text item. With a filter the editor can omit unselected text, or supply it with a different language ID. Heme preserves the descriptor and reserves its URI so future splice indexes stay correct. Excluded text never enters `Documents` or triggers analysis. Use `ctx.workspace.documents.get(cell.document)` to borrow readable text.
- Apply structure first, then cell data and text against the resulting membership. Every supplied `didOpen` or `didClose` item must match the actual additions or removals exactly once. A close lists all synchronized cell URIs in `cellTextDocuments`. Filtered descriptors without text may be omitted. A close and fresh open start a new lifetime, even at the same version.
- Notebook and cell versions are independent signed 32-bit integers. Each must increase on change and can skip numbers. Nested edits use the existing [text edit rules](architecture.md#document-contract), including negotiated encoding, line endings and sequential coordinates.
- Heme validates a whole notification before committing. An unknown target, duplicate consumed field, invalid splice, inconsistent membership or unusable nested edit rejects the transaction. No part of the rejected change reaches a snapshot or the change hook. A rejected open, save or strict close has no effect. A rejected change follows the [recovery rules](#recover-from-a-missed-change).
- An unpaired UTF-16 unit in the text of an opened cell or a content edit becomes U+FFFD, as in an ordinary document. Metadata, URIs and every other string stay strict.
- After commit Heme clears diagnostics for removed readable cells when analysis is enabled. It runs `removed` for detached text overlays, then `analyze` once per newly opened or edited text with its final snapshot. `ctx.previous` holds the prior readable text for a change. Metadata, moves and version-only changes need no text analysis. A version-only cell change still retires earlier `SnapshotId` values. The notebook hook runs last and can refresh dependent cells.

## Recover from a missed change

The editor has already applied a change that Heme rejects or skips, so the old snapshot is no longer a safe base for the next edit. An old or duplicate notebook version is ignored. A newer or unreadable version has one of these effects.

| Missed change | Effect | Recovery |
| --- | --- | --- |
| A readable change that carries only `textContent`, each entry naming a cell of the notebook | Every named cell loses its text, even if only one edit was unusable. The notebook stays open and advances to the new version. | A newer full replacement for each cell, or a reopen |
| Any other change to a known notebook, including structure, data, metadata, an unreadable version or a body over 16 MiB | The whole notebook is lost. | Close or reopen the notebook |
| A change whose notebook URI is missing, repeated or unreadable | Every open notebook is lost. Ordinary buffers are unaffected. | Close or reopen each notebook |
| A message that is not readable JSON | Every open notebook and ordinary buffer is lost. | Reopen them |

- A lost notebook disappears from `get`, `for_cell`, `uris` and `len`. `Notebooks.needs_refresh(uri)` reports it, and `Documents.needs_refresh(uri)` reports a cell whose text was lost. Its cell URIs stay reserved, so neither an ordinary buffer nor another notebook can claim them.
- With analysis enabled, Heme first clears the diagnostics of every affected cell. It then runs `removed` with `.Invalidated` for each cell, then `did_invalidate` for each lost notebook, and shows one warning. Further changes to a lost notebook stay silent.
- These callbacks receive the cancellation flag of the current message. `did_invalidate` does not run when only cell text was lost. The next `NotebookChange.previous_version` then names the rejected version.
- LSP has no full replacement for notebook structure, so no later change can restore a lost notebook. A `didClose` for one needs only a readable notebook URI, because its cell list can differ from the last known one. A valid `didOpen` ends the lost lifetime, including `removed` and `did_close`, before it starts a fresh one. An invalid open leaves the notebook lost.
- A skipped or damaged `didClose` with a readable method and notebook URI releases the notebook. A skipped `didOpen` of an accepted type shows a warning and opens nothing.

## Verify the lifecycle

Run `blood test --frozen -k notebook`. The [sibling examples](../heme/session/notebook_tests.blood) exercise real protocol exchanges, including a typed `TestClient.notify` and an ordinary hover. [Synchronization tests](../heme/session/notebook_sync_tests.blood) cover ownership and filtering. [Change tests](../heme/session/notebook_change_tests.blood) cover atomicity, encodings and edit lifetimes. [Selector tests](../heme/session/notebook_selector_tests.blood) cover every filter shape, negotiation, ignored cells and malformed input. [Recovery tests](../heme/session/notebook_recovery_tests.blood) cover surrogates, rejected, skipped and ambiguous changes, reopening and cancellation. A seeded property compares splices, including moves, against a list of integer cell IDs.

The separate [finite model](../verification/notebook_tests.blood) explores 18 reachable states and 306 directed transitions using 17 inputs. Two notebooks and one ordinary document compete for a cell URI. The model checks ownership, text, versions, lost state, warnings and hook notifications through the public API. Two negative controls drop a close and a rejected change. Each must produce a counterexample. These bounds describe that abstraction only.

An [independent editor](../verification/notebook_selector_tests.blood) reads only the advertised JSON and decides what to send. It tries all 529 ordered pairs of 23 entries, plus 23 pairs with an empty first entry. Testing each pair with two language settings and both relative pattern flags gives 2,208 cases. Each case covers two notebook types at three URIs. The [coverage report](verification.md#measure-model-coverage) lists the results separately for cell selectors, scheme filters and patterns.

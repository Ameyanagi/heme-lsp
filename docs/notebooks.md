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

An empty `NotebookHandlers` disables notebook synchronization. Register any of the four hooks to enable the whole lifecycle. A nonempty `notebook_types` also enables synchronization on its own, useful for existing text providers. An empty list with a hook, or `["*"]`, matches all notebook types. Other names match exactly.

Heme advertises static `notebookDocumentSync` options with a `notebookSelector` entry per type. Each entry uses the string form of `notebook` and inherits `Handlers.language_ids` as its `cells` filters. An empty language list omits the filter. The `save` flag is true only with `did_save` registered. The example advertises the following options.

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

## Inspect snapshots and events

`server.notebooks()` and `workspace.notebooks()` borrow the same per-connection collection. Use `len()`, `uris()`, `get(notebook_uri)` or `for_cell(cell_uri)`. A cell URI is opaque. Always look it up directly. A cell can move without changing its URI.

Each `NotebookDocument` exposes `uri()`, `notebook_type()`, `version()`, `cells()`, `cell(uri)` and the zero-based `index_of(uri)`. A `NotebookCell` has a `document` URI, a `kind` of `.Markup` or `.Code`, and an optional `execution_summary` with an execution order and optional success flag. Both the notebook and the cell have a `metadata<T>()` method for application-defined `std.Json` records. Absence yields `.None`. A present object that cannot decode as `T` raises `std.json.Bad`.

The service receives its mutable state, a `NotebookContext` and a mutable `Client`. The change hook also receives a `NotebookChange` before the client argument. Keep owned values in the service. The workspace and notebook views last only for the callback.

| Hook | Snapshot and event |
| --- | --- |
| `did_open` | The new notebook and every selected cell text are available in the workspace. |
| `did_change` | The notebook has its new version. The event records the previous version, metadata replacement, optional splice bounds and the URIs of added, removed and updated cell descriptors. |
| `did_save` | The current notebook is unchanged. Saving neither creates a document nor increments a version. |
| `did_close` | `ctx.notebook` borrows the last descriptor snapshot. The workspace has already released the notebook and its cell text. |

In `NotebookChange`, `structure` gives the splice start, deletion count and insertion count. `opened` and `closed` report membership changes. A move within the splice appears in neither list. `data` identifies full descriptor replacements. `text_content` contains each selected cell's URI, version and ordered `NotebookTextEdit` values. `.Full` carries replacement text. `.Ranged` carries a range, optional `range_length` and inserted text. Repeated batches for one cell remain distinct. A version-only batch has an empty edit list.

## Synchronization rules

- Only ready sessions process the four notifications. Unregistered and unknown notifications stay silent. These methods have no JSON-RPC response. Service messages and diagnostic publications still go to the client.
- The editor sends a complete `notebookDocument` and `cellTextDocuments` on open. A cell URI can belong to only one open notebook, and cannot take over an ordinary open or invalidated text buffer. While owned, ordinary `textDocument/didOpen`, `didChange` and `didClose` cannot change that cell.
- Without a language filter each new descriptor needs one matching text item. With a filter the editor can omit unselected text, or supply it with a different language ID. Heme preserves the descriptor and reserves its URI so future splice indexes stay correct. Excluded text never enters `Documents` or triggers analysis. Use `ctx.workspace.documents.get(cell.document)` to borrow readable text.
- Apply structure first, then cell data and text against the resulting membership. Every supplied `didOpen` or `didClose` item must match the actual additions or removals exactly once. A close lists all synchronized cell URIs in `cellTextDocuments`. Filtered descriptors without text may be omitted. A close and fresh open start a new lifetime, even at the same version.
- Notebook and cell versions are independent signed 32-bit integers. Each must increase on change and can skip numbers. Nested edits use the existing [text edit rules](architecture.md#document-contract), including negotiated encoding, line endings and sequential coordinates.
- Heme validates a whole notification before committing. An unknown target, duplicate consumed field, stale version, invalid splice, inconsistent membership or unusable nested edit rejects the transaction. No partial descriptor, text, callback or diagnostic update escapes. A corrected notification can retry against the last accepted versions. If the editor has lost that base, close and reopen. A completely unreadable message still invalidates text overlays. A newer full cell replacement or a fresh lifetime restores the text.
- After commit Heme clears diagnostics for removed readable cells when analysis is enabled. It runs `removed` for detached text overlays, then `analyze` once per newly opened or edited text with its final snapshot. `ctx.previous` holds the prior readable text for a change. Metadata, moves and version-only changes need no text analysis. The notebook hook runs last and can refresh dependent cells.

## Verify the lifecycle

Run `blood test --frozen -k notebook`. The [sibling examples](../heme/session/notebook_tests.blood) exercise real protocol exchanges, including a typed `TestClient.notify` and an ordinary hover. [Synchronization tests](../heme/session/notebook_sync_tests.blood) cover ownership and filtering. [Change tests](../heme/session/notebook_change_tests.blood) cover atomicity, encodings, recovery and edit lifetimes. A seeded property compares splices, including moves, against a list of integer cell IDs.

The separate [finite model](../verification/notebook_tests.blood) explores 11 reachable states and 165 directed transitions using 15 inputs. Two notebooks and one ordinary document compete for a cell URI. The model checks ownership, text, versions and hook notifications through the public API. A negative control drops a close and must produce a counterexample. These bounds describe that abstraction only.

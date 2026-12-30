# Testing notebooks with `TestClient`

[`heme/testing/notebooks.blood`](../heme/testing/notebooks.blood) provides pure Blood methods on `heme.TestClient` to drive all four standard LSP notebook notifications (`notebookDocument/didOpen`, `notebookDocument/didChange`, `notebookDocument/didSave`, and `notebookDocument/didClose`) without hand-writing JSON.

Every method encodes standard LSP notification parameters and dispatches them through `TestClient.notify` and the server's public `Server.handle` entry point. Nothing bypasses dispatch or shadows server validation.

## First-use example

This test opens a notebook with markup and code cells, applies ranged and full cell text edits, updates metadata, splices cells, saves, inspects live state through a custom request, and closes cleanly.

```blood
namespace notebook_test_example

@derive(Eq, Show, std.Json)
priv struct BookMeta { title: str }

@derive(std.Json)
priv struct CellQuery { uri: str }

@derive(Eq, Show, std.Json)
priv struct CellInfo { notebook: str, index: u64, text: str, version: i32 }

priv struct Service { saved: Vec<i32> = [] }

priv fn inspect_cell(mut _s: Service, ws: heme.Workspace, params: heme.CustomParams, mut _client: heme.Client)
    -> heme.CustomReply {
    params.reply<CellQuery>(|query| {
        let .Some(book) = ws.notebooks().for_cell(query.uri) else { return heme.CustomReply.null() }
        let .Some(index) = book.index_of(query.uri) else { return heme.CustomReply.null() }
        let .Some(doc) = ws.documents.get(query.uri) else { return heme.CustomReply.null() }
        heme.CustomReply.value(CellInfo {
            notebook: book.uri().to_owned()
            index
            text: doc.text().to_owned()
            version: doc.version()
        })
    })
}

test "drive notebook notifications with TestClient" {
    let custom = heme.CustomMethods.new<Service>()
    let _ = try custom.request("example/cellInfo", inspect_cell)
    let server = heme.Server.new(move Service {}, move heme.Handlers<Service> {
        notebooks: heme.NotebookHandlers {
            notebook_types: ["jupyter-notebook"]
            did_save: .Some({ mut s, ctx, mut _c => s.saved.push(ctx.notebook.version()) })
        }
        analyze: .Some({ mut _s, ctx, mut client => client.publish_diagnostics(ctx.document, move []) })
        custom
    })

    let client = heme.TestClient.new(move server)?
    client.open_notebook("file:///demo.ipynb", "jupyter-notebook", move [
        heme.NotebookCellInput.markup("cell:title", "markdown", "# Notes"),
        heme.NotebookCellInput.code("cell:code", "python", "x = 1"),
    ])?

    client.change_notebook_cell("file:///demo.ipynb", "cell:code", move [
        heme.TextEdit {
            range: heme.Range {
                start: heme.Position { line: 0, character: 4 }
                end: heme.Position { line: 0, character: 5 }
            }
            new_text: "2"
        },
    ])?
    client.replace_notebook_cell("file:///demo.ipynb", "cell:code", "x = 3")?
    client.set_notebook_metadata("file:///demo.ipynb", BookMeta { title: "Updated" })?

    let info = client.request("example/cellInfo", CellQuery { uri: "cell:code" })?
        .decode<Option<CellInfo>>()?.get()?
    assert info == CellInfo { notebook: "file:///demo.ipynb", index: 1, text: "x = 3", version: 3 }

    client.save_notebook("file:///demo.ipynb")?
    assert client.state().saved == [4]
    client.close_notebook("file:///demo.ipynb")?
    client.shutdown()?
}
```

## `TestClient` methods

| Method | LSP notification | Purpose |
| --- | --- | --- |
| `open_notebook(uri, notebook_type, cells)` | `notebookDocument/didOpen` | Open a notebook at version `1` with typed cells. |
| `open_notebook_with(params: NotebookOpen)` | `notebookDocument/didOpen` | Open with an explicit starting version or notebook metadata. |
| `change_notebook_cell(notebook_uri, cell_uri, edits)` | `notebookDocument/didChange` | Apply sequential `TextEdit`s to one synced cell. |
| `replace_notebook_cell(notebook_uri, cell_uri, text)` | `notebookDocument/didChange` | Send a full text replacement for one synced cell (including recovery after invalidation). |
| `splice_notebook(uri, splice: NotebookSpliceInput)` | `notebookDocument/didChange` | Insert, delete, replace, or reorder/move cells. |
| `set_notebook_metadata(uri, metadata)` | `notebookDocument/didChange` | Replace notebook-level metadata with any `std.Json` value. |
| `change_notebook(uri, change: NotebookChangeInput)` | `notebookDocument/didChange` | Send a combined or explicit-version change (metadata, structure, cell `data`, and `text_content` batches). |
| `save_notebook(uri)` | `notebookDocument/didSave` | Notify save without changing versions or tracked state. |
| `close_notebook(uri)` | `notebookDocument/didClose` | Close a tracked notebook, listing its synced cell URIs automatically. |
| `close_notebook_with(uri, cell_uris)` | `notebookDocument/didClose` | Send `didClose` with an explicit `cellTextDocuments` URI list. |

## Input types

The helper reuses existing Heme types (`NotebookCellKind`, `ExecutionSummary`, `TextEdit`, `NotebookTextEdit`, `Range`, `Position`, and `JsonValue`) and adds six small input structs:

- `NotebookCellText { language_id, text, version = 1 }`: text document fields for newly opened cells.
- `NotebookCellInput { document, kind = .Code, execution_summary = .None, metadata = .None, text = .None }`:
  - `NotebookCellInput.code(document, language_id, text)` and `NotebookCellInput.markup(document, language_id, text)` create cells with initial text at version `1`.
  - `NotebookCellInput.descriptor(document, kind)` creates a descriptor-only entry (`text: .None`) for moved cells in a splice, language-filtered cells without synced text, or `cells.data` descriptor replacements.
  - `cell.set_metadata(value)` attaches typed `std.Json` metadata.
- `NotebookOpen { uri, notebook_type, version = 1, metadata = .None, cells = [] }`: full `didOpen` payload with `open.set_metadata(value)`.
- `NotebookSpliceInput { start, delete_count = 0, cells = [], did_close = .None }`:
  - Inserted cells with `text: .Some(...)` populate `structure.didOpen`.
  - Leave `did_close` as `.None` to automatically close removed cells that have synced text while keeping moved cells (URIs present in both the deleted range and `cells`) open with their existing versions.
  - Set `did_close: .Some([...])` to send an explicit `structure.didClose` list (for example, to test server rejection of an incomplete close).
- `NotebookCellTextChange { document, version = .None, edits = [] }`:
  - `NotebookCellTextChange.full(document, text)` sends a `.Full` replacement.
  - `NotebookCellTextChange.edits(document, edits)` converts sequential `TextEdit`s into `.Ranged` edits.
  - `NotebookCellTextChange.version_only(document)` sends an empty `changes: []` batch that bumps the cell version and retires prior `SnapshotId` values without running `analyze`.
  - Supply `NotebookTextEdit` values directly when you need `range_length` or mixed full and ranged edits in one batch.
- `NotebookChangeInput { version = .None, metadata = .None, structure = .None, data = [], text_content = [] }`: combines any subset of `didChange` sections in one atomic notification, with `change.set_metadata(value)`.

## Version tracking and server validation

- **Independent notebook and cell versions:** `TestClient` tracks each open notebook's version and the independent version of each synced cell separately from ordinary `TestClient.open`/`change`/`replace`/`close` document versions. Ordinary documents and synced notebook cells can be edited concurrently without colliding.
- **Automatic and explicit versions:** Leaving `version` as `.None` on `NotebookChangeInput` or `NotebookCellTextChange` auto-increments from the test client's tracked version (including across multiple batches for the same cell or a cell opened in the same notification's `structure.didOpen`). Setting an explicit `version: .Some(n)` sends `n` verbatim without lowering the tracked watermark on stale versions.
- **No shadowed validation:** `TestClient` does not filter by `notebook_types` or `selectors`, check `capabilities().notebooks`, or pre-validate ranges, splice bounds, collisions, or metadata shapes. Out-of-bounds ranged edits, invalid splices, non-object metadata, stale versions, duplicate opens, and disabled servers all travel through real server dispatch so you can assert the server's exact invalidation and recovery behavior.
- **Recovery:** After a bad text-only edit invalidates a cell (`documents.needs_refresh(cell_uri)`), call `replace_notebook_cell(notebook_uri, cell_uri, text)` to recover at the next notebook and cell versions. After a bad splice or metadata change loses a notebook (`notebooks().needs_refresh(notebook_uri)`), call either `close_notebook(notebook_uri)` followed by `open_notebook(...)` or reopen directly with `open_notebook(...)`.

## Verify

Run the framework and consumer notebook suites:

```bash
blood test --frozen -k notebook
blood test --frozen --engine vm -k notebook
scripts/test-consumer.sh
```

# Heme

[![Heme checks](https://github.com/Ameyanagi/heme-lsp/actions/workflows/ci.yml/badge.svg)](https://github.com/Ameyanagi/heme-lsp/actions/workflows/ci.yml)

[Documentation](https://ameyanagi.github.io/heme-lsp/) · [VS Code walkthrough with screenshots](docs/vscode.md) · [Provider reference](#find-a-feature)

Build and test a language server in Blood. Write a typed handler and let Heme manage editor messages, Unicode positions, incremental edits and connection state.

https://github.com/user-attachments/assets/d4d3d17e-2153-404c-81a9-867ae37876f7

[Watch with English captions (3:00)](https://ameyanagi.github.io/heme-lsp/#watch) · Six VS Code demos and hover benchmarks with Tower, `vscode-languageserver` and pygls.

- **[Write your first handler](#build-your-first-server)** and run it over standard I/O.
- **[Test it without launching an editor](docs/test-client.md)**. Put a caret in `水🔬|unit`, apply an edit and check the next hover with `TestClient`.
- **[Verify an editing workflow](docs/verify-provider.md)**. Describe how the document can change and let Blood check every reachable transition in your model.

**Experimental.** The public API can change. Commit `package.lock` with your application and run its tests when updating Heme. The [migration notes](docs/migration.md) cover changes since the prototype. This repository targets [Blood 0.0.30](https://github.com/anomalyco/blood/releases/tag/v0.0.30). The framework, its protocol test client and the verification models are Blood.

**Try the [six VS Code examples](docs/demo.md).** Run one server or all six together. US law, Japanese law, US patent claims and Japanese patent claims each have their own repository, executable and editor extension. Blood and Python examples demonstrate programming workflows. The [workflow study](docs/workflows.md) records what happened in real editor sessions.

## Build your first server

With Blood 0.0.30, Git and Clang 16 or newer installed, create a package and add the `heme` subdirectory from GitHub.

```sh
blood new greeting
cd greeting
blood pkg add https://github.com/Ameyanagi/heme-lsp.git \
  --name heme --branch main --path heme --caps Stdio
```

Replace `main.blood` with a hover provider.

```blood
namespace greeting

@derive(Copy)
priv struct Greeting {}

priv fn hover(mut _state: Greeting, ctx: heme.Context, at: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.Hover> {
    let .Some(line) = ctx.document.line(at.line) else { return .Empty }
    .Value(heme.Hover { text: "The Unicode scalar count is ${line.char_count()}." })
}

pub fn main() -> u8 needs { std.sys.Stdio } {
    let server = heme.Server.new(move Greeting {}, hover: .Some(hover))
    server.serve_stdio() ?? 1u8
}
```

```sh
blood check --frozen
blood build --frozen --release greeting.main -o greeting-lsp
```

Configure your editor to launch `greeting-lsp` over standard I/O. Hovering on a line reports its Unicode scalar count. The process waits for an LSP client. Keep stdout reserved for the protocol.

`hover: .Some(hover)` registers the function. Heme then tells the editor that hover is available. Add a field for each further feature.

## Test the handler without launching an editor

Save this sibling file as `main_tests.blood` and run `blood test --frozen`. The test client negotiates capabilities and feeds real messages through the same dispatcher that serves the editor.

```blood
namespace greeting

test "hover counts Unicode scalars after a change" {
    let server = heme.Server.new(move Greeting {}, hover: .Some(hover))
    let client = heme.TestClient.new(move server)?
    let uri = "untitled:sample"
    let at = client.open_at(uri, "greeting", "水🔬|unit")?
    let word = client.find(uri, "unit")?
    assert word.start == at
    client.change(uri, move [heme.TextEdit { range: word, new_text: "" }])?
    let result = client.hover(uri, at)?.get()?
    assert result.contents.value == "The Unicode scalar count is 2."
    client.shutdown()?
}
```

The test editor removes `|` before opening the document. It converts the caret and the matching word to the negotiated position encoding. Use `marker: "🔎"` as a fourth argument to `open_at` if the text already contains a pipe. `find` expects one literal match. To select the second occurrence, use `client.find_nth(uri, "unit", 1)?`.

Use `client.change` for sequential ranged edits or [`client.apply_edits`](docs/test-client.md#replace-two-occurrences-in-one-edit) for edits against one snapshot. Read `client.messages()` or `client.diagnostics(uri)` right after an operation. They hold only what **that operation** sent, so you can tell clearing the warnings from sending no update.

If your provider caches analysis, [separate the update rule from session state](docs/provider-design.md) and [compare an edited file with a clean open](docs/verify-provider.md#compare-edits-with-a-clean-open). `client.check_rebuild` checks the document text and compares a typed query on both servers. It reports the first differing byte and shows both answers.

To check the same behavior across several editor configurations, add the optional [verification package](docs/verify-provider.md) to your tests. It counts the inputs that met each requirement. You can also [describe an editing workflow as a table](docs/verify-provider.md#check-edits-over-time) and have Blood replay each reachable transition against your server.

## Try the included VS Code example

[Follow the screenshot walkthrough](docs/vscode.md) to see the diagnostic, hover, Quick Fix and Undo in VS Code.

From a checkout of **this repository**, build the Notes sample, install the example client dependencies, and launch a development window.

```sh
scripts/fetch.sh
blood build --release --frozen example.main -o notes-lsp
npm ci --prefix editors/vscode --ignore-scripts
code --extensionDevelopmentPath="$PWD/editors/vscode" "$PWD/example/sample.notes"
```

Hover over `TODO` on the second line. Run **Quick Fix** (`Ctrl+.` on Linux) and choose **Mark task as done**. The warning clears and one Undo restores it. See the [server](example/main.blood), [client](editors/vscode/extension.cjs) and [editor test](editors/vscode/test.cjs). The example activates on `.notes` files. The extension itself uses the VS Code JavaScript API.

## Add a provider

A provider receives your state, the current document, the request's inputs and a client for messages. Add completion to `main.blood`.

```blood
priv fn complete(mut _state: Greeting, ctx: heme.Context, _at: heme.Position, _why: heme.CompletionTrigger,
    mut client: heme.Client) -> heme.Answer<heme.CompletionList> {
    if ctx.document.text().is_empty() { return .Empty }
    client.log_message(.Info, "Offering a greeting")
    .Value(heme.CompletionList { items: [heme.CompletionItem { label: "hello" }] })
}
```

`Answer<T>` has three cases.

- `.Value(result)` sends a typed result.
- `.Empty` sends a successful null.
- `.Error { code: heme.REQUEST_FAILED, message: "Index is not ready" }` sends an application error.

A request without a registered provider gets `MethodNotFound`. Name the client `_client` when you have nothing to send. Messages leave in order before the response.

## Check the registration

`Server.new` quietly turns off an incomplete feature, such as trigger characters without a completion provider. `Server.checked` takes the same arguments and fails with a [`RegistrationError`](docs/registration.md) that names the field. Replace `main` with these two functions. A test can then start the same server.

```blood
priv fn greeting_server() -> heme.Server<Greeting> fails { heme.RegistrationError } {
    heme.Server.checked(move Greeting {}, hover: .Some(hover),
        completion: .Some(complete), completion_triggers: ["@"])?
}

pub fn main() -> u8 needs { std.sys.Stdio } {
    let .Ok(server) = try greeting_server() else { return 2 }
    server.serve_stdio() ?? 1u8
}
```

## Test different editors

Heme offers a feature when you registered it and the editor supports what it needs. `TestProfile` selects what the test editor supports. `.Minimal` has no optional capabilities, `.Standard` is the default and `.Modern` enables most of what Heme can use. Add this to `main_tests.blood`.

```blood
@derive(Copy, std.Json)
priv struct NoSettings { configuration: bool = false }

test "a modern editor without settings support gets completions" {
    let options = heme.TestOptions { profile: .Modern, encoding: .Utf8 }
    options.patch_capability_group(.Workspace, NoSettings {})?
    let client = heme.TestClient.with_options(move greeting_server()?, move options)?
    assert client.capabilities().completion.is_some()
    client.open("untitled:sample", "greeting", "@")?
    let list = client.completion("untitled:sample", .{ line: 0, character: 1 })?.get()?
    assert list.items[0].label == "hello"
    client.shutdown()?
}
```

The profiles describe groups of capabilities and do not imitate a particular editor. Options also set the locale, client identity, folders and initialization options. See [test profiles](docs/test-profiles.md) and the [typed examples](heme/testing/client_tests.blood).

## Report progress and stop early

This provider lists every line in the Outline. It reports progress if the request carries a progress token and stops if the editor cancels. Register it with `document_symbols: .Some(symbols)`.

```blood
priv fn symbols(mut _state: Greeting, ctx: heme.Context, mut client: heme.Client)
    -> heme.Answer<Vec<heme.DocumentSymbol>> {
    let token = client.work_done_token()
    if token is .Some(work) { let _ = try client.progress(work, "Reading lines") }
    let found: Vec<heme.DocumentSymbol> = []
    for i in 0..ctx.document.line_count() {
        if ctx.is_cancelled() { return .Empty }
        if i % 1000 == 0 { ctx.flush(mut client) }
        let .Some(line) = ctx.document.line(i) else { break }
        let .Some(range) = ctx.document.line_range(i, 0, line.len()) else { continue }
        if line.trim().is_empty() { continue }
        found.push(heme.DocumentSymbol { name: line.to_owned(), kind: .String, range, selection_range: range })
    }
    .Value(move found)
}
```

`ctx.flush` sends queued progress and messages while the callback keeps running. Heme ends the progress before the response. See [work-done progress](docs/client.md#work-done-progress) for percentages and work that outlives a request, and [partial results](docs/partial-results.md) to show matches during a search.

Flushing and cancellation take effect under the optional `heme_concurrent` runner. `Server.serve_stdio` reads the next message only after a callback returns, so messages wait for the return and a cancellation arrives too late. Add the runner next to `heme`, using the same revision for both.

```sh
blood pkg add https://github.com/Ameyanagi/heme-lsp.git \
  --name heme_concurrent --branch main --path runner --caps Stdio,Scheduler,Tty
```

```blood
pub fn main() -> u8 {
    let .Ok(server) = try greeting_server() else { return 2 }
    provide { std.sys.Host, std.tasks.PoolTasks } {
        heme_concurrent.serve_stdio(mut server, heme_concurrent.Options {}) ?? 1u8
    }
}
```

After a cancellation the editor gets its error at once and Heme discards whatever the callback returns.

**Both `serve_stdio` entry points run one service callback at a time.** If a slow hover, completion, outline, navigation or highlighting request would hold up typing, use [parallel reads](docs/parallel.md) or [indexed reads](docs/indexed-reads.md). Build one server with `Server.checked_with_reads` or `Server.checked_with_snapshot` for both `TestClient` and the concurrent runner. Workers read immutable snapshots while the service thread applies edits in order.

To embed a server in another process, [supply a byte stream](docs/transports.md) to `heme_concurrent.serve_transport`. The optional `heme_concurrent.net` package [serves TCP and Unix-domain sockets](docs/transports.md#serve-a-socket) the same way. The same queue limits, cancellation and shutdown rules apply.

Long callbacks should check `ctx.is_cancelled()` or `workspace.is_cancelled()` regularly. A callback that ignores its flag can still delay shutdown. If a full input queue makes no progress for 30 seconds, the concurrent runner signals one blocking callback to stop. Tune `input_stall_ms` for slower workloads. See [limits, shutdown and slow clients](docs/architecture.md#scheduling-boundary).

The same handler works in `TestClient` on both the native engine and the VM. There `is_cancelled()` is always false and flushed messages stay buffered until the callback returns. A test that sets a `heme.Cancellation` itself needs the native engine.

## Find a feature

Register callbacks on [`Handlers<S>`](heme/features/handlers.blood), where `S` is your state. Each connection owns one value of `S`.

| To do this | Use | Guide |
| --- | --- | --- |
| Publish warnings as text changes | `analyze`, `removed` | [Notes example](example/main.blood) |
| Display source text in hover or completion help | `Hover.code`, `markdown_code`, `escape_markdown` | [Markdown and code examples](docs/markdown.md) |
| Update an incremental parser from the editor's edits | `did_open`, `did_change`, `removed` | [Document events](docs/document-events.md) |
| Merge results from several analyzers | `DiagnosticSet` | [Diagnostic ownership](docs/diagnostic-set.md) |
| Answer requests for diagnostics | `pull` | [Pull diagnostics](docs/pull.md) |
| Offer Quick Fixes | `code_actions` | [Quick Fixes](docs/actions.md) and [actions that run commands](docs/command-actions.md) |
| Mark AI-generated actions or link to help | `CodeAction.with_tag`, `code_action_documentation` | [Tags](docs/actions.md#mark-generated-actions) and [help entries](docs/actions.md#add-help-for-a-kind-of-action) |
| Complete text | `completion` | [Completion items and snippets](docs/completion.md) |
| Compute details, edits or commands on demand | `resolve_completion`, `resolve_code_action` | [Lazy resolution](docs/resolution.md) |
| Show inline suggestions | `inline_completion` | [Inline completion](docs/inline-and-ranges.md) |
| Rename and format | `rename`, `formatting` and related fields | [Editing](docs/editing.md) and [multi-range formatting](docs/inline-and-ranges.md#multi-range-formatting) |
| Edit files that are not open | `Workspace.closed_document`, `WorkspaceEdit.add_closed` | [Closed files](docs/closed-files.md) |
| Convert a POSIX or Windows path to or from a file URI | `heme.file_uri`, `heme.file_path` | [File URIs](docs/file-uris.md) |
| Create, rename or delete files in an edit | `WorkspaceEdit` | [File operations](docs/resource-edits.md) |
| Describe changes or ask before applying them | `ChangeAnnotation` | [Change annotations](docs/change-annotations.md) |
| Insert interactive snippets or inspect workspace edit support | `SnippetTextEdit`, `Workspace.workspace_edit_support` | [Snippet text edits](docs/snippet-edits.md) |
| Navigate, outline and fold | `definition`, `references`, `document_symbols`, `structure` | [Navigation and structure](docs/structure.md) |
| Show the first matches of a slow search early | `Client.stream`, `Client.stream_hierarchy`, `partial_batch_size` | [Partial results](docs/partial-results.md) |
| Color tokens and show inlay hints or debugger values | `semantic` | [Semantic features](docs/semantic.md) |
| Show links, lenses, signatures and colors | `assists` | [Assists](docs/assists.md) |
| Let a command wait for a prompt or edit acknowledgement | `project.execute_command_roundtrip` | [Editor round trips](docs/roundtrips.md) |
| Gate requests, trace notifications and count eventual replies | `requests`, `observer` | [Request hooks and observers](docs/request-hooks.md) |
| Handle saves, commands, workspace symbols and file events | `project` | [Workspace providers](docs/project.md) |
| Request file change notifications | `client.register_watched_files`, `project.did_change_watched_files` | [Watched files](docs/watched-files.md) |
| Turn providers on and off during a session | `dynamic_providers`, `client.register_provider`, `client.unregister_provider` | [Dynamic registration](docs/dynamic-registration.md) |
| Serve read-only generated documents | `project.text_document_content` | [Virtual documents](docs/virtual-documents.md) |
| Follow notebook cells | `notebooks` | [Notebooks](docs/notebooks.md) and [testing](docs/testing-notebooks.md) |
| Read settings, prompt the user or send the editor a request | `heme.Client`, `response` | [Client requests](docs/client.md) |
| Run hovers, completions, outlines, navigation and semantic queries on workers | `Server.checked_with_reads`, `serve_registered` | [Parallel reads](docs/parallel.md) |
| Use a shared analysis index on workers | `Server.checked_with_snapshot`, `serve_snapshot` | [Indexed reads](docs/indexed-reads.md) |
| Limit the wait for a specific reply | `client.set_timeout`, `reply.timed_out` | [Editor timeouts](docs/editor-timeouts.md) |
| Check after a pause in typing | `client.set_alarm`, `alarm` | [Background work](docs/background-work.md) |
| Tell an idle server about news from another thread | `execution.post`, `host_event`, `serve_execution` | [Background work](docs/background-work.md#serve-with-your-own-execution) |
| Advertise progress per provider | `work_done_progress` | [Work-done progress](docs/work-done.md) |
| Check options at startup or clean up at shutdown | `initialize`, `shutdown` | [Lifecycle](docs/lifecycle.md) |
| Add your own methods | `custom` | [Custom methods](docs/custom.md) |

## Work with documents

- Set `Handlers.language_ids` to the exact modes the server handles, for example `["uslaw"]`. An empty list accepts all modes. An excluded document stays outside the workspace even if a client sends it. Match the editor's language ID so unsaved documents work without a filename.
- Use `ctx.offset_at(point)` or `ctx.line_prefix(point)` for the byte offset or text before the caret. A token's `range.contains(point)` excludes its end. For navigation just after a name, try `range.touches(point)`.
- Use [`ctx.caret(point)`](docs/provider-design.md#find-a-token-at-the-caret) to find a token with your own character rule. It gives you the text and its editor range together. For a selection, `doc.slice(range)` borrows the text and `doc.byte_range(range)` returns the two byte offsets.
- Convert byte offsets with `doc.range(start, end)` or `doc.line_range(line, start, end)`. For nearby tokens, [reuse a position cursor](docs/provider-design.md#convert-token-coordinates). Its `offset_at` and `byte_range` methods convert editor coordinates back to bytes.
- Use `ctx.workspace.documents.get(uri)` to read another open file. Heme stores open documents only and never reads a path from an editor URI.
- In `analyze`, publish an empty list after a repair to clear old warnings. `ctx.previous` holds the last readable snapshot if one exists. `ctx.document.changes_since(old)` finds the affected lines. Rebuild from the current snapshot on open or after a lost change.
- In `removed`, drop cached analysis for both `.Closed` and `.Invalidated`.
- [Diagnostics](heme/features/diagnostics.blood) can carry tags, related locations, documentation links and typed data. Heme omits those the editor does not support. Check `client.diagnostic_support()` before computing costly ones. Use `client.publish_unversioned(uri, move diagnostics)` for files that are not open.

A JSON body may take up to 16 MiB including escaped text. See [oversized frame handling](docs/architecture.md#connection-and-messages). If your host supplies complete JSON bodies, call `server.handle(body)?`, send its outputs in order and watch `server.exit_code()`.

## Protocol coverage

The wire tests exercise all 95 distinct method names in the [LSP 3.18 model](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/metaModel/metaModel.json). Two methods, `$/cancelRequest` and `$/progress`, work in both directions.

- [67 incoming methods](verification/tower_conformance_tests.blood) follow the [Tower LSP Server 0.23.0](https://docs.rs/tower-lsp-server/0.23.0/tower_lsp_server/trait.LanguageServer.html) inventory. These tests send requests and notifications through Heme, check the selected callbacks and inspect the results.
- [Eight further incoming methods](verification/lsp_incoming_tests.blood) include inline completion, multi-range formatting, virtual documents, cancellation, progress, tracing and exit.
- The editor-facing suite checks [requests](verification/server_to_client_requests_tests.blood) and [notifications](verification/server_to_client_notifications_tests.blood) for [22 outgoing methods](verification/server_to_client_inventory_tests.blood).

The [coverage report](docs/protocol-coverage.md) measures successful conversations. Some optional fields and capability combinations remain unsupported.

By default, Heme serializes service callbacks. The concurrent runner can read, cancel and write while a handler is busy. For expensive read-only queries such as semantic highlighting, [parallel reads](docs/parallel.md) and [indexed reads](docs/indexed-reads.md) let later edits proceed while workers answer from immutable snapshots. See [how to run a provider](docs/architecture.md#choose-how-to-run-a-provider) to choose a callback and driver.

## Verify a change

```sh
scripts/fetch.sh
blood check
blood test
blood lint
scripts/verify.sh
```

Run `scripts/verify.sh models` to [check the finite models and editor capabilities](docs/verification.md#measure-model-coverage). Both commands write `dist/model-coverage.json` and `dist/capability-coverage.json` with hit counts for each required behavior. The [wire report](docs/protocol-coverage.md) in `dist/protocol-coverage.json` records the evidence for each method and direction. Run `scripts/check-protocol.sh` to compare the inventory and the examples in `dist/protocol-samples.json` with the pinned LSP 3.18 model. This checks messages and replies in both directions, registration options and [partial results](docs/protocol-coverage.md#inspect-partial-results).

For a one-off check, `scripts/verify.sh --temporary-store` keeps the reports and [removes its temporary compiler store](docs/verification.md#temporary-build-storage) when it exits.

To see which regressions the suite catches, run `scripts/verify.sh mutations`. The [mutation report](docs/verification.md#check-that-a-test-catches-a-regression) pairs each deliberate source change with its passing and failing test runs.

Read the [workflow study](docs/workflows.md) before designing editor interactions. See the [architecture](docs/architecture.md), [verification guide](docs/verification.md) and [contributor instructions](AGENTS.md) for invariants, model bounds, sanitizer and mutation checks, clean consumers, editor tests, benchmarks and CI.

## License

You may use the original code under either the [MIT License](LICENSE-MIT) or the [Apache License, Version 2.0](LICENSE-APACHE), at your option. The SPDX expression is `MIT OR Apache-2.0`. Third-party components retain their own licenses. See [third-party notices](THIRD-PARTY-NOTICES.md).

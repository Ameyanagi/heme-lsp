# Heme

[![Heme checks](https://github.com/Ameyanagi/heme-lsp/actions/workflows/ci.yml/badge.svg)](https://github.com/Ameyanagi/heme-lsp/actions/workflows/ci.yml)

Build a Language Server Protocol server in Blood. Write a handler against a document, return a typed answer, and let Heme handle editor messages, Unicode positions, incremental edits and connection state. The library treats a programming language, a patent claim and a statute as text with a URI. Your service decides what that text means.

**Experimental.** The public API can change. Commit `package.lock` with your application and run its tests when updating Heme. This repository targets [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26). The framework, its protocol test client and the verification models are Blood.

**Try the [six VS Code examples](docs/demo.md).** Run one server or all six together. US law, Japanese law, US patent claims and Japanese patent claims each have their own repository, executable and editor extension. Blood and Python examples demonstrate programming workflows. The [workflow study](docs/workflows.md) records what happened in real editor sessions.

## Build your first server

With Blood 0.0.26, Git and Clang 16 or newer installed, create a package and add the `heme` subdirectory from GitHub.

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
    .Value(heme.Hover { text: "This line contains ${line.char_count()} Unicode scalars." })
}

pub fn main() -> u8 needs { std.sys.Stdio } {
    let handlers = heme.Handlers<Greeting> { hover: .Some(hover) }
    let server = heme.Server.new(move Greeting {}, move handlers)
    server.serve_stdio() ?? 1u8
}
```

```sh
blood check --frozen
blood build --frozen --release greeting.main -o greeting-lsp
```

Configure your editor to launch `greeting-lsp` over standard I/O. Hovering on a line reports its Unicode scalar count. The process waits for an LSP client. Keep stdout reserved for the protocol.

## Test the handler without launching an editor

Save this sibling file as `main_tests.blood` and run `blood test --frozen`. The test client negotiates capabilities and feeds real messages through the same dispatcher that serves the editor.

```blood
namespace greeting

test "hover counts Unicode scalars after a change" {
    let handlers = heme.Handlers<Greeting> { hover: .Some(hover) }
    let server = heme.Server.new(move Greeting {}, move handlers)
    let client = heme.TestClient.new(move server)?
    let uri = "untitled:sample"
    client.open(uri, "greeting", "Hello")?
    client.replace(uri, "水🔬")?
    let point = heme.Position { line: 0, character: 1 }
    let result = client.hover(uri, point)?.get()?
    assert result.contents.value == "This line contains 2 Unicode scalars."
    client.shutdown()?
}
```

Use `client.change` for sequential ranged edits. Inspect `client.messages()` or `client.diagnostics(uri)` immediately after an operation. They contain the side effects of **that operation**, so you can distinguish clearing the warnings from sending no update. With `TestClient.with_options` you can exercise a different position encoding, locale, client identity, root, workspace folders or initialization options. `TestOptions.set_capabilities` replaces the whole capability set for testing minimal editors. See the [typed examples](heme/testing/client_tests.blood).

## Try the included VS Code example

From a checkout of **this repository**, build the Notes sample, install the example client dependencies, and launch a development window.

```sh
scripts/fetch.sh
blood build --release --frozen example.main -o notes-lsp
npm ci --prefix editors/vscode --ignore-scripts
code --extensionDevelopmentPath="$PWD/editors/vscode" "$PWD/example/sample.notes"
```

Hover over `TODO` on the second line. Run **Quick Fix** (`Ctrl+.` on Linux) and choose **Mark task as done**. The warning clears and one Undo restores it. See the [server](example/main.blood), [client](editors/vscode/extension.cjs) and [editor test](editors/vscode/test.cjs). The example activates on `.notes` files. The extension itself uses the VS Code JavaScript API.

## Add providers

Register named functions on [`Handlers<S>`](heme/features/handlers.blood). Each connection owns a service value of type `S`. Use owned data in that value and borrow the current document or any other open document during a callback.

Every handler except `initialize` takes a [`mut client: heme.Client`](docs/client.md) last. Use it to log, report progress or send the editor a request from any provider. Messages leave in order before the response.

| Handler | What your service receives or returns |
| --- | --- |
| `initialized` | A workspace with client capabilities, initialization options and folders, plus a client for messages |
| `analyze` | A committed snapshot on open or change. Publish diagnostics including an empty list after a repair |
| `removed` | URI, removal reason, remaining workspace and client. Drop cached analysis and refresh related files |
| `hover` | Plain text with optional Markdown and a highlight range |
| `definition` and `references` | Locations in the current or another document. References receive the include-declaration flag |
| `document_symbols` | Names, ranges and optional child symbols for Outline. Heme flattens the result when required |
| `code_actions` | A caret or selected range, optional kind filters and diagnostic hints. Return [versioned fixes](docs/actions.md) for the user to choose |
| `completion` | Trigger information and a completion list. A text edit can replace the exact prefix under the cursor |
| `prepare_rename` and `rename` | Select the name and propose [checked edits](docs/editing.md) across open documents |
| `formatting`, `range_formatting`, `on_type_formatting` | Format a whole document, a selection or the area around a typed character |
| `pull` | [Pull diagnostics](docs/pull.md) for one document or a workspace, including unchanged reports and partial results |
| `resolve_completion` | A selected item with typed data. Return its [deferred detail, documentation or extra edits](docs/resolution.md) |
| `resolve_code_action` | A selected action with typed data. Return its [deferred edit](docs/resolution.md#defer-an-actions-edit) |

Register [custom requests and notifications](docs/custom.md) on the same handler table. Their parameter and result types can use Blood’s `std.Json` derive.

The return type `Answer<T>` separates a value, an empty result and an application error. An unregistered request gets `MethodNotFound`. A missing answer from a registered provider is a successful null.

- Set `Handlers.language_ids` to the exact modes the server handles, for example `["uslaw"]`. An empty list accepts all modes. An excluded document stays outside the workspace even if a client sends it. Match the editor's language ID so unsaved documents work without a filename.
- Use `ctx.offset_at(point)` or `ctx.line_prefix(point)` to reuse the editor caret's byte offset. Outside a callback the same operations are available on `Document`. A token's `range.contains(point)` excludes its end. For navigation just after a name, try `range.touches(point)` if no token contains the point.
- Convert byte offsets with `doc.range(start, end)`. For a single line, `doc.line_range(line, start, end)` accepts byte columns. For ordered tokens, reuse `let cursor = doc.positions()` and call `cursor.range(start, end)`.
- During analysis, `ctx.previous` borrows the last readable snapshot when one exists. Use `ctx.document.changes_since(old)` for the affected lines. Rebuild from the current snapshot on open or after a lost change.
- Use `doc.location(range)` for an owned definition or reference. Use `ctx.workspace.documents.get(uri)` to consult another open file. The framework does not read paths from editor URIs.
- Set `Handlers.server_info` to a `ServerInfo` with a name and optional version. Read `ctx.workspace.settings.client_info` and `locale` for editor metadata.
- Add `RelatedInformation` to a [diagnostic](heme/features/diagnostics.blood) to link to another location. Heme only sends tags, related locations and documentation links the client supports. Call `client.diagnostic_support()` before constructing costly related locations. `diagnostic.set_data(value)` attaches typed data for supporting editors. For application-managed files outside the open overlay, use `client.publish_unversioned(uri, move diagnostics)`.
- Use `server.handle(body)?` to test unframed requests in memory. Send its outputs in order and observe `server.exit_code()`. An embedding application can name `heme.ProtocolError` directly.
- When upgrading an earlier revision, add a final `mut _client: heme.Client` parameter to each request provider and resolver, including grouped ones and inline closures.
- For the former two-constructor API, switch to `Server.new(move state, move handlers)`. Register `removed` for both `.Closed` and `.Invalidated`. Severity is now `.Error`, `.Warning`, `.Information` or `.Hint`.

## Cancel long requests

`serve_stdio` handles one message at a time, so a cancellation arrives too late to matter. The optional `heme_concurrent` package keeps reading while a callback runs. Add it next to `heme`, using the same revision for both.

```sh
blood pkg add https://github.com/Ameyanagi/heme-lsp.git \
  --name heme_concurrent --branch main --path runner --caps Stdio,Scheduler,Tty
```

```text
pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let server = heme.Server.new(move Greeting {}, move handlers)
        heme_concurrent.serve_stdio(mut server, heme_concurrent.Options {}) ?? 1u8
    }
}
```

Poll the flag between units of work and return anything. The editor has already received the cancellation error.

```text
for section in sections {
    if ctx.is_cancelled() { return .Empty }
    inspect(section)
}
```

Callbacks still run one at a time, in order, on the calling thread. A callback that never polls cannot be interrupted. It delays later messages and shutdown until it returns. Blood 0.0.26 refuses to run atomics on its test VM, so test a provider that polls with the native engine. See [limits, shutdown and slow clients](docs/architecture.md#scheduling-boundary).

Heme implements a subset of [LSP 3.18](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/). Both runners process one callback at a time. Under the standard runner a long handler also delays reading later input. The current document store represents open documents only. The limit is 16 MiB per JSON body including escaped text. See [oversized frame handling](docs/architecture.md#connection-and-messages).

## Verify a change

```sh
scripts/fetch.sh
blood check
blood test
blood lint
scripts/verify.sh
```

See the [architecture](docs/architecture.md), [verification guide](docs/verification.md) and [contributor instructions](AGENTS.md) for invariants, model bounds, sanitizer and mutation checks, clean consumers, editor tests, benchmarks and CI.

## License

You may use the original code under either the [MIT License](LICENSE-MIT) or the [Apache License, Version 2.0](LICENSE-APACHE), at your option. The SPDX expression is `MIT OR Apache-2.0`. Third-party components retain their own licenses. See [third-party notices](THIRD-PARTY-NOTICES.md).

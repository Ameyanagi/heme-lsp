# Heme

A small framework for writing Language Server Protocol servers in Blood.
The library lives in `heme/`. The separate `example/` package implements a
language for project notes. It highlights each `TODO` and explains it on hover.

## Try it

Run these commands from the workspace root with Blood 0.0.26 and Clang 16+.

```sh
blood pkg fetch --frozen
blood check
blood test
blood lint
blood build example.main -o notes-lsp
```

The executable reads LSP messages on stdin. An editor should start it as
a child process. For the included VS Code example, install the client
dependencies and start an Extension Development Host.

```sh
npm ci --prefix editors/vscode
code --extensionDevelopmentPath="$PWD/editors/vscode" "$PWD/example/sample.notes"
```

Hover over `TODO` on line 2. Remove it to clear the warning. The example
extension only activates on `.notes` files. Rebuild the executable and
reload the development window after changing the Blood source.

To run the VS Code integration test in an isolated profile, use the
following command. On a headless Linux system, prefix the command with
`xvfb-run -a`.

```sh
code --user-data-dir="$(mktemp -d)" --disable-extensions \
  --extensionDevelopmentPath="$PWD/editors/vscode" \
  --extensionTestsPath="$PWD/editors/vscode/test.cjs"
```

## Write a service

Start with the [Notes example](example/main.blood). Its package declares
`Dep { name: "heme" }` because both packages belong to this workspace.
Register named functions in `heme.Handlers<S>` and create a server using
`heme.Server.with_handlers(move state, move handlers)`. Only enabled query
providers are advertised. The application owns the state and can store an
index, configuration or other owned data in it.

The server negotiates UTF-8, UTF-16 or UTF-32 positions. Use
`doc.line(number)`, `doc.offset_at(position)` and `doc.position_at(byte)` to
convert positions. The session applies edits in order and exposes only the
committed document. The original `Server.new` constructor accepts a
`LanguageService` with UTF-16 positions and full-document synchronization.

Call `server.serve_stdio()?` from an entry point with standard I/O access.
Keep stdout exclusive to the protocol. Other transports can call
`server.handle(body)?` for each unframed message, send the returned payloads
in order and honor `server.exit_code()`.

See [architecture](docs/architecture.md) for the connection model and
[verification](docs/verification.md) for the tests, benchmarks and release process.

## Scope

This synchronous Blood framework supports incremental document synchronization,
plain-text hover, definition, references and push diagnostics. The
[stdio transport](heme/wire/framing.blood) accepts CRLF headers up to 8 KiB
and payloads up to 16 MiB. Invalid framing terminates the connection.

Heme uses Blood's [jsonrpc](https://github.com/anomalyco/blood/tree/v0.0.26/pkg/jsonrpc)
for JSON-RPC 2.0. The example runs independently of the Blood compiler and
its built-in language server. Node.js is only needed for the VS Code client.

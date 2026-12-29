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

Start with [the example](example/main.blood). Its package declares
`Dep { name: "heme" }` because both packages belong to this workspace.
Create a type for your language and implement [LanguageService](heme/lib.blood).

- `analyze` receives the newest document on open and change. Call
  `client.publish_diagnostics(doc, move diagnostics)` to replace the previous
  warnings and errors. An empty vector clears them.
- `hover` receives the current document and a zero-based position. Return
  `.Some(text)` for a plain-text tooltip or `.None` for no tooltip. Use
  `heme.utf16_len(prefix)` to convert a line prefix to a UTF-16 column.
- Construct a server with `heme.Server.new(move MyService {})`. Call
  `server.serve_stdio()?` from an entry point with standard I/O access.
  Keep stdout exclusive to the protocol.

The [server](heme/session/server.blood) owns the service and the open documents.
It ignores stale versions, clears diagnostics on close, and handles the
initialize, initialized, shutdown and exit sequence. With another transport,
call `server.handle(body)?` once per unframed JSON-RPC message. Send the
returned payloads in order and honor `server.exit_code()`.

## Scope

This is a synchronous prototype. It supports full-document synchronization,
plain-text hover and push diagnostics. Incremental edits, completion, rename,
request cancellation and middleware are outside this version. The
[stdio transport](heme/wire/framing.blood) accepts CRLF headers up to 8 KiB
and payloads up to 16 MiB. Invalid framing terminates the connection.

Heme uses Blood's [jsonrpc](https://github.com/anomalyco/blood/tree/v0.0.26/pkg/jsonrpc)
for JSON-RPC 2.0. The example server runs independently of the Blood compiler
and its built-in language server. Node.js is only needed to develop the
VS Code client.

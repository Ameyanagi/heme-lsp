# Migrate a prototype server

Heme now builds and tests with [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28). Installing a new default compiler leaves existing project pins in place. To migrate a server, run `blood toolchain install 0.0.28` and `blood toolchain use 0.0.28` at its root. Check `blood --version` in that directory before regenerating the lock file.

After changing Heme’s `rev` in `package.blood`, refresh the lock file before fetching. Fetching with the old lock can report that the commit pin exceeds the package edge.

```sh
blood pkg lock
blood pkg fetch --frozen
blood check --all-errors
```

Review the lock file diff and use the section for your starting revision. Run `blood test` once the server builds.

## From `5007a17`

Providers keep their function signatures. Check these points when updating a server or its tests.

| If your code uses | What to check |
| --- | --- |
| A whole `ClientFeatures` literal in a test | Assert the individual flags your provider needs, such as `client.support().reads.definition_links`. Equality includes the negotiated symbol kinds, which are private. Use `reads.symbol_kind(.Struct)` to check how the editor will see a kind. |
| Hand-built file URIs | Use [`heme.file_uri`](file-uris.md) for a path. A bare `%` in a file operation now fails with `EditError.InvalidUri`. A literal `#` starts a fragment. See the [rename example](resource-edits.md). |
| `Reads` stored by value | Remove `@derive(Copy)` from a struct that holds this table. Use `reads.clone()` for a second owner. See [reusing a table](#reuse-a-read-provider-table). |
| `serve_registered` | The worker factory and the server must provide the same methods. A mismatch fails with `ReadsError.Empty` before the transport starts, even for two nonempty tables. In a custom host call `require_matching_reads(reads)`. |
| A loop over prepared text edits | If you enable [snippet edits](snippet-edits.md), check `edit.has_snippets()` and handle `change.snippets` alongside `edits` and `annotated`. The test editor cannot expand placeholders. |

## From `cb17d6c`

For a server based on [`cb17d6c`](https://github.com/Ameyanagi/heme-lsp/tree/cb17d6ca482dddbe6fd755289e4db646bbf4c0e1) or a nearby revision, also update the provider and test signatures below.

| Prototype | Now |
| --- | --- |
| `initialize` ends with `mut reply: heme.InitializeReply` | Add `mut _client: heme.Client` after `mut reply`. See [startup messages](lifecycle.md) |
| Request providers end with their inputs | Add a final `mut _client: heme.Client`, also on inline closures |
| `definition` returns `Answer<Vec<Location>>` | Return `Answer<GotoResult>` and wrap the list in `.Locations` |
| `references` takes a `Position` and a `bool` | Take one `heme.ReferenceParams` with `position` and `include_declaration` |
| `client.references(uri, point, true)` in a test | `client.references(uri, position: point, include_declaration: true)` |
| `client.definition(uri, point)` in a test yields a list | Use `client.definition(uri, point)?.get()?.locations()` for a list of jump targets |
| `Diagnostic { code: .Some("E01"), ... }` | Use `.Some(.Text("E01"))` for a string or `.Some(.Integer(7))` for a number. Use `d.has_code("E01")` or `d.has_numeric_code(7)` on a diagnostic or a `ReportedDiagnostic`. |
| A `code_actions` handler assumes edit support | Check `ctx.supports_action_edits()` for versioned edits. Editors that accept literals can also receive commands and [opted-in local fixes](actions.md#offer-a-local-fix-without-version-support). |
| `resolve_code_action` returns `Answer<WorkspaceEdit>` | Return `Answer<ActionResolution>` and wrap the edit in `.Edit`. See [below](#update-the-action-resolver) |
| A `match` lists every `DeferredField` | Handle `.ActionCommand` or add a `_` case |
| `capabilities().symbols` contains a boolean | Test `.is_some()` for availability and read the optional `label` from `DocumentSymbolProvider`. See [symbol options](symbols.md) |
| `FormattingOptions` could be copied implicitly | Most callbacks still borrow the options. Use `options.clone()` to put the same options into two owned `RangesFormattingParams`. See [custom formatting options](editing.md) |
| `capabilities().notebooks` compares `selector[0].notebook` with a string | Compare with `.Some(.Type("lab"))`. The field also holds [notebook filters](notebooks.md#select-by-scheme-pattern-or-cell-language). |
| `AssistHandlers.resolve_document_link` returns `Answer<str>` | Return `Answer<DocumentLinkResolution>` with `.Value(heme.DocumentLinkResolution.target(uri))` or `.Value(heme.DocumentLinkResolution.with_tooltip(uri, tooltip))` |
| Your tests expect the default editor to require a rename range | The standard test profile now supports the editor's default rename behavior. Call `selection_range()` to check whether Heme supplied an explicit range. |
| A `match` lists every `EditError` | Handle `InvalidAnnotation`, `ConfirmationUnsupported`, `DocumentOpen`, `InvalidText` and the file operation errors or add a `_` case |

`analyze`, `initialized` and `removed` keep their signatures. If Blood 0.0.28 reports `UseUninit` on a later read of `ctx`, check for a captured variable declared inside a branch. [Moving the declaration before the branch](compiler-compatibility.md) fixed this in a minimal handler.

## Update the providers

The prototype versions looked like this.

```text
priv fn definition(mut state: Index, ctx: heme.Context, at: heme.Position)
    -> heme.Answer<Vec<heme.Location>>

priv fn references(mut state: Index, ctx: heme.Context, at: heme.Position, include: bool)
    -> heme.Answer<Vec<heme.Location>>
```

Change them as follows.

```blood
namespace migrated

@derive(Copy)
priv struct Index {}

priv fn definition(mut _state: Index, ctx: heme.Context, at: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.GotoResult> {
    let .Some(range) = ctx.document.line_range(at.line, 0, 1) else { return .Empty }
    .Value(.Locations([ctx.document.location(range)]))
}

priv fn references(mut _state: Index, ctx: heme.Context, params: heme.ReferenceParams, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.Location>> {
    if !params.include_declaration { return .Value([]) }
    let .Some(range) = ctx.document.line_range(params.position.line, 0, 1) else { return .Empty }
    .Value([ctx.document.location(range)])
}

priv fn index_server() -> heme.Server<Index> fails { heme.RegistrationError } {
    heme.Server.checked(move Index {}, definition: .Some(definition), references: .Some(references))?
}
```

### Update the action resolver

The resolver can now supply a command too, so its result names what it returns.

```text
priv fn finish(mut state: Index, ctx: heme.Context, action: heme.DeferredAction, mut client: heme.Client)
    -> heme.Answer<heme.WorkspaceEdit>        // now heme.Answer<heme.ActionResolution>

.Value(ctx.document.edit(range, "x"))         // now .Value(.Edit(ctx.document.edit(range, "x")))
```

The Standard and Modern test profiles now advertise command resolution as well as edit resolution. Offers made with `CodeAction.deferred` and `deferred_for` need no change. They still promise an edit. [Deferred commands](resolution.md#defer-an-actions-edit-or-command) are optional.

Update the calls in your tests too.

```blood
namespace migrated

test "navigation works after the migration" {
    let client = heme.TestClient.new(move index_server()?)?
    let uri = "untitled:sample"
    let point = heme.Position { line: 0, character: 0 }
    client.open(uri, "example", "Hello")?
    let targets = client.definition(uri, point)?.get()?.locations()
    assert targets.len() == 1 && targets[0].uri == uri
    assert client.references(uri, position: point, include_declaration: true)?.get()?.len() == 1
    client.shutdown()?
}
```

The `.get()?` above requires an answer. Test `.is_none()` if no definition is expected. `.locations()` consumes the result and returns each link’s selection range. To check the original shape, match `.Location`, `.Locations` or `.Links`. To use a binding across several assertions, write `let .Locations(targets) = client.definition(uri, point)?.get()? else { assert false; return }`. A binding made in an `assert` lasts only for that expression.

## Review annotated workspace edits

Existing `add` calls still work. When reading a `PreparedEdit`, handle `change.annotated` as well as `change.edits`. An annotated edit no longer qualifies for `is_text_only()`. Decoding rejects missing or unknown annotation definitions. Known annotations on file operations now decode.

The `Modern` test profile advertises [change annotations](change-annotations.md). Use `editor.apply_reviewed(move edit, |note: heme.ChangeAnnotation| -> bool { ... })?` to test confirmation and rejection. Ordinary `apply` refuses a change requiring approval. Check `ctx.workspace.annotation_support().can_confirm(.Rename)` before offering a rename that depends on confirmation.

## Check completion lists

If your completion resolver only adds detail or documentation, keep
`item.set_data(key)`. For an import and documentation, use
`item.resolve_with(key, .{ additional_edits: true, documentation: true })`.
Also declare `command: true` if the resolver supplies a command. Returning
an undeclared edit or command on resolve can now produce `-32603`.

Each call replaces the one before it. `set_data` withdraws the promises of
an earlier `resolve_with`, and `resolve_with(key, .{})` offers a complete
item without data. If you set `item.defers` directly, call `resolve_with`
instead. Promises without data now reject the list in every editor.

Use `item.defers` inside the resolver to see which properties Heme needs
on this call. An editor can require the command in the original list and
ask for the import later. See [migrating from set_data](resolution.md#migrate-from-set_data)
for the fallback rules.

Providers can keep returning full items. Heme now [shares repeated item fields](completion.md) with editors that accept list defaults. The `Modern` profile advertises these capabilities. Tests that inspect the raw response may now find `itemDefaults` and `applyKind`. `TestClient` applies them before handing you each item.

## Reuse a read provider table

`Reads` and `SnapshotReads<I>` hold the [worker callbacks](parallel.md#choosing-a-provider). Both tables follow `Handlers` and move on assignment. Borrowing is unchanged. If you need two owners, use `let second = first.clone()` or call the named factory twice. The worker entry points already take this factory.

## Optional changes

- `heme.Server.new(move state, hover: .Some(hover))` is a shorter way to write the constructor. Passing a `Handlers` value still works.
- [`Server.checked`](registration.md) reports incomplete registrations that `Server.new` turns off.
- `Server.serve_stdio` behaves as before. The separate `heme_concurrent` package adds [live progress and cancellation](../README.md#report-progress-and-stop-early) and [optional parallel reads](parallel.md).
- If you use `register_reads` or `serve_parallel`, both still work. To share validation between tests and the parallel runner, pass the same named `reads` function to `Server.checked_with_reads` and `heme_concurrent.serve_registered`. See [one server for both hosts](parallel.md#write-a-read-provider).
- A host with its own socket `Transport` can use `heme_concurrent.net.Socket` instead. The package also sends large replies faster when an editor connects standard I/O through sockets. See [serving a socket](transports.md#serve-a-socket).
- Tests keep working with the default editor. Select a [test profile](test-profiles.md) to try a smaller or larger set of capabilities.

## Older revisions

Before the prototype above, Heme had two constructors. Use `Server.new(move state, move handlers)` for both. Register `removed` for `.Closed` and `.Invalidated`. Diagnostic severity is now `.Error`, `.Warning`, `.Information` or `.Hint`.

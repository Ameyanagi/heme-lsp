# Share a provider index with parallel reads

Use `Server.checked_with_snapshot` for a [read provider](parallel.md#choosing-a-provider) that depends on an
analysis index. The service thread chooses the index at the request's turn,
after all preceding edits. A later edit can update the service while a worker
still reads the earlier index. Two requests for the same revision—even for
different methods—can share it.

For a read that only needs the current document, use [ordinary parallel reads](parallel.md).
Keep a callback that changes the service or talks to the editor in `Handlers`.

## Cross-file hover, definition and references

Each line of the example document names an open file. Hovering over a line
shows the line count in that file, jumping to definition follows the link,
and finding references lists every open document that points to it. The lookup
here is deliberately cheap so the example can focus on when to share and
replace the index.

```blood
namespace catalog

struct Counts {
    lines: Map<str, u64> = Map.new<str, u64>()
    first_lines: Map<str, heme.Range> = Map.new<str, heme.Range>()
    links: Map<str, (str, heme.Range)> = Map.new<str, (str, heme.Range)>()
}

struct State {
    index: Counts = Counts {}
    revision: u64 = 0
    bytes: u64 = 0
}

fn entry_bytes(index: Counts, uri: str) -> u64 {
    if !index.lines.contains(uri) { return 0 }
    let entry = 128 + uri.len()
    let bytes = 2 * entry
    if index.links.lookup(uri) is .Some(link) { bytes += entry + link.0.len() }
    bytes
}

fn remember(mut s: State, ctx: heme.Context, mut _client: heme.Client) {
    let uri = ctx.document.uri().to_owned()
    s.bytes -= entry_bytes(s.index, uri)
    s.index.lines.insert(uri.clone(), ctx.document.line_count())
    if ctx.document.line(0) is .Some(first) &&
        ctx.document.line_range(0, 0, first.len()) is .Some(span) {
        s.index.first_lines.insert(uri.clone(), span)
        if first.starts_with("file:///") {
            s.index.links.insert(uri.clone(), (first.to_owned(), span))
        } else {
            let _ = s.index.links.remove(uri)
        }
    }
    s.bytes += entry_bytes(s.index, uri)
    s.revision += 1
}

fn forget(mut s: State, _workspace: heme.Workspace, uri: str, _reason: heme.Removal, mut _client: heme.Client) {
    s.bytes -= entry_bytes(s.index, uri)
    if s.index.lines.remove(uri).is_some() {
        let _ = s.index.first_lines.remove(uri)
        let _ = s.index.links.remove(uri)
        s.revision += 1
    }
}

fn lookup(counts: Counts, ctx: heme.ReadContext, at: heme.Position) -> heme.Answer<heme.Hover> {
    let .Some(uri) = ctx.document.line(at.line) else { return .Empty }
    let .Some(lines) = counts.lines.lookup(uri) else { return .Empty }
    .Value(heme.Hover { text: "$lines lines" })
}

fn jump(counts: Counts, ctx: heme.ReadContext, at: heme.Position) -> heme.Answer<heme.GotoResult> {
    let .Some(uri) = ctx.document.line(at.line) else { return .Empty }
    let .Some(target) = counts.first_lines.lookup(uri) else { return .Empty }
    let origin = ctx.document.line_range(at.line, 0, uri.len())
    .Value(.Links([heme.LocationLink {
        origin_selection_range: origin
        target_uri: uri.to_owned()
        target_range: target
        target_selection_range: target
    }]))
}

fn find_refs(counts: Counts, ctx: heme.ReadContext, params: heme.ReferenceParams)
    -> heme.Answer<Vec<heme.Location>> {
    let .Some(target) = ctx.document.line(params.position.line) else { return .Value([]) }
    let found: Vec<heme.Location> = []
    if params.include_declaration {
        if counts.first_lines.lookup(target) is .Some(span) {
            found.push(heme.Location { uri: target.to_owned(), range: span })
        }
    }
    let sources = counts.links.keys_view()
    let targets = counts.links.values_view()
    for i in 0..sources.len() {
        if targets[i].0 == target {
            found.push(heme.Location { uri: sources[i].clone(), range: targets[i].1 })
        }
    }
    .Value(move found)
}

impl heme.ReadSnapshot<Counts> for State {
    fn snapshot_key(s: Self, _doc: heme.Document, _workspace: heme.Workspace) -> Option<heme.SnapshotKey> {
        .Some(heme.SnapshotKey { revision: s.revision, bytes: s.bytes })
    }

    fn build_snapshot(s: Self, _doc: heme.Document, _workspace: heme.Workspace) -> Option<Counts> {
        .Some(s.index.clone())
    }

    fn with_snapshot(s: Self, _doc: heme.Document, _workspace: heme.Workspace, visit: |Counts| -> ()) {
        visit(s.index)
    }

    fn reads() -> heme.SnapshotReads<Counts> {
        heme.SnapshotReads {
            hover: .Some(lookup)
            definition: .Some(jump)
            references: .Some(find_refs)
        }
    }
}

fn server() -> heme.Server<State> fails { heme.RegistrationError } {
    heme.Server.checked_with_snapshot(move State {}, analyze: .Some(remember), removed: .Some(forget))?
}

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let app = try { server()? } catch {
            heme.RegistrationError { message, .. } => { std.sys.Stdio.eprintln(message); return 1 },
        }
        heme_concurrent.serve_snapshot(mut app, heme_concurrent.ParallelOptions {}) ?? 1u8
    }
}
```

The service updates the index on **every** accepted text change. Heme calls
`snapshot_key` on the service thread. It may call it again after a request
hook or while waiting for space, so keep it cheap and free of side effects.
`build_snapshot` creates a shared copy on a cache miss. Check `workspace.is_cancelled()` between expensive steps and return `.None` if asked to stop. Returning
`.None` from either method gives the editor an empty array for [color requests](assists.md#offer-colors-and-replacements)
and `null` for the other reads. The worker only borrows the
index and the document. Poll `ctx.is_cancelled()` during long operations.

The same server works in [TestClient](test-client.md) and on the Blood VM.
For synchronous calls, `with_snapshot` can lend the index directly. Visit
at most once. Its default implementation calls `build_snapshot`.

```blood
namespace catalog

test "an edit to the referenced document changes hover, definition and references" {
    let app = server()?
    app.require_snapshot_reads()?
    let caps = r#"{"textDocument":{"definition":{"linkSupport":true}}}"#
    let editor = heme.TestClient.with_options(move app, capabilities_json: .Some(caps))?
    let uri = "file:///links"
    let target = "file:///chapter"
    let at = heme.Position { line: 0, character: 0 }
    editor.open(uri, "links", target)?
    let linked = 3 * (128 + uri.len()) + target.len()
    assert editor.state().bytes == linked
    assert editor.hover(uri, at)?.is_none()
    assert editor.definition(uri, at)?.is_none()
    editor.open(target, "text", "one\ntwo")?
    assert editor.hover(uri, at)?.get()?.contents.value == "2 lines"
    let jump = editor.definition(uri, at)?.get()?
    assert jump is .Links(items) && items.len() == 1 && items[0].target_uri == target &&
        items[0].target_range.end.character == 3
    assert editor.references(uri, position: at)?.get()?.len() == 1
    assert editor.references(uri, position: at, include_declaration: true)?.get()?.len() == 2
    editor.replace(target, "chapter one\ntwo\nthree")?
    assert editor.hover(uri, at)?.get()?.contents.value == "3 lines"
    let moved = editor.definition(uri, at)?.get()?
    assert moved is .Links(items) && items[0].target_range.end.character == 11
    editor.close(target)?
    assert editor.hover(uri, at)?.is_none()
    assert editor.definition(uri, at)?.is_none()
    assert editor.state().bytes == linked
    let long = "file:///chapter/".repeat(128)
    editor.replace(uri, long)?
    assert editor.state().bytes == 3 * (128 + uri.len()) + long.len()
    editor.replace(uri, "plain text")?
    assert editor.state().bytes == 2 * (128 + uri.len())
    editor.close(uri)?
    assert editor.state().bytes == 0
    editor.shutdown()?
}
```

## Supported providers and validation boundary

`SnapshotReads<I>` accepts the same [read providers](parallel.md#choosing-a-provider)
as `Reads`. Each callback receives the borrowed snapshot `I` before
`ReadContext` and its method parameters. For [completion](completion.md#run-on-a-worker),
Heme releases the inline snapshot borrow before invoking an eager resolver.
The resolver can then safely update the service.

For [call and type hierarchies](structure.md#follow-a-hierarchy-across-files), look up the
symbol at the caret in `prepare_call_hierarchy` or `prepare_type_hierarchy`. A follow-up
can arrive after an edit. Attach a key with `item.set_snapshot_data(ctx.document, key)`
for a local symbol, or include your index revision in `item.set_data(key)` for an
external symbol. Check the key in both follow-up handlers before reading the index.

Because workers never copy `Documents`, Heme checks `origin_selection_range`,
highlights, document symbols and any location targeting `ctx.document` against
`ctx.document`'s exact scalar boundaries. Targets in other URIs are checked
for non-blank URIs, valid range bounds and `target_range` containing
`target_selection_range`, matching closed-file targets in `Handlers`. Derive
stored target ranges from `Document` helpers during `analyze` and drop entries
in `removed` on both `.Closed` and `.Invalidated`.

## Choose a key

The pair `(scope, revision)` must always mean the same contents within a
connection. A connection owns its own cache.

- **One document.** Use `heme.SnapshotKey.for_document(doc, bytes)` for an
  index that depends only on the current document. This uses Heme's internal
  revision, which changes across a close and reopen at the same editor version.
  A third argument selects the scope. Give different files distinct scopes to
  retain an idle index for each.
- **Several inputs.** Use a revision that changes whenever any input to
  the index changes. Include dependencies, settings and project changes if
  they affect answers. The example keeps one workspace index in scope zero.
  An editor version alone cannot distinguish every lifetime of a document.

## Bound the retained data

`bytes` is the provider's estimate of the index, including memory it owns.
The example allows 128 bytes and a URI copy for each of two map entries.
A link adds a third entry, a third URI copy and the target text. Replacing
the first line updates the estimate even when the number of files stays
the same. Measure your own representation. Heme enforces the reported cost
and has no way to measure an arbitrary provider's heap.

`ParallelOptions.reads.snapshot_bytes` covers both documents and indexes.
Active readers pin their revisions. A cancelled worker keeps its pin until
it returns. One oversized document and index may run alone. The table holds
at most `workers + waiting` indexes, even at zero estimated bytes. When space
is needed, Heme evicts idle entries in order of least recent use. A new key
in the same scope replaces the previous idle entry. If a request hook changes
the key and the new index no longer fits, the service answers inline without
calling the hook again.

## Choose a host

Use `serve_snapshot` for stdio or `serve_transport_snapshot` with a
[custom transport](transports.md). Both require a prepared, unstarted server.
The index type must satisfy `std.Portable + std.Shareable` on a threaded host.
Supply a single `ReadSnapshot` implementation with a stable set of providers.
Registration checks the same [options and conflicts](registration.md) as
ordinary reads. Use one worker policy per server.

For direct queue control, create `heme.SnapshotExecution.new<Counts>(limits, reads)`
and borrow `execution()` for transport operations. Run the service with
`run(mut app)` and start `execution().read_workers()` calls to
`run_reads<State, Counts>()`. After all roles return, call
`heme.SnapshotExecution.close(move host)`. `snapshot_load()` reports active and
idle index counts and bytes. `execution().read_load()` reports document usage.

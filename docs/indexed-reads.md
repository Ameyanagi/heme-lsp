# Share a provider index with parallel reads

Use `Server.checked_with_snapshot` for an expensive hover or outline that depends on
an analysis index. The service thread chooses the index at the request's turn,
after all preceding edits. A later edit can update the service while a worker
still reads the earlier index. Two requests for the same revision can share it.

For a read that only needs the current document, use [ordinary parallel reads](parallel.md).
Keep a callback that changes the service or talks to the editor in `Handlers`.

## A hover that refers to another file

Each line of the example document names an open file. Hovering over a line
shows the line count in that file. The lookup here is deliberately cheap so
the example can focus on when to share and replace the index.

```blood
namespace catalog

struct Counts { lines: Map<str, u64> = Map.new<str, u64>() }

struct State {
    index: Counts = Counts {}
    revision: u64 = 0
    bytes: u64 = 0
}

fn remember(mut s: State, ctx: heme.Context, mut _client: heme.Client) {
    let uri = ctx.document.uri().to_owned()
    if !s.index.lines.contains(uri) { s.bytes += uri.len() + 128 }
    s.index.lines.insert(move uri, ctx.document.line_count())
    s.revision += 1
}

fn forget(mut s: State, _workspace: heme.Workspace, uri: str, _reason: heme.Removal, mut _client: heme.Client) {
    if s.index.lines.remove(uri).is_some() {
        s.bytes -= uri.len() + 128
        s.revision += 1
    }
}

fn lookup(counts: Counts, ctx: heme.ReadContext, at: heme.Position) -> heme.Answer<heme.Hover> {
    let .Some(uri) = ctx.document.line(at.line) else { return .Empty }
    let .Some(lines) = counts.lines.lookup(uri) else { return .Empty }
    .Value(heme.Hover { text: "$lines lines" })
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

    fn reads() -> heme.SnapshotReads<Counts> { heme.SnapshotReads { hover: .Some(lookup) } }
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
`.None` from either method answers `null`. The worker only borrows the
index and the document. Poll `ctx.is_cancelled()` during long operations.

The same server works in [TestClient](test-client.md) and on the Blood VM.
For synchronous calls, `with_snapshot` can lend the index directly. Visit
at most once. Its default implementation calls `build_snapshot`.

```blood
namespace catalog

test "an edit to the referenced document changes hover in the original one" {
    let app = server()?
    app.require_snapshot_reads()?
    let editor = heme.TestClient.new(move app)?
    let uri = "file:///links"
    let target = "file:///chapter"
    let at = heme.Position { line: 0, character: 0 }
    editor.open(uri, "links", target)?
    assert editor.hover(uri, at)?.is_none()
    editor.open(target, "text", "one\ntwo")?
    assert editor.hover(uri, at)?.get()?.contents.value == "2 lines"
    editor.replace(target, "one\ntwo\nthree")?
    assert editor.hover(uri, at)?.get()?.contents.value == "3 lines"
    editor.close(target)?
    assert editor.hover(uri, at)?.is_none()
    editor.shutdown()?
}
```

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
The example allows 128 bytes per map entry plus the URI. Measure your own
representation. Heme can enforce the reported cost but cannot measure an
arbitrary provider's heap.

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

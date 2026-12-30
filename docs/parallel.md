# Parallel reads

By default every callback runs on one thread, in arrival order. A slow hover then delays the next edit. `heme_concurrent.serve_parallel` moves hovers and document symbols to a fixed number of worker threads. Edits and all other callbacks keep running one at a time on the calling thread.

Use it when an answer needs only the text of one document and can take more than a few milliseconds. For fast providers `heme_concurrent.serve_stdio` is simpler and just as quick.

## Write a read provider

```blood
namespace outline

@derive(Copy)
struct State {}

fn hover(ctx: heme.ReadContext, at: heme.Position) -> heme.Answer<heme.Hover> {
    for number in 0..ctx.document.line_count() {
        if ctx.is_cancelled() { return .Empty }
        // Examine one line.
    }
    let .Some(before) = ctx.document.line_prefix(at) else { return .Empty }
    .Value(heme.Hover { text: "${before.char_count()} characters before the cursor" })
}

fn reads() -> heme.Reads { heme.Reads { hover: .Some(hover) } }

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let server = heme.Server.new(move State {}, move heme.Handlers<State> {})
        heme_concurrent.serve_parallel(mut server, reads, heme_concurrent.ParallelOptions {}) ?? 1u8
    }
}
```

The package needs the same `heme_concurrent` dependency and capabilities as an application using `heme_concurrent.serve_stdio`.

A `ReadContext` holds one immutable document and a cancellation flag. It has no service state, no other documents and no `Client`, so a read cannot race with an edit, publish diagnostics or report progress. Register a provider that needs any of these in `Handlers`.

Pass the named function `reads` itself. Blood does not let a record of function values cross threads, so each worker calls `reads` once to get its own. It must return the same providers every time. If a worker's record lacks a provider, the request gets an internal error.

`serve_parallel` checks the setup before it reads any input:

| `heme.ReadsError` | Cause |
| --- | --- |
| `Empty` | `reads` returned no providers. |
| `Duplicate { method }` | `Handlers` already has a provider for this method. Heme never picks one silently. |
| `AlreadyRegistered` | The server already has reads. `serve_parallel` registers them itself. |
| `Started` | The server has already been initialized. |

Reads and handlers can serve different methods of one server. Heme advertises both in the same way, and validates requests and results with the same code.

## Test without threads

`Server.register_reads` adds the same providers to any server. Every host other than `serve_parallel` runs them inline and in order, so an ordinary portable test works:

```blood
test "hover counts the characters before the cursor" {
    let server = heme.Server.new(move State {}, move heme.Handlers<State> {})
    server.register_reads(reads)?
    let editor = heme.TestClient.new(move server)?
    editor.open("untitled:a", "text", "hello")?
    let hover = editor.hover("untitled:a", heme.Position { line: 0, character: 2 })?
    assert hover.is_some()
}
```

If `main` and the tests share a function that builds the server, leave `register_reads` out of it.

## What the editor sees

- **Revision.** A read answers for the document as it was when the request's turn came. Every earlier edit is included and no later one. An edit does not cancel older reads. The editor decides whether to cancel them.
- **Order.** Replies may arrive in any order. `shutdown` and `exit` still wait for the replies to all earlier reads.
- **Cancellation.** A cancelled read is answered with `-32800` at once, whether it is queued, waiting or running. Its late result is dropped, and its id can be used again immediately.

## Limits

`ParallelOptions.base` has the same options as `serve_stdio`. `ParallelOptions.reads` is a `heme.ReadLimits`:

| Field | Default | Meaning |
| --- | --- | --- |
| `workers` | 4 | Reads computed at once, from 1 to 64. More than the number of processors rarely helps. |
| `waiting` | 64 | Reads waiting for a worker. |
| `snapshot_bytes` | 64 MiB | Text and line indexes copied for waiting and running reads. |

Reads of the same revision share one copy, which is freed after the last of them. An idle server holds none. A read with a larger document than the budget runs only when no other snapshot is held.

A read that finds no room waits on the service thread, and everything behind it waits too. That keeps documents in order. The bounded input queue then fills and the transport stops reading. Nothing is dropped. A `shutdown` or `exit` that finds the queue full still starts the grace period. If another message is waiting ahead of it for space, `ParallelOptions.base.input_stall_ms` applies first: after 30 seconds without a completed message or read, the oldest running read fails with `-32803`. See [input stalls](architecture.md#scheduling-boundary). No read starts while the output queue is full, but each running one may still add its reply, so output can exceed its limit by one reply per worker.

## Providers that ignore cancellation

Blood cannot stop a running thread. A provider that does not poll `ctx.is_cancelled()` has these effects:

- The editor still gets its `-32800` at once, but the worker and the snapshot stay occupied until the provider returns.
- Once every worker is occupied, new reads wait. Once the waiting places are full too, edits wait as well. If input then stays blocked, one read fails per `input_stall_ms`, which lets the edits behind it through.
- After `shutdown`, `exit` or a disconnect, all requests Heme has accepted are settled within `grace_ms` of the last completed one. The process still cannot exit until every provider returns. One that never returns keeps it alive.

## Not included

Only hover and document symbols can run in parallel. Diagnostics, queries across documents and handlers with state stay on the service thread.

Parallel outlines follow the editor’s preferences for nesting, symbol kinds and deprecation tags. The worker sends one answer. Use `Handlers.document_symbols` for [partial batches or a provider label](symbols.md).

## Other hosts

A custom transport can create `heme.Execution.with_reads(limits, reads)`, call `register_reads` on the server and run `run_reads(reads)` on `read_workers()` threads next to the roles described in the [architecture](architecture.md#scheduling-boundary). Without those threads, reads never get a reply. `Execution.read_load()` reports the current load.

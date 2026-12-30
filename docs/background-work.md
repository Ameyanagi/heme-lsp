# Debounce checks and wake an idle server

A callback normally runs because the editor sent something. These two optional handlers run without a message from the editor.

| Handler | Runs when | Started by |
| --- | --- | --- |
| `alarm` | A time you chose has passed | `client.set_alarm(key, ms)` in any callback |
| `host_event` | Your application has news | `execution.post(name, value)` on any thread |

Both run on the service thread with your state, the workspace and a client, like every other callback. They need no locks and never run at the same time as another callback. While an alarm or an event waits, edits and requests go on in order. Heme starts no thread for either.

## Check after a pause in typing

This server marks the words on a list. An edit sets an alarm instead of checking at once, and the next edit sets the same alarm again. The check therefore runs once, 300 ms after the last edit. The list comes from a thread of the application, which may need longer than the editor takes to open its first file.

```blood
namespace typos

@derive(std.Json)
struct WordList { revision: u64, words: Vec<str> }

struct Typos { list: WordList = WordList { revision: 0, words: [] } }

fn check_later(mut s: Typos, workspace: heme.Workspace, uri: str, mut client: heme.Client) {
    if !client.set_alarm(uri, 300) { check(mut s, workspace, uri, mut client) }
}

// The alarm knows only the file. Read the text as it is now.
fn check(mut s: Typos, workspace: heme.Workspace, uri: str, mut client: heme.Client) {
    let .Some(ctx) = workspace.context(uri) else { return }
    if ctx.has_pending_change() { return }
    let found: Vec<heme.Diagnostic> = []
    for n in 0..ctx.document.line_count() {
        let .Some(line) = ctx.document.line(n) else { break }
        for word in s.list.words {
            let .Ok(start) = try line.find(word) else { continue }
            let .Some(range) = ctx.document.line_range(n, start, start + word.len()) else { continue }
            found.push(heme.Diagnostic { range, message: "Is \"$word\" a typo?", severity: .Warning })
        }
    }
    client.publish_diagnostics(ctx.document, move found)
}

// Threads can finish in any order, so ignore a list that is older than ours.
fn receive(mut s: Typos, workspace: heme.Workspace, event: heme.HostEvent, mut client: heme.Client) {
    let .Ok(list) = try event.decode<WordList>() else { return }
    if list.revision <= s.list.revision { return }
    s.list = move list
    for uri in workspace.documents.uris() { check_later(mut s, workspace, uri, mut client) }
}

fn server() -> heme.Server<Typos> {
    heme.Server.new(move Typos {}, alarm: .Some(check), host_event: .Some(receive),
        analyze: .Some({ mut s, ctx, mut client => check_later(mut s, ctx.workspace, ctx.document.uri(), mut client) }))
}

// Stands for a file, a download or a large index. False if the session is over.
fn load_words(execution: heme.Execution) -> bool {
    (try execution.post("words", WordList { revision: 1, words: ["teh", "recieve"] })).is_ok()
}

fn serve() -> u8 needs { heme_concurrent.Transport, std.tasks.Tasks } {
    let execution = heme.Execution.new(heme.ExecutionLimits {})
    defer heme.Execution.close(move execution)
    let app = server()
    scope {
        let loader = fork { load_words(execution) }
        let code = heme_concurrent.serve_execution(execution, mut app, .{}) ?? 1u8
        let _ = loader.join_ok()
        code
    }
}

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let code: Option<u8> = try { provide { heme_concurrent.Transport.Stdio } { serve() } }
        code ?? 1u8
    }
}
```

`set_alarm` returns false if nothing would ever run the handler. Do the work at once in that case, as `check_later` does. The same server then also works with `Server.serve_stdio`, which has no clock.

A key names one alarm. Use the URI for work on one file and a fixed name for work on the whole project. There is no need to cancel anything on a close or after a lost change. `workspace.context` returns `None` and Heme has already cleared the diagnostics. Call `client.cancel_alarm(key)` when the work is no longer needed, for example because a save has just checked the file.

If a list arrives while the check waits, the wait starts again and one check covers both. A single check never mixes two lists, since nothing else runs during a callback.

## Test it without waiting

`editor.advance(ms)` lets time pass on a clock that belongs to the test. No other method moves it. `editor.post(name, value)` delivers an event. Both work on the native engine and the VM.

```blood
namespace typos

test "a file is checked once typing has paused" {
    let editor = heme.TestClient.new(server())?
    editor.post("words", WordList { revision: 1, words: ["teh"] })?
    editor.open("untitled:a", "text", "teh")?
    editor.advance(299)?
    editor.replace("untitled:a", "teh cat")?
    // The edit has started the wait again.
    editor.advance(299)?
    assert editor.messages().is_empty()
    editor.advance(1)?
    assert editor.diagnostics("untitled:a").get()?.diagnostics.len() == 1
    editor.shutdown()?
}

test "a newer list checks open files again and an older one does not" {
    let editor = heme.TestClient.new(server())?
    editor.open("untitled:a", "text", "I recieve")?
    editor.advance(300)?
    assert editor.diagnostics("untitled:a").get()?.diagnostics.is_empty()
    editor.post("words", WordList { revision: 2, words: ["recieve"] })?
    editor.advance(300)?
    let warning = editor.diagnostics("untitled:a").get()?.diagnostics[0].range
    assert warning == editor.find("untitled:a", "recieve")?
    editor.post("words", WordList { revision: 1, words: [] })?
    editor.advance(300)?
    assert editor.messages().is_empty()
    editor.shutdown()?
}
```

`advance` runs alarms and [reply limits](editor-timeouts.md) in the order of their times, including those that a callback sets on the way. Afterwards `messages()` holds everything they sent.

## Serve with your own execution

Only `post` needs this. Alarms work in every function of `heme_concurrent`, such as `serve_stdio`.

Create the `Execution` yourself, lend it to your threads and pass it to one of these functions of `heme_concurrent`. They serve the [`Transport`](transports.md) that you provide. For standard I/O that is `heme_concurrent.Transport.Stdio`, as in `main` above. Provide it before you start the threads, so that none is left waiting if it cannot be opened.

| Server | Execution | Function |
| --- | --- | --- |
| Without parallel reads | `heme.Execution.new` | `serve_execution` |
| [Parallel reads](parallel.md) | `heme.Execution.with_reads` | `serve_execution_registered` |
| [Shared index](indexed-reads.md) | `heme.SnapshotExecution.new` | `serve_execution_snapshot` |

With a shared index, post through `execution.execution()`. An execution serves one connection. When the function returns or fails, every later post fails with `Closed`. A thread that runs in a loop should stop then. Join your threads before you close the execution.

`post` never blocks and never runs the handler itself. It fails if the event was not queued.

| `PostError` | Meaning | What to do |
| --- | --- | --- |
| `Closed` | The session is over or has answered `shutdown` | Stop. No later post can succeed. |
| `Full` | Too many events wait | Try again later. Send the newest value instead of a series. |
| `InvalidName` | The name is empty or longer than 4096 bytes | Fix the call |
| `InvalidValue` | A serializer produced inconsistent lengths, invalid UTF-8 or invalid JSON | Check the custom `std.Json` writer |
| `TooLarge` | The encoded value is larger than 16 MiB | Send less, or post where to find it |

Heme checks the encoded size before allocating a large payload. It calls your serializer outside the queue lock, so another producer can take the last slot during encoding. Only a successful return means that the queue accepted your event.

At most 64 events wait, with up to `ExecutionLimits.bytes` in total. One larger event can still wait alone. Both are counted apart from messages, so a busy application never takes queue space from the editor.

If your host calls `Server.handle` itself, call `server.post(name, value)?` on the same thread and send the messages it returns. Such a host has no clock, so `set_alarm` returns false there.

## Order

- An event runs after every message that Heme had accepted before the post and before every later one. It sees the documents of exactly that moment. No event replaces or overtakes another. Reads that arrive after an event also wait for it during an analysis that called [`ctx.offer_reads()`](parallel.md#serve-reads-during-a-slow-analysis).
- Events posted before `initialized` wait for it. They hold up nothing meanwhile.
- Heme records the time when it accepts a message or event into the queue. Preparing an event on another thread or validating a read can take time. Neither reserves a place ahead of a deadline.
- An alarm starts to count when its callback returns, or on a flush. When its time comes, messages and events that arrived earlier run first and can still cancel the alarm or set it again.
- After one alarm has run, everything that waits goes before the next. A message therefore waits for at most one alarm, even if a slow callback has made many of them late.
- A due alarm runs even if a parallel read waits for a free worker. If it changes an index, that read uses the new one.
- Alarms do not hold up the reads of `ctx.offer_reads()`. Those only see the open text, which an alarm cannot change.
- Alarms with the same time run in the order they were set. A reply limit with the same time goes first.

## What the end of a session discards

Heme never delivers an event twice, and drops one only at the end of the session. No callback reports it.

| The session ends with | Events that still wait | Alarms |
| --- | --- | --- |
| `shutdown` | Those posted before it run first. The rest is dropped with the answer. | Dropped with the answer |
| `exit` or a closed connection | They run if the session reaches `initialized` and the [grace period](architecture.md#scheduling-boundary) allows it | None runs from then on |
| `Execution.abort` or a failed connection | Dropped | Dropped |

In each case, later posts fail with `Closed`. A `shutdown` that Heme refuses changes nothing.

If a value must not be lost, store it where your application finds it at the next start. If a check must finish before the server stops, run it in `Handlers.shutdown`.

## Limits

- **Keep callbacks short.** An alarm still runs on the service thread. In an expensive check, poll `ctx.has_pending_change()` and `workspace.is_cancelled()`. The first tells that the next message edits this file, whose `analyze` then sets the alarm again. `ctx.offer_reads()` returns false in both handlers, so reads wait until they return.
- **A pause has to come.** Someone who never stops typing never sees the check. If that matters, remember when the first unchecked edit came and check at once after a few seconds.
- **The service cannot hand work to a thread**, because its state cannot hold a channel. Your threads work from their own sources. To compute answers from the open text on other threads, use [parallel reads](parallel.md).
- A value travels as JSON, so its type needs `std.Json`. Post `true` for a bare signal.
- A connection can have 256 alarms. More return false.
- A server without `host_event` drops events silently.

See [how alarms and events are verified](background-verification.md).

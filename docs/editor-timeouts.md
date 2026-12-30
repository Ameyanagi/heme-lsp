# Limiting the wait for an editor reply

A request to the editor waits indefinitely by default. This suits `show_message_request`, where a person may take minutes to answer. Use `client.set_timeout` to limit the wait for an automatic reply such as `configuration`.

```blood
namespace greeting

priv struct Formatter { pending: Option<i64> = .None }

priv fn load_format(mut service: Formatter, _workspace: heme.Workspace, mut client: heme.Client) {
    let item = heme.ConfigurationItem { section: .Some("example.format") }
    let .Ok(id) = try client.configuration(move [move item]) else { return }
    let _ = client.set_timeout(id, 5000)
    service.pending = .Some(id)
}

priv fn receive_format(mut service: Formatter, _workspace: heme.Workspace,
    reply: heme.ClientResponse, mut client: heme.Client) {
    if service.pending != .Some(reply.id) { return }
    service.pending = .None
    if reply.timed_out() {
        client.log_message(.Warning, "The editor did not send its settings. Using the defaults")
        return
    }
    // Handle reply.error and the result as usual.
}
```

The limit is in milliseconds and belongs to one request. It works with every method that returns a request ID. `set_timeout` returns false if the ID is not pending. Zero counts as one millisecond. Calling it again replaces the limit and restarts the time.

Limits only expire on a clock under the concurrent runner, `heme_concurrent.serve_stdio`, or your own host built on `Execution.run`. `Server.serve_stdio` and `Server.handle` have no clock; they accept a limit without starting a timer. `TestClient` has a clock that only a test moves. Let limits expire in order with `editor.advance(ms)`, or expire one request with `editor.timeout(id)`.

## What happens

1. The time starts when the request has been handed to the writer. That is after `flush`, or after the callback returns.
2. A reply that arrives before the deadline is delivered normally, even if a slow callback delays it past the deadline.
3. Otherwise Heme retires the request ID, along with the token of a `create_work_done_progress` request. It sends `$/cancelRequest` if the editor has confirmed initialization. Then it calls `Handlers.response` once.
4. A reply that arrives later is ignored.

If the editor cancels the progress token of a `create_work_done_progress` request before replying, the request ends at once and its limit no longer applies. `Handlers.response` runs with code `-32800` and `timed_out()` is false.

The timed out reply has `reply.timed_out()` set and an error with code `-32803`. Check `timed_out()` and not the code, because an editor can send the same code itself.

After `shutdown`, `exit` or a disconnect, pending requests are discarded without a callback, whether or not they have a limit. A `shutdown` still waiting in the queue lets only the deadlines before its arrival run first. Each of those callbacks restarts the `grace_ms` period when it returns. A handler that sends a new limited request each time cannot postpone the shutdown, since the new deadline is later.

## Testing

Use `editor.timeout(id)?` on `heme.TestClient` to exercise `Handlers.response` without waiting on a wall clock. Put this test below the callbacks in a `*_tests.blood` file. It runs in both VM and native unit tests and calls the same timeout path as `Execution.run`.

```blood
@derive(std.Json)
priv struct Format { width: u32 }

test "a timed out formatter ignores the late settings" {
    let server = heme.Server.new(move Formatter {}, initialized: .Some(load_format), response: .Some(receive_format))
    let editor = heme.TestClient.with_options(move server, profile: .Modern)?
    let id = editor.messages()[0].id.get()?
    editor.timeout(id)?
    assert editor.messages()[0].method == "$/cancelRequest"
    let warning = editor.messages()[1].params<heme.WindowMessage>()?
    assert warning.level == .Warning && editor.state().pending.is_none()
    let late: Vec<Format> = [Format { width: 100 }]
    editor.respond(id, late)?
    assert editor.messages().is_empty()
    editor.shutdown()?
}
```

- `editor.advance(ms)` lets time pass and expires every limit that comes due, in the order of time and together with any [alarms](background-work.md). Use it to check that nothing happens too early.
- `editor.timeout(id)` only expires a pending request that already has a limit from `Client.set_timeout`. It fails with `TestError.Unexpected` if `id` is unknown, already answered/timed out/cancelled, has no timeout limit, or the server has exited.
- Messages emitted during the timeout (`$/cancelRequest` once initialized, followed by any logs, diagnostics or follow-up requests from `Handlers.response`) are collected in `editor.messages()` and `editor.diagnostics(...)` just like any other `TestClient` action.
- `TestClient` completes both `initialize` and `initialized` at construction, so a limited request sent during `initialize` is still pending afterwards and emits `$/cancelRequest` when timed out. See [client_replies_tests.blood](../heme/testing/client_replies_tests.blood) for coverage of misuse, late answers, cancellation, progress tokens and early phases.

## Precision

- Callbacks still run one at a time. A timeout waits for the running callback and for messages that arrived before the deadline. Messages that arrive after the deadline cannot delay it.
- A parallel read can wait for a worker or a document snapshot without stopping the timer. An earlier message still queued behind that read keeps its place, including a reply accepted before the deadline. If nothing older is left in the queue when a read starts to wait, a deadline that has already passed is handled at once.
- A reply arrives when Heme accepts it into the input queue. If that queue is full, a reply still waiting outside it can miss the deadline.
- If the editor stops reading and the output queue fills up, a callback waits for space there and so do timeouts. `Options.stall_ms` covers that case.
- A timeout does not undo work in the editor. An `apply_edit` may still be applied after its limit, so rely on `didChange` for the document text.

## Design

A separate limit per request lets a prompt stay open while an automatic request expires. The thread that runs callbacks keeps each deadline beside its pending call. While idle, it waits for input or for the earliest deadline, whichever comes first. This needs no timer thread, no polling and no new lock. A session has at most 64 pending requests, so finding the earliest deadline is a short scan.

Input carries its arrival time, and the queue and the deadlines are taken in time order. The [tests](../heme/execution/reply_limits_tests.blood) supply that time themselves. A Blood model lets the clock, editor and service act in any order and replays every step on the real queue and session. It also proves that a limited request settles if the clock and the service keep running, with no assumption about the editor. The same model finds the infinite wait for a request without a limit. A [threaded test](../runner/reply_timeout_tests.blood) covers the wake from idle on the real clock.

# Limiting the wait for an editor reply

A request to the editor waits indefinitely by default. This suits `show_message_request`, where a person may take minutes to answer. For a request the editor answers by itself, such as `configuration`, you can set a limit:

```blood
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

Limits need the concurrent runner, `heme_concurrent.serve_stdio`, or your own host built on `Execution.run`. `Server.serve_stdio`, `Server.handle` and `TestClient` have no clock. They accept a limit and never apply it.

## What happens

1. The time starts when the request has been handed to the writer. That is after `flush`, or after the callback returns.
2. A reply that arrives before the deadline is delivered normally, even if a slow callback delays it past the deadline.
3. Otherwise Heme retires the request ID, along with the token of a `create_work_done_progress` request. It sends `$/cancelRequest` if the editor has confirmed initialization. Then it calls `Handlers.response` once.
4. A reply that arrives later is ignored.

The timed out reply has `reply.timed_out()` set and an error with code `-32803`. Check `timed_out()` and not the code, because an editor can send the same code itself.

After `shutdown`, `exit` or a disconnect, pending requests are discarded without a callback, whether or not they have a limit.

## Precision

- Callbacks still run one at a time. A timeout waits for the running callback and for messages that arrived before the deadline. Messages that arrive after the deadline cannot delay it.
- A reply arrives when Heme accepts it into the input queue. If that queue is full, a reply still waiting outside it can miss the deadline.
- If the editor stops reading and the output queue fills up, a callback waits for space there and so do timeouts. `Options.stall_ms` covers that case.
- A timeout does not undo work in the editor. An `apply_edit` may still be applied after its limit, so rely on `didChange` for the document text.

## Design

The limit belongs to a request and not to `ExecutionLimits`, because a uniform limit would also dismiss questions to the user. The thread that runs callbacks keeps each deadline beside its pending call. While idle, it waits for input or for the earliest deadline, whichever comes first. This needs no timer thread, no polling and no new lock. A session has at most 64 pending requests, so finding the earliest deadline is a short scan.

Input carries its arrival time, and the queue and the deadlines are taken in time order. The [tests](../heme/execution/reply_limits_tests.blood) supply that time themselves. A Blood model lets the clock, editor and service act in any order and replays every step on the real queue and session. It also proves that a limited request settles if the clock and the service keep running, with no assumption about the editor. The same model finds the infinite wait for a request without a limit. A [threaded test](../runner/reply_timeout_tests.blood) covers the wake from idle on the real clock.

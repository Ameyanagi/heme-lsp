# Request hooks

`Handlers.requests` runs one check before, and one observer after, every registered request. Use it for a rule that would otherwise be repeated in each provider, such as refusing work until an index is ready, or for request metrics. Leave it out and nothing changes: Heme skips these callbacks.

```blood
fn wait_for_index(mut s: Service, _workspace: heme.Workspace, _request: heme.RequestInfo)
    -> Result<(), heme.RequestDecline> {
    if s.indexed { return .Ok(()) }
    .Err(heme.RequestDecline { message: "The index is still loading" })
}

fn count(mut s: Service, _workspace: heme.Workspace, _request: heme.RequestInfo, outcome: heme.RequestOutcome) {
    match outcome {
        .Answered => s.answered += 1,
        .HandedOff => s.handed_off += 1,
        .Failed(_) | .Declined(_) => s.failed += 1,
        .Cancelled => s.cancelled += 1,
    }
}

let handlers = heme.Handlers<Service> {
    hover: .Some(hover)
    requests: .{ before: .Some(wait_for_index), after: .Some(count) }
}
```

Either hook works alone. Both get your state, the current `Workspace` and `request.method`, the exact wire name. They get neither parameters nor a `Client`, so they cannot rewrite a request, change a response or send messages. The [consumer test](../tests/consumer/request_hooks_tests.blood) is a complete example.

## Before

Return `.Ok(())` to go on, or a `RequestDecline` to answer with an error instead. The default code is `RequestFailed` (`-32803`). `data` is optional. A declined provider never runs, and the request still gets exactly one response with its own ID.

`before` runs once the method is known to be registered but before Heme reads its parameters. An allowed request can therefore still fail with `-32602`, and a declined one gets your error even if its parameters are malformed.

## After

| `RequestOutcome` | Meaning |
| --- | --- |
| `Answered` | A result, including null. |
| `Failed { code }` | An error from the provider or from Heme's checks of the parameters, document or result. |
| `Declined { code }` | The error from `before`. |
| `HandedOff` | A worker owns this [parallel read](parallel.md) or a [command or extension](roundtrips.md) is waiting for the editor. |
| `Cancelled` | A read was cancelled or given up between `before` and the handoff, or the connection ended there. |

`HandedOff` counts a transfer of responsibility. Use `Handlers.observer.after_handoff` to count the final outcomes. A continuation runs later and does not enter `before` or `after` a second time.

`after` runs once for each request that reached `before`. It reports the response that dispatch built, not its delivery. Under a concurrent host, a cancellation can still replace that response with `-32800`. `workspace.is_cancelled()` tells you whether the callback has been asked to stop by then.

Both hooks run on the service thread. Only the provider runs between them, so a start time kept in your state belongs to the request that `after` reports. Hooks hold up later messages like any other callback, so keep them short.

## Parallel reads

A read registered with `Server.register_reads` runs inline on most hosts and ends as `Answered` or `Failed`. With `heme_concurrent.serve_parallel`:

- The hooks still run on the service thread. Workers never touch your state.
- `before` runs when the read has a place, before its document is copied. A read that waits for a place meets it once, however often Heme retries. If it is cancelled while it waits, neither hook runs.
- A read you would decline waits for a place as well.
- `after` gets `HandedOff` when the worker takes over. The worker's result and duration are not reported here, and its reply may already be on the wire. Do not count `HandedOff` as a success or use it to time the read. Use `Handlers.observer.after_handoff` below when you need the worker's final outcome on the service thread.

For [indexed reads](indexed-reads.md), Heme checks the key again after `before`. Changing the index can make the read too large to run beside the active workers. In that case it runs inline and `after` receives the result of the inline dispatch. Cancellation during index construction gives `after` a `Cancelled` outcome.

A read with invalid parameters or without an open document needs no worker. It ends as `Failed` or `Answered`.

## Observers, `$/logTrace` and notifications

Use `Handlers.observer` to record metrics or trace a request across providers. All five callbacks run on the service thread. Each gets the current workspace and a `mut trace: heme.Trace` handle. The handle exposes the negotiated level and can send `$/logTrace` notifications. It has no access to editor requests, progress tokens or diagnostics.

```blood
fn count_reply(mut s: Service, _w: heme.Workspace, req: heme.RequestInfo,
    outcome: heme.ReplyOutcome, mut trace: heme.Trace) {
    match outcome {
        .Answered => s.answered += 1,
        .Failed(_) => s.failed += 1,
        .Cancelled => s.cancelled += 1,
    }
    if trace.level() != .Off {
        let _ = try trace.log("finished ${req.method}", .Some("$outcome"))
    }
}

let handlers = heme.Handlers<Service> {
    observer: .{ after_handoff: .Some(count_reply) }
}
```

| Callback | When it runs |
| --- | --- |
| `before_request` | Before `requests.before`, on the same registered requests. |
| `after_request` | After `requests.after`, with the same dispatch outcome, including `HandedOff`. |
| `after_handoff` | Once a worker read or a chain of [editor requests](roundtrips.md) has its final answer. |
| `before_notification` | Just before a handled notification takes effect. |
| `after_notification` | After the notification's handlers, with the updated workspace. |

To count replies, count immediate outcomes in `after_request` and skip `HandedOff` there. Record those requests in `after_handoff`. Its `ReplyOutcome` is `Answered`, `Failed { code }` or `Cancelled`. For example, a command can ask for configuration, send an edit and receive two editor replies. Heme reports one dispatch and one final outcome for the command. If the user cancels, the observer sees cancellation even while the editor call is still pending. A late reply can run cleanup without another observation.

Workers can finish out of order. The callback sees the service's current workspace, which may have changed since the request started. Pending worker outcomes stay bounded by the read pool limits and drain before shutdown, exit or the end of input. If the transport aborts, the service may never see an outstanding outcome.

Notification observers cover text synchronization, `$/setTrace`, valid work-done cancellations and the optional, notebook or custom routes enabled for the connection. They observe dispatch, so a handler can still reject the parameters. Turning tracing on takes effect between the two `$/setTrace` callbacks. A notification never gets a response.

Check `trace.level()` before formatting an expensive message. `trace.log(message, verbose)` skips output at `.Off` and includes details only at `.Verbose`. Provider messages and traces share a batch limit of 256 messages and 16 MiB. Opening traces precede provider output. A worker can reply before an `after_request` trace. See the [installed consumer example](../tests/consumer/observe_tests.blood) for a refusal, a notification and a deferred reply.

## What hooks never see

- `initialize`, `shutdown`, replies from the editor, and (for `Handlers.requests`) notifications.
- Methods without a registered provider, or that the editor's capabilities or dynamic registration state disable. Unregistered requests always get `-32601`, whatever `before` would say.
- Messages refused earlier: wrong session phase, invalid ID or envelope, unreadable JSON or Unicode, or a message over the size limit.
- Requests cancelled while still in the queue, `$/cancelRequest`, malformed `window/workDoneProgress/cancel`, and stale progress cancellations dropped when a token is reused.

# Request hooks

`Handlers.requests` runs one check before, and one observer after, every registered request. Use it for a rule that would otherwise be repeated in each provider, such as refusing work until an index is ready, or for request metrics. Leave it out and nothing changes: Heme only tests two empty fields.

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

`HandedOff` counts a transfer of responsibility. Count final successes in the provider or continuation. A continuation runs later and does not enter `before` or `after` a second time.

`after` runs once for each request that reached `before`. It reports the response that dispatch built, not its delivery. Under a concurrent host, a cancellation can still replace that response with `-32800`. `workspace.is_cancelled()` tells you whether the callback has been asked to stop by then.

Both hooks run on the service thread. Only the provider runs between them, so a start time kept in your state belongs to the request that `after` reports. Hooks hold up later messages like any other callback, so keep them short.

## Parallel reads

A read registered with `Server.register_reads` runs inline on most hosts and ends as `Answered` or `Failed`. With `heme_concurrent.serve_parallel`:

- The hooks still run on the service thread. Workers never touch your state.
- `before` runs when the read has a place, before its document is copied. A read that waits for a place meets it once, however often Heme retries. If it is cancelled while it waits, neither hook runs.
- A read you would decline waits for a place as well.
- `after` gets `HandedOff` when the worker takes over. The worker's result and duration are not reported, and its reply may already be on the wire. Do not count `HandedOff` as a success or use it to time the read.

For [indexed reads](indexed-reads.md), Heme checks the key again after `before`. Changing the index can make the read too large to run beside the active workers. In that case it runs inline and `after` receives the result of the inline dispatch. Cancellation during index construction gives `after` a `Cancelled` outcome.

A read with invalid parameters or without an open document needs no worker. It ends as `Failed` or `Answered`.

## What hooks never see

- `initialize`, `shutdown`, notifications and replies from the editor.
- Methods without a registered provider, or that the editor's capabilities disable. These always get `-32601`, whatever `before` would say.
- Requests refused earlier: wrong session phase, invalid ID or envelope, unreadable JSON or Unicode, or a message over the size limit.
- Requests cancelled while still in the queue.

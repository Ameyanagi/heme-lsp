# Testing Cancellation and Progress

`TestClient` is synchronous, so a test cannot cancel a request while its callback runs. It can send a request that is already cancelled, attach progress tokens to any request, and press the cancel button of a progress display.

```blood
namespace finder_tests

priv struct Finder { stopped: u64 = 0, closed: Vec<heme.ProgressToken> = [] }

priv fn find_hover(mut state: Finder, ctx: heme.Context, _at: heme.Position, mut client: heme.Client)
    -> heme.Answer<heme.Hover> {
    if client.work_done_token() is .Some(token) { let _ = try client.progress(token, "Searching") }
    client.log_message(.Info, "Started")
    if ctx.is_cancelled() {
        state.stopped += 1
        return .Empty
    }
    .Value(heme.Hover { text: "Found" })
}

priv fn finder() -> heme.Server<Finder> {
    heme.Server.new(move Finder {}, move heme.Handlers<Finder> {
        hover: .Some(find_hover)
        initialized: .Some({ mut _state, _workspace, mut client =>
            let _ = try client.create_work_done_progress(.String("index"))
        })
        response: .Some({ mut _state, _workspace, reply, mut client =>
            if reply.progress_token is .Some(token) { let _ = try client.progress(token, "Indexing") }
        })
        work_done_progress_cancel: .Some({ mut state, _workspace, token, mut _client => state.closed.push(token.clone()) })
    })
}

test "a cancelled hover stops early and leaves the next one alone" {
    let c = heme.TestClient.new(finder())?
    c.open("untitled:a", "text", "a")?
    let start = heme.Position { line: 0, character: 0 }

    c.next_request(move heme.TestRequestOptions { cancelled: true, work_done_token: .Some(.String("hover")) })?
    let reply = try c.hover("untitled:a", start)
    assert reply is .Err(.Rejected { code, .. }) && code == heme.REQUEST_CANCELLED
    assert c.state().stopped == 1
    // Only the log message is left. Progress went away with the request.
    assert c.messages().len() == 1 && c.messages()[0].method == "window/logMessage"

    assert c.hover("untitled:a", start)?.is_some() && c.state().stopped == 1
    c.shutdown()?
}

test "the cancel button ends an open progress stream once" {
    let c = heme.TestClient.with_options(finder(), move heme.TestOptions { profile: .Modern })?
    let id = c.messages()[0].id.get()?
    c.respond_null(id)?
    assert c.messages().len() == 1 && c.messages()[0].method == "$$/progress"

    c.cancel_progress(.String("other"))?
    assert c.state().closed.is_empty() && c.messages().is_empty()
    c.cancel_progress(.String("index"))?
    assert c.state().closed == [.String("index")]
    assert c.messages().len() == 1 && c.messages()[0].method == "$$/progress"
    c.cancel_progress(.String("index"))?
    assert c.state().closed.len() == 1 && c.messages().is_empty()
    c.shutdown()?
}
```

The same code runs in the VM and natively.

## Options for one request

Call `next_request` before any method that sends a request, such as `hover`, `symbols`, `pull_diagnostics` or `request`.

| `TestRequestOptions` | Effect |
| --- | --- |
| `cancelled: true` | `ctx.is_cancelled()` is true from the start of the callback. The request fails with `TestError.Rejected` and `heme.REQUEST_CANCELLED`, whatever the callback returns. |
| `work_done_token` | Sent as `workDoneToken`. The callback reads it with `client.work_done_token()`. |
| `partial_result_token` | Sent as `partialResultToken`. The callback reads it with `client.partial_result_token()`. |

A cancelled request goes through the same cleanup as `Server.handle_cancellable`. Its work-done progress and partial results are dropped. Log messages, diagnostics, editor requests and progress on other tokens stay in `messages()`, in order.

After a request with a `partial_result_token`, `partial_results(token)` returns the parts that the server sent for it, as in `let pages: Vec<Vec<heme.Location>> = c.partial_results(.Integer(7))?`. It fails with `TestError.Unexpected` if a part has another type. See [a list sent in parts](partial-results.md).

Use a different token for each option. A server ignores a partial result token that equals the work-done token, and any token of a stream that is still open.

Each token on a standard provider request must be a string or a signed 32-bit integer. Omit a token to opt out. A declared token set to `null`, repeated in the object or outside the integer range produces `InvalidParams` before the provider runs. The integer `7` and string `"7"` can identify different streams. Tokens are checked even if the provider never sends progress.

Custom methods own their parameter schema. Heme makes well-formed tokens available to the callback and ignores malformed extensions. Initialization also tolerates a malformed work token. See the [progress models](progress-verification.md) for the checked interactions with server-created streams.

## Scope and errors

- Options apply to exactly one request. It uses them up even if it is rejected, or if a typed method finds a mistake before sending, such as a completion trigger the server never offered.
- Notifications, replies and `cancel_progress` leave the options for the next request.
- `next_request` fails if earlier options are still unused, and keeps those.
- `shutdown()` fails if options are left over, because the request they were meant for never happened. The options are then gone, and calling it again shuts down.
- If the parameters already contain a token that the options also set, even as null, the request fails with `TestError.Unexpected` and is not sent. The same goes for a token with parameters that are not an object.
- A raw `shutdown` request completes even when cancelled, as it does with a real editor.

## Cancelling a progress stream

`cancel_progress(token)` sends `window/workDoneProgress/cancel`. If the stream is open, Heme ends it and calls `Handlers.work_done_progress_cancel`. Otherwise nothing happens. It never cancels a request.

## Progress during initialization

Set `TestOptions.work_done_token` to let the initialize hook report progress. The handshake itself cannot be cancelled.

## Limits

The callback sees the same answer from `is_cancelled()` every time. To cancel in the middle of a callback, use `heme.Execution`, or `Server.handle_cancellable` with a `heme.Cancellation` that another thread sets. `ctx.is_progress_cancelled(token)` is always false in a `TestClient`.

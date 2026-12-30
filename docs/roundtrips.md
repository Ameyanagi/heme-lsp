# Wait for the editor in a command

An editor can send `didChange` before it answers `workspace/applyEdit`. A command that needs the answer must let Heme read the change. Return a `heme.RoundTrip` from `project.execute_command_roundtrip`. Heme continues dispatching messages and calls the next function when the editor answers. The function runs on the same service thread, with the **current** workspace.

Use `execute_command` when the answer is already known. Configure one of the two callbacks. Both use the same advertised `commands`, [dynamic registration](dynamic-registration.md) and parameter checks. For an extension, register a callback with `handlers.custom_roundtrip_request(method, handler)`. It receives `CustomParams` in place of `ExecuteCommandParams`.

## Keep an exact document identity

The following command asks whether to return a preview. The editor may change, close or reopen the document while the question is visible. Keep only its `SnapshotId` and check it when the user answers. This prevents a preview of a different document even when the new buffer has the same version.

Save this example as `preview_tests.blood` in the [greeting package](../README.md#build-your-first-server) and run `blood test --frozen -k 'preview answer'`.

```blood
namespace greeting

priv struct Previews {
    pending: Map<i64, heme.SnapshotId> = Map.new<i64, heme.SnapshotId>()
}

priv fn show_preview(mut s: Previews, workspace: heme.Workspace, reply: heme.ClientResponse,
    _data: heme.JsonValue, mut _client: heme.Client) -> heme.RoundTrip<Previews> {
    let .Some(key) = s.pending.remove(reply.id) else {
        return heme.RoundTrip.error(heme.REQUEST_FAILED, "No pending preview")
    }
    if workspace.is_cancelled() { return heme.RoundTrip.answer(.Empty) }
    if reply.error is .Some(error) { return heme.RoundTrip.error(error.code, error.message.clone()) }
    let .Ok(chosen) = try reply.selected_action() else {
        return heme.RoundTrip.error(heme.REQUEST_FAILED, "Invalid editor response")
    }
    if !(chosen is .Some(action) && action.title == "Preview") { return heme.RoundTrip.answer(.Empty) }
    let .Some(doc) = workspace.documents.lookup(key) else {
        return heme.RoundTrip.error(heme.CONTENT_MODIFIED, "The document changed")
    }
    heme.RoundTrip.value(doc.line(0) ?? "")
}

priv fn ask_preview(mut s: Previews, workspace: heme.Workspace, params: heme.ExecuteCommandParams,
    mut client: heme.Client) -> heme.RoundTrip<Previews> {
    let .Some(uri) = params.argument<str>(0) ?? .None else {
        return heme.RoundTrip.error(heme.INVALID_PARAMS, "Expected a document URI")
    }
    let .Some(doc) = workspace.documents.get(uri) else { return heme.RoundTrip.answer(.Empty) }
    let buttons: Vec<heme.MessageActionItem> = [heme.MessageActionItem.new("Preview")]
    let .Ok(id) = try client.show_message_request(.Info, "Preview the first line?", move buttons) else {
        return heme.RoundTrip.error(heme.REQUEST_FAILED, "Could not ask the editor")
    }
    s.pending.insert(id, doc.snapshot_id())
    let _ = client.set_timeout(id, 60_000)
    heme.RoundTrip.wait(id, show_preview)
}

test "a preview answer must refer to the original document" {
    let handlers = heme.Handlers<Previews> {
        project: heme.ProjectHandlers {
            commands: ["notes.preview"]
            execute_command_roundtrip: .Some(ask_preview)
        }
    }
    let server = heme.Server.checked(move Previews {}, move handlers)?
    let editor = heme.TestClient.new(move server)?
    let uri = "untitled:notes"
    editor.open(uri, "notes", "one\ntwo")?
    let command = heme.ExecuteCommandParams {
        command: "notes.preview", arguments: .Some([heme.JsonValue.new(uri)])
    }
    let request = editor.start_execute_command(command)?
    assert !editor.has_response(request)
    assert editor.messages()[0].method == "window/showMessageRequest"
    let prompt = editor.messages()[0].id.get()?
    editor.respond(prompt, heme.MessageActionItem.new("Preview"))?
    assert editor.take_response(request)?.decode<str>()? == "one"

    let stale = editor.start_execute_command(command)?
    let again = editor.messages()[0].id.get()?
    editor.close(uri)?
    editor.open(uri, "notes", "replacement")?
    editor.respond(again, heme.MessageActionItem.new("Preview"))?
    let result = try editor.take_response(stale)
    assert result is .Err(.Rejected { code, .. }) && code == heme.CONTENT_MODIFIED
    assert editor.state().pending.is_empty()
    editor.shutdown()?
}
```

## Pick the next step

| The provider needs to | Return |
| --- | --- |
| Send a typed value | `heme.RoundTrip.value(value)` |
| Send null or reuse a command answer | `heme.RoundTrip.answer(.Empty)` or `heme.RoundTrip.answer(move answer)` |
| Reject the request | `heme.RoundTrip.error(code, message)` |
| Include structured error data | `.Reply(heme.CustomReply.error_with_data(code, message, details))` |
| Wait for one editor response | `heme.RoundTrip.wait(id, next)` |
| Save a small `std.Json` value | `heme.RoundTrip.wait_with(id, state, next)`, then `data.decode<State>()` in `next` |

Each wait must name a pending editor call issued by the **current** callback. A continuation can wait on another call. Heme delivers the response once to that continuation. Other editor calls still use `Handlers.response`. Look at `reply.error` before decoding the result. A timeout sets `reply.timed_out()`. A malformed or oversized answer with an identifiable ID also ends the wait with an error.

On Blood 0.0.26, a continuation that passes its own name to `wait` can pass `blood check` and fail at link time. For a retry, pass a small forwarding function that calls the continuation. Keep a retry count or limit in the saved state. The [configuration example](../heme/features/roundtrip_tests.blood) uses `rt_reformat_again` to forward the next response.

All waits on a connection share a 16 MiB allowance for the encoded state and inbound string IDs. The 64-call limit includes ordinary and awaited editor requests. Keep large values in your own bounded service state. When Heme refuses an oversized wait it returns `REQUEST_FAILED`, withdraws the unsent call or requests cancellation of one already sent. An editor acknowledgement of a sent call can still settle a registration.

## Cancellation and time limits

If the editor cancels the command, Heme ends its visible progress, sends `REQUEST_CANCELLED` for the command and asks the editor to stop the associated call. A call withdrawn before it left the buffer gets a local cancellation error. A sent call may already have taken effect. Heme keeps its place until the editor answers or its deadline expires. The continuation still runs with `workspace.is_cancelled()` true, so it can release saved state and reconcile an edit or registration. Its command answer is discarded. Avoid starting new work on that path. Independent notifications can still reach the editor.

Set a deadline with `client.set_timeout(id, milliseconds)` if the editor may stay silent. The [concurrent runner](architecture.md#scheduling-boundary) drives deadlines. `Server.handle` and synchronous stdio have no clock. `TestClient.timeout(id)` simulates one deadline deterministically and `TestClient.advance(ms)` lets time pass. Without a deadline a silent editor can hold a slot until disconnect. A closing session settles outstanding commands while output remains available and drops pending editor calls without invoking further continuations. Keep cleanup of application resources in the session's shutdown path too.

## Observe an entire command

The initial request reports `RequestOutcome.HandedOff` if it waits for the editor. [`Handlers.observer.after_handoff`](request-hooks.md#observers-logtrace-and-notifications) receives the original method and one final `ReplyOutcome`, even across several waits. The editor's later replies do not start another request hook. A cancellation counts once, independently of any cleanup the continuation performs.

## Drive the exchange in a test

Start a command with `start_execute_command` or use `start_request` for a custom method. Keep the returned `PendingRequest` separate from the numeric ID in `messages()`. They name opposite directions and the numbers can coincide. Capture each editor call's ID before the next action replaces the message list. Use `respond`, `respond_error` or `timeout` on that ID. A result or rejection remains available until `take_response` consumes it, including when other requests complete first. `cancel_request` takes the original handle. `waiting_requests()` includes cancelled commands still waiting for the final editor response.

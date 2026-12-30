# Initialization and shutdown hooks

Heme negotiates `initialize`, `initialized`, `shutdown` and `exit` without any
application code. Register a hook only to check settings before a session
starts or to clean up when it ends.

```blood
namespace linter

@derive(std.Json)
struct Options { level: u64 }

struct State { level: u64 = 0 }

fn configure(mut state: State, workspace: heme.Workspace, mut _reply: heme.InitializeReply,
    mut client: heme.Client) -> Result<(), heme.InitializeError> {
    let options = workspace.settings.checked_options<Options>()? ?? Options { level: 1 }
    if options.level > 3 {
        return .Err(heme.InitializeError { message: "level must be at most 3", retry: .Some(true) })
    }
    state.level = options.level
    client.log_message(.Info, "Checking at level ${options.level}")
    .Ok(())
}

fn close(mut state: State, workspace: heme.Workspace, mut client: heme.Client)
    -> Result<(), heme.ShutdownError> {
    client.log_message(.Info, "Closing ${workspace.documents.len()} documents")
    state.level = 0
    .Ok(())
}

fn server() -> heme.Server<State> {
    heme.Server.new(move State {}, initialize: .Some(configure), shutdown: .Some(close))
}
```

The labels fill in `Handlers<State>`. An existing `Handlers` value works the
same way. Hooks return `Result` because Blood 0.0.26 function values cannot
declare `fails`. Use `?` on any helper returning the same error type.

## Initialize

The hook runs after Heme has checked the request and chosen an encoding.
`workspace.settings` and `workspace.encoding` hold the offered values and
`workspace.documents` is empty.

Heme picks the first supported entry in `general.positionEncodings`.
An absent or repeated preference, including a repeated `general` group,
leaves the session on UTF-16. A single malformed list or a non-object
`general` value other than `null` fails initialization with `-32602`.

`checked_options<T>()` returns `None` for omitted or null options. A mismatch
becomes a `-32602` rejection naming the field. `InitializeError` otherwise
defaults to `-32803`. Its optional `retry` is sent as the LSP error data
`{"retry":true}` or `{"retry":false}`. A downstream test can decode this through `TestError.data<T>()` using a record with a `retry` boolean.

After a rejection the server still waits for `initialize`, whatever the value
of `retry`. It keeps none of the offered settings, encoding or client
capabilities. Heme cannot undo the hook's own changes to your state, so
validate first and assign last.

When the editor retries on the same connection, `initialized` can still set
[alarms](background-work.md). If you recover a rejected server with
`TestInitializeFailure.into_server()`, the next host supplies the clock.
Direct calls through `Server.handle` have no clock and `set_alarm` returns false.

### Editor preferences

`workspace.settings.markdown_parser()` returns the advertised parser name, optional version and optional list of allowed HTML tags. An absent list and an explicitly empty list are distinct. The editor can still sanitize markup. Check each method's format preference separately with [client support](client.md#choose-a-method).

`workspace.settings.regular_expression_engine()` returns the advertised engine name and optional version. Heme preserves unfamiliar names. Both helpers return `.None` when a required name is missing or malformed. Read these values once here if they affect how your service renders results.

For the editor's cancellation and retry promises, see [stale requests](client.md#check-how-the-editor-handles-stale-results).

### Messages during initialize

The hook's last argument is the `Client`, already configured with this editor's
capabilities. LSP 3.18 permits only these messages before the reply:

| Send | Method |
| --- | --- |
| `client.log_message` | `window/logMessage` |
| `client.show_message` | `window/showMessage` |
| `client.telemetry_event` | `telemetry/event` |
| `client.show_message_request` | `window/showMessageRequest` |
| `progress`, `progress_begin`, `progress_report`, `progress_end` | `$/progress` for `client.work_done_token()` |

Other requests and notifications fail with `ClientError.NotReady` and use no
ID. The generic `send_request` and `send_notification` accept only the first
four methods in the table, and raw `$/progress` is refused. Diagnostics
published through `client` are dropped. Progress on any token other than the
editor's own fails with `.InvalidProgress`. There is never a partial result
token. `client.support()` describes the editor, so a feature it reports may
still have to wait for `initialized`.

A prompt returns its ID at once. Store it, return from the hook, and match it
in `Handlers.response`. Never wait for the answer inside the hook, because no
other handler can run until it returns. The answer can arrive before
`initialized`. The same restrictions then still apply to the response handler.

```blood
fn ask(mut state: State, _workspace: heme.Workspace, mut _reply: heme.InitializeReply,
    mut client: heme.Client) -> Result<(), heme.InitializeError> {
    if client.work_done_token() is .Some(token) { let _ = try client.progress(token, "Loading rules") }
    let enable = heme.MessageActionItem.new("Enable")
    if (try client.show_message_request(.Info, "Enable extra rules?", move [move enable])) is .Ok(id) {
        state.prompt = .Some(id)
    }
    .Ok(())
}
```

Heme ends an unfinished progress stream just before the reply. Under
`heme_concurrent`, `workspace.flush(mut client)` delivers messages while the
hook is still running. Other runners send them in order with the reply.
`initialize` cannot be cancelled, but `workspace.is_cancelled()` turns true
when a departed editor's grace period expires. It also does if the editor fills the
input queue during the hook and `input_stall_ms` passes. The reply is still sent.

After a rejection or an invalid result, the messages already sent precede the
error. Heme then forgets the prompts, the token and the offered capabilities,
and ignores late answers. Clear any IDs you saved when the hook runs again.
Request IDs are not reused by the next attempt.

`TestClient.new` and `TestClient.with_options` complete the whole handshake, so
`messages()` first holds the messages from the `initialize` and `initialized`
handlers together. To inspect capabilities, settings, state, work-done progress
or prompts before `initialized`, start the handshake with
`TestClient.initialize(move server, move options)` and send `initialized()`
explicitly once ready. To inspect an `initialize` error alongside any
pre-rejection messages and server state, or to retry on the same server, use
`TestClient.try_initialize(move server, move options)`. The [consumer test](../tests/consumer/lifecycle_tests.blood)
checks a failed configuration, fixes it and answers a prompt on the next attempt.

```blood
let failed = heme.TestClient.try_initialize(move server, move bad).into_failure()?
assert failed.error.data<RetryHint>()?.get()?.retry
assert failed.pending_client_requests() == 0
let editor = failed.retry(move good).into_client()?
assert editor.capabilities().encoding == "utf-8"
editor.initialized()?
```

`into_failure()` fails the test if the server accepted the first attempt.
`into_client()` propagates a rejection as a `TestError`. Each editor action
replaces `messages()`, so inspect prompts before sending the next message.
Invalid JSON syntax in a verbatim test option is a local `TestError.Unexpected`.
To send a malformed envelope, use `Server.handle`.

### Result data

Capabilities always follow from the registered handlers. The reply can add two
things:

- `reply.set_experimental(value)` advertises any `std.Json` value as
  `capabilities.experimental`. Read it in a test with
  `client.capabilities().experimental<T>()`.
- `reply.server_info` starts as `Handlers.server_info` and can be replaced.

An encoder producing invalid JSON, or a result above 16 MiB, gives `-32603` and
leaves the server waiting for `initialize`.

## Shutdown

The hook can read the final settings and every readable open document.
Use `client.log_message` or `client.show_message` for a final message before
the shutdown reply. The hook also runs if an editor shuts down before sending
`initialized`. Heme suppresses diagnostic publications during cleanup.
Requests and generic notifications return `ClientError.NotReady`.

The session enters its stopping phase before cleanup starts, so cleanup runs at
most once. A `ShutdownError` replaces the null result with an error, `-32803` by
default. The session still accepts only `exit` afterwards, since half-released
resources cannot serve requests. The exit code is 0 because LSP bases it on
receiving `shutdown`.

An `exit` or end of input without `shutdown` skips the hook. Do not rely on it
to protect data.

## Verification

The [lifecycle model](../verification/lifecycle_tests.blood) runs without hooks,
with successful hooks and with failing cleanup. Each hooked model has 21
states and 231 transitions. Ignoring a refusal or swallowing a cleanup failure
must produce a counterexample.

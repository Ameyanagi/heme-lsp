# Initialization and shutdown hooks

Heme negotiates `initialize`, `initialized`, `shutdown` and `exit` without any
application code. Register a hook only to check settings before a session
starts or to clean up when it ends.

```blood
namespace linter

@derive(std.Json)
struct Options { level: u64 }

struct State { level: u64 = 0 }

fn configure(mut state: State, workspace: heme.Workspace, mut reply: heme.InitializeReply)
    -> Result<(), heme.InitializeError> {
    let options = workspace.settings.checked_options<Options>()? ?? Options { level: 1 }
    if options.level > 3 {
        return .Err(heme.InitializeError { message: "level must be at most 3", retry: .Some(true) })
    }
    state.level = options.level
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

`checked_options<T>()` returns `None` for omitted or null options. A mismatch
becomes a `-32602` rejection naming the field. `InitializeError` otherwise
defaults to `-32803`. Its optional `retry` is sent as the LSP error data
`{"retry":true}` or `{"retry":false}`. A downstream test can decode this through `TestError.data<T>()` using a record with a `retry` boolean.

After a rejection the server still waits for `initialize`, whatever the value
of `retry`. It keeps none of the offered settings, encoding or client
capabilities. Heme cannot undo the hook's own changes to your state, so
validate first and assign last.

The hook has no `Client`. Send messages from `initialized`.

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
Messages sent through `client` precede the reply. It also runs when the editor
shuts down before sending `initialized`.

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

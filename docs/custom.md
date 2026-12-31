# Custom incoming methods

Heme supports Tower-style custom incoming JSON-RPC requests and notifications
on `heme.Handlers<S>`. Each custom route is registered by exact method name and
receives mutable service state (`mut S`), a read-only `Workspace`, borrowed
`CustomParams` and `mut Client` for emitting outbound notifications.

## Registering handlers

Register routes on `Handlers<S>` before constructing `Server.new(move service, move handlers)`:

```blood
@derive(std.Json)
struct StatsParams {
    uri: str
    include_text: bool = false
}

@derive(std.Json)
struct StatsResult {
    uri: str
    open_count: u64
}

fn stats(mut s: MyService, workspace: heme.Workspace, params: heme.CustomParams, mut client: heme.Client)
    -> heme.CustomReply {
    params.reply<StatsParams> { req =>
        s.calls += 1
        client.log_message(.Info, "stats")
        heme.CustomReply.value(StatsResult { uri: req.uri.clone(), open_count: workspace.documents.len() })
    }
}

fn reset(mut s: MyService, _workspace: heme.Workspace, params: heme.CustomParams, mut _client: heme.Client) {
    params.handle_empty { => s.calls = 0 }
}

let handlers = heme.Handlers<MyService> {}
handlers.custom_request("acme/stats", stats)?
handlers.custom_notification("acme/reset", reset)?
let server = heme.Server.new(move MyService {}, move handlers)
```

You can also populate a standalone `heme.CustomMethods.new<MyService>()` with
`.request(...)` and `.notification(...)` and pass it as `custom: move routes`
in a `Handlers<S>` literal.

## Decoding parameters and building replies

Custom routes use `CustomParams` and `CustomReply` to keep the handler signature
independent of the message type. Your handler works with typed `std.Json` values
without manual JSON parsing or string construction.

| Helper | Behavior |
| --- | --- |
| `params.reply<T> { req => ... }` | Decodes required `T`; returns `-32602` (`Invalid params`) if absent or malformed. |
| `params.reply_optional<T> { opt => ... }` | Decodes `Option<T>` (`None` when `"params"` is omitted); returns `-32602` if malformed. |
| `params.reply_empty { => ... }` | Accepts omitted `"params"`, `{}` or `[]`; returns `-32602` otherwise. |
| `params.handle<T> { req => ... }` | Decodes required `T` for a notification; stays silent if absent or malformed. |
| `params.handle_optional<T> { opt => ... }` | Decodes `Option<T>` for a notification; stays silent if malformed. |
| `params.handle_empty { => ... }` | Accepts omitted `"params"`, `{}` or `[]`; stays silent otherwise. |
| `params.decode<T>()`, `decode_optional<T>()`, `expect_empty()` | Direct decoding returning `fails { InvalidParams }`. |

Construct request responses with `CustomReply`:

- `CustomReply.value(v)` encodes any `T: std.Json` as the JSON-RPC `result`.
- `CustomReply.null()` sends `"result":null`.
- `CustomReply.answer(move answer)` converts an existing `Answer<T>` (`Value`, `Empty`, `Error`).
- `CustomReply.error(code, message)` and `CustomReply.error_with_data(code, message, data)` return structured JSON-RPC errors. Empty messages fall back to `"Custom request failed"`. If a custom encoder writes invalid JSON or nests data too deeply for the error object, Heme sends `null` for that field and keeps the code and message when they fit.
- `CustomReply.invalid_params(message)` and `CustomReply.from_invalid(err)` return `-32602`.

Notifications emitted through `mut client` during a custom request are flushed
in emission order before the request's response. Custom notifications emit only
explicit `mut client` notifications and never produce a JSON-RPC response.

## Validation and bounds

Registration fails eagerly with `heme.CustomRouteError`:

- `InvalidName`: empty name, length over `MAX_CUSTOM_METHOD_BYTES` (256 bytes),
  leading/trailing/repeated `/` segments, whitespace or control characters.
- `ReservedMethod`: names starting with `$/` (LSP protocol-internal) or `rpc.`
  (JSON-RPC 2.0 Section 4.1).
- `BuiltinMethod`: core lifecycle methods (`initialize`, `initialized`,
  `shutdown`, `exit`), document synchronization methods and standard LSP 3.18
  methods cannot be shadowed, even when their opt-in slots on `Handlers<S>` are
  unset. Vendor extensions such as `acme/stats` or
  `textDocument/switchSourceHeader` remain allowed.
- `DuplicateMethod`: registering the same method name twice, including across
  request and notification kinds.
- `TooManyMethods`: exceeding `MAX_CUSTOM_METHODS` (256) routes on a server.

Registering custom routes does not modify advertised `ServerCapabilities`.

## Lifecycle, dispatch order and wire limits

Custom dispatch runs last, after core lifecycle handling and every enabled
opt-in LSP feature:

- **New / Initializing**: custom requests receive `-32002` with their exact
  wire ID; custom notifications are ignored silently.
- **Ready**: requests dispatch only to a matching registered custom request
  route; unknown names and names registered only as notifications receive
  `-32601` (`Method not found`) with their exact ID. Notifications dispatch
  only to a matching registered custom notification route; unknown names and
  names registered only as requests stay silent.
- **Shutdown**: custom requests receive `-32600` with their exact ID; custom
  notifications are ignored silently.
- **Exited**: all messages produce no output.

[Request hooks](request-hooks.md) also surround registered custom requests, but never
custom notifications.

JSON-RPC envelope checks remain unchanged: `"params": null` is rejected with
`-32600` on custom requests and ignored on custom notifications, duplicate
decoded object keys fail with `-32602`, lone UTF-16 surrogates in parameters
fail with `-32602` on requests and stay silent on notifications, and replies
larger than `MAX_MESSAGE_BYTES` (16 MiB) fail safely with `-32603`.

## Testing custom routes

Use `TestClient.request(method, params)?.decode<R>()?` and
`TestClient.notify(method, params)?` to exercise custom methods end-to-end
through `Server.handle` without constructing JSON envelopes. To call a handler
function directly in a unit test, pass typed parameters with
`CustomParams.with(params) { p => handler(mut state, workspace, p, mut client) }?`
and inspect the result with `reply.decode<R>()?`, `reply.is_null()`,
`reply.error_code()`, `reply.error_message()` and `reply.error_data<D>()?`.

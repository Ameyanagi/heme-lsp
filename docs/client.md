# Asking the editor for information

Every handler ends with a `mut client: heme.Client` argument. Request providers such as `hover` and grouped providers such as `assists.document_links` use the same client as notification and response handlers. Name it `_client` when a handler has nothing to send. A request returns its numeric ID as soon as it is queued. Store the ID and any application context in your service, then return from the handler. Heme flushes the messages in order, before the response when the handler answers a request. The editor can send changes, requests and other replies before it answers.

During [initialization](lifecycle.md), you can log, show messages, ask a question, send telemetry and report typed work-done progress on the editor's token. Wait for `initialized` before requesting configuration, creating progress tokens or publishing diagnostics.

When a command or custom request needs to wait for an editor answer, [return a `RoundTrip`](roundtrips.md). Heme matches the call to its continuation and lets the session process other messages in the meantime.

## Load a setting

This service asks for a setting at startup and refreshes it whenever the editor signals a change. It keeps its default until it receives a usable value. The [downstream test](../tests/consumer/client_tests.blood) also delivers two replies in reverse order.

```blood
namespace example

@derive(Copy, std.Json)
priv struct Format { width: u32 }

@derive(Copy)
priv struct Formatter {
    pending: Option<i64> = .None
    width: u32 = 80
}

priv fn load_format(mut service: Formatter, _workspace: heme.Workspace, mut client: heme.Client) {
    service.pending = .None
    match try client.configuration_section("example.format") {
        .Ok(id) => service.pending = .Some(id),
        .Err(.Unsupported) => (),
        .Err(_) => client.log_message(.Warning, "Could not request settings"),
    }
}

priv fn watch_format(mut service: Formatter, workspace: heme.Workspace, mut client: heme.Client) {
    // A subscription is optional. Always try the initial request.
    match try client.register_configuration("changes") {
        .Ok(_) => (),
        .Err(.Unsupported) => (),
        .Err(_) => client.log_message(.Warning, "Could not subscribe to setting changes"),
    }
    load_format(mut service, workspace, mut client)
}

priv fn receive_format(mut service: Formatter, _workspace: heme.Workspace,
    reply: heme.ClientResponse, mut client: heme.Client) {
    if service.pending != .Some(reply.id) { return }
    service.pending = .None
    if reply.error is .Some(error) {
        client.log_message(.Warning, error.message)
        return
    }
    let .Ok(.Some(options)) = try reply.configuration<Format>() else { return }
    service.width = options.width
}

pub fn main() -> u8 needs { std.sys.Stdio } {
    let handlers = heme.Handlers<Formatter> {
        initialized: .Some(watch_format)
        project: heme.ProjectHandlers { did_change_configuration: .Some(load_format) }
        response: .Some(receive_format)
    }
    let server = heme.Server.new(move Formatter {}, move handlers)
    server.serve_stdio() ?? 1u8
}
```

The unfiltered [subscription](project.md#keep-settings-and-folders-current) can carry just a change signal. The handler always asks for the section it needs. It forgets the previous request ID first, so even a delayed reply that arrives after a failed refresh cannot overwrite newer preferences. A null setting, a decoding error or an unsupported request leaves the last usable value in place.

For a document, use `client.configuration_section("example.format", .Some(ctx.document.uri()))`. Section names must be nonblank and free of control characters. A supplied scope URI must be nonblank. For several settings, pass a vector of `ConfigurationItem` values to `client.configuration(move items)`. Decode each at its original zero-based index with `reply.configuration<T>(index)`. The index defaults to zero. In tests, inspect the outgoing batch with `message.params<heme.ConfigurationParams>()?`.

A response carries the original `method`, the exact `id` and either a result or `error`. A remote or local protocol error has a signed `code`, a `message` and optional `error.data<T>()`. The callback sees the **current** workspace. Recheck the relevant snapshot before acting on a late answer. Heme releases the pending slot before invoking the callback, so it can send a follow-up request.

## Read several settings together

Use `reply.configuration<Format>(index)?` for a single lookup. Each indexed
lookup scans from the beginning of the array. For a batch of settings, request
them in the order you want to read them.

```blood
let items: Vec<heme.ConfigurationItem> = [
    heme.ConfigurationItem { section: .Some("example.format") },
    heme.ConfigurationItem { section: .Some("example.formatOnSave") },
]
let id = client.configuration(move items)?
```

In the response callback, match that ID and check `reply.error` before reading.
The cursor borrows the reply. Each read can use a different type.

```blood
priv fn read_format(reply: heme.ClientResponse) -> (Format, bool) fails { std.json.Bad } {
    let settings = reply.configuration_cursor()
    let format = settings.read<Format>()? ?? Format { width: 80 }
    let on_save = settings.read<bool>()? ?? false
    settings.finish()?
    (format, on_save)
}
```

A JSON `null` returns `.None` and consumes one item. A missing item or a type
mismatch fails. After a type mismatch, retry the same item with a different
type or use `settings.skip()?` to move past it. Call `finish()?` to reject
extra items before updating service state. The [consumer example](../tests/consumer/client_tests.blood)
keeps both previous settings if either value is invalid.

## Send a message from a provider

A provider queues its messages and then returns its answer. It cannot wait for the editor's reply, which arrives later in `Handlers.response`. See the [downstream test](../tests/consumer/client_tests.blood) for common, grouped and inline providers.

```blood
priv fn hover(mut _state: Notes, ctx: heme.Context, at: heme.Position, mut client: heme.Client)
    -> heme.Answer<heme.Hover> {
    let .Some(line) = ctx.document.line(at.line) else { return .Empty }
    client.log_message(.Info, "Hover on line ${at.line}")
    .Value(heme.Hover { text: "${line.char_count()} scalars" })
}
```

## Check how the editor handles stale results

An edit can arrive while a hover is still running. The editor might be able to move that hover to its new position. Keep using the immutable document for that request until cancellation, even if a newer document is already available.

A change inside the server can make an answer unusable. For example, closing a project can invalidate the index behind a lookup. Return `heme.Answer.content_modified("Project index changed")` to report `-32801`. The [LSP guidance on stale requests](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#staleRequestSupportOptions) leaves the retry to the editor.

| Where you are | How to check one method |
| --- | --- |
| During initialization | `workspace.settings.stale_request_support("textDocument/hover")` |
| In a handler with a client | `client.stale_request_support("textDocument/hover")` |
| In an ordinary or indexed read | `ctx.stale_requests` for the current request |

The two flags are independent. `cancel` means the editor actively cancels requests it no longer needs. `retry_on_content_modified` means the editor advertises a retry for that exact method. Method names are case-sensitive and may be custom. A malformed list grants no retries. The client caches the offer at initialization, and a worker carries only the two flags for its request.

A server can still signal an invalid answer when the editor cannot retry. Prefer a usable snapshot whenever one is available. Heme never resends the request on behalf of the editor. The [installed-package example](../tests/consumer/stale_requests_tests.blood) tests retry and fallback behavior with `TestOptions.patch_capability_group(.General, ...)`.

## Refresh editor results

When a setting changes several features, use `client.refresh(target)` for
each affected cache. Check `client.support().supports_refresh(target)` to
skip the requests the editor did not offer. For example, a theme change
can affect syntax highlighting and hints.

```blood
namespace greeting

@derive(Copy)
priv struct Theme {}

priv fn refresh_theme(mut _s: Theme, _ws: heme.Workspace, mut client: heme.Client) {
    for target in [heme.Refresh.SemanticTokens, .InlayHint] {
        if !client.support().supports_refresh(target) { continue }
        if (try client.refresh(target)) is .Err(_) {
            client.log_message(.Warning, "Could not refresh ${target.method()}")
        }
    }
}

test "theme changes refresh tokens and hints in order" {
    let server = heme.Server.checked(move Theme {},
        project: .{ did_change_configuration: .Some(refresh_theme) })?
    let editor = heme.TestClient.with_options(move server, profile: .Modern)?
    editor.did_change_configuration("night")?
    let sent = editor.refreshes()?
    assert sent.len() == 2 && sent[0].target == .SemanticTokens && sent[1].target == .InlayHint
    for request in sent { editor.respond_null(request.id)? }
    assert editor.pending_client_requests() == 0
    editor.shutdown()?
}
```

Save `editor.refreshes()?` before replying. Every reply starts a new exchange
and replaces the list of messages. The server receives the same ID in
`Handlers.response`. The editor can reply in any order.

| Refresh target | Equivalent method on `client` |
| --- | --- |
| `.CodeLenses` | `code_lens_refresh()` |
| `.SemanticTokens` | `semantic_tokens_refresh()` |
| `.InlineValue` | `inline_value_refresh()` |
| `.InlayHint` | `inlay_hint_refresh()` |
| `.Diagnostics` | `workspace_diagnostic_refresh()` |
| `.FoldingRange` | `folding_range_refresh()` |
| `.TextDocumentContent("preview:guide")` | `text_document_content_refresh("preview:guide")` |

Only the [virtual document](virtual-documents.md) request takes a URI. The
other six refresh results across the workspace. Each successful reply is
JSON `null`. The client keeps a separate pending ID for every request,
including a repeated request for the same feature.

## Choose a method

`client.support()` returns the negotiated [ClientFeatures](../heme/session/client_support.blood). The named helpers also check support when called. Missing, malformed and ambiguous flags grant no support. Each request returns `i64 fails { heme.ClientError }`.

Duplicate keys count even when one spelling uses JSON escapes. Heme ignores the repeated option and keeps independent settings. For example, two `documentLink` groups disable link tooltips and dynamic link registration together. A separate `publishDiagnostics.versionSupport` still applies. [Wire tests](../heme/session/duplicate_capability_tests.blood) cover these cases.

For presentation choices, check `client.support().reads`. Its `hover_markdown` flag follows the editor's preferred hover format. The four location methods use separate `definition_links`, `declaration_links`, `type_definition_links` and `implementation_links` flags. Outlines expose `hierarchical_symbols`, `symbol_tags`, `symbol_label` and `symbol_kind(kind)`. [Read providers](parallel.md#choosing-a-provider) get the same choices through `ctx.support`. Completion documentation and snippet insertion have independent `client.support().completion_markdown` and `client.support().completion_snippets` flags.

For [signature help](assists.md#show-the-active-argument), `client.support().reads.signature_help()` returns a `SignatureSupport` value. It describes the editor's preferences even if the service has no signature provider.

| Request on `client` | Editor capability | Success on `reply` |
| --- | --- | --- |
| `configuration_section(section)` or `configuration(move items)` | `workspace.configuration` | `configuration<T>(index)?` reads one item. Use [`configuration_cursor()`](#read-several-settings-together) to read a batch in order |
| `workspace_folders()` | `workspace.workspaceFolders` | `workspace_folders()?` distinguishes null from an empty folder list |
| `apply_edit(workspace, move edit)` | `workspace.applyEdit` and `workspace.workspaceEdit.documentChanges` | `edit_result()?` has `applied`, optional `failure_reason` and optional `failed_change` |
| `show_message_request(level, message, move actions)` | Basic prompts are always available | `selected_action()?` returns the selected `MessageActionItem` or `.None` for dismissal |
| `show_document(params)` | `window.showDocument.support` | `document_shown()?` returns a boolean |
| [`register_watched_files(id, move watchers)` and `unregister_watched_files(id)`](watched-files.md) | `watched_files_support()` | `is_null()` |
| [`register_configuration(id, sections)` and `unregister_configuration(id)`](project.md#keep-settings-and-folders-current) | `supports_registration("workspace/didChangeConfiguration")` | `is_null()` |
| [`register_document_sync(id, move options)` and `unregister_document_sync(id)`](dynamic-registration.md#choose-which-documents-to-synchronize) | `uses_dynamic_document_sync()` | `is_null()` for the whole batch |
| [`register_provider(id, provider)` and `unregister_provider(id)`](dynamic-registration.md) | `uses_dynamic_registration(provider)` | `is_null()` and the updated `registration_active(id)` |
| [`register_completion`, `register_signature_help` and `register_on_type_formatting`](dynamic-registration.md#choose-triggers-per-language) | `uses_dynamic_registration(provider)` | `is_null()` and the updated `registration_active(id)` |
| [`register_commands(id, move commands)` and `register_content_schemes(id, move schemes)`](dynamic-registration.md#choose-what-to-register) | `uses_dynamic_registration(.ExecuteCommand)` or `uses_dynamic_registration(.TextDocumentContent)` | `is_null()` |
| `register_capability(move registrations)` and `unregister_capability(move unregistrations)` | `supports_registration(method)` for each item | `is_null()` |
| `create_work_done_progress(token)` | `window.workDoneProgress` | `is_null()` and `progress_token` |
| [`refresh(target)` and named workspace refreshes](#refresh-editor-results) | `refreshSupport` under `workspace.codeLens`, `semanticTokens`, `inlineValue`, `inlayHint`, `diagnostics` or `foldingRange` | `is_null()` |
| `refresh(.TextDocumentContent(uri))` | `workspace.textDocumentContent` | `is_null()` |

- A `ConfigurationItem` can specify a `section`, a `scope_uri`, both or neither. Item order is preserved. A folder reply leaves initialization settings unchanged.
- Build a [checked workspace edit](actions.md) with `doc.edit` or `doc.edits`. Use `client.apply_edit(workspace, move edit, label: "Rename", is_refactoring: true)?` to name the undo step and mark a refactoring. Heme omits the metadata if the editor lacks `workspace.workspaceEdit.metadataSupport`. The edit still runs through the same checks. Heme checks open document versions, revisions, ranges and overlap before sending. The overlay changes when the editor sends `didChange`. A successful RPC can still return `applied: false`.
- Create a button with `heme.MessageActionItem.new("Retry")`. Use `set_property(name, value)` and `property<T>(name)` for named fields, or `set_data(value)` and `data<T>()` for a single data field. Heme sends these properties only when the editor advertises `window.showMessage.messageActionItem.additionalPropertiesSupport`. Pass an empty vector to omit actions. `ShowDocumentParams` takes a URI and optional `external`, `take_focus` and `selection`.
- Create a registration with `heme.Registration.new("watch", "workspace/didChangeWatchedFiles")`. Attach typed method-specific options with `set_options(value)`. Save `registration.unregistration()` for the matching removal. Check the response before relying on a registration. Heme checks the entire batch and writes the LSP 3.x spelling `unregisterations`. Avoid registering a capability twice for the same selector. To gate an existing server handler on the editor's reply, opt into [managed registration](dynamic-registration.md).
- `TextDocumentRegistrationOptions` carries the editor's default selector (`.None`) or a list of `DocumentFilter` values. A text filter can match a language, URI scheme and glob. For a notebook cell, use `notebook` with an optional `language` and put any scheme or glob on the notebook. Check `client.support().text_filter_relative_pattern` before using `GlobPattern.relative_uri` or `relative_folder`. The editor's [watched-file](watched-files.md) flag is independent.

Use `log_message` for a log entry and `show_message` for a popup. Both accept `.Debug` for LSP 3.18 peers. Use `client.try_log_message(level, text)?` and `client.try_show_message(level, text)?` to handle [queue limits](#bounds-and-verification). They work during initialization and normal operation. The original methods skip a message if the escaped notification exceeds 16 MiB.

A `show_document` target needs a URI scheme and no literal whitespace. For example, encode a space as `%20`.

`publish_diagnostics` includes the document version. `client.support().diagnostic_versions` tells you whether the editor reports interpreting this field. Keep checking for stale work on the server, especially when the editor ignores versions. Use `publish_unversioned` for a URI managed outside the open document store.

Use `client.try_publish_diagnostics(doc, findings)?` or `client.try_publish_unversioned(uri, findings)?` to keep the list for reuse. Both borrow a slice, including an empty slice to clear previous findings. They require a ready connection and check the [queue limits](#bounds-and-verification). If `.QueueFull` occurs, retry a current report after the queue drains. For several analyzers, [`DiagnosticSet.try_publish`](diagnostic-set.md#checked-publication) also checks the snapshot on every attempt.

A single publication must fit in 16 MiB after capability filtering and JSON escaping. The checked methods return `.TooLarge` when it cannot fit. The original methods skip that report. The editor keeps its previous findings in either case. Reduce the report before retrying. Splitting one document's diagnostics across several notifications would replace the earlier findings.

### Diagnostic codes

Use `code: .Some(.Text("E001"))` for a string or `code: .Some(.Integer(7))` for a signed 32-bit integer. Omit the field for an uncoded finding. Publishing, pulling, attaching findings to actions and calling `diagnostic.reported()` preserve the distinction between `7` and `"7"`. An editor can also return a code from another service. Check the source and document before applying a fix.

### Markdown diagnostic messages

Always write a complete plain `message`. Set the optional `markdown` as well when formatting helps:

```blood
heme.Diagnostic { range, message: "Unused name: total", markdown: .Some("Unused name: `total`") }
```

Heme sends `markdown` only to an editor that set `textDocument.diagnostic.markupMessageSupport` to `true`. Every other editor gets `message`. This applies to published and pulled diagnostics and to those attached to code actions. LSP defines no separate flag for published diagnostics, so Heme ignores one under `publishDiagnostics`. Check `client.diagnostic_support().markdown` before building expensive formatting. VS Code's language client currently declines Markdown messages. Escape any document text you place in `markdown`, because Heme passes it through unchanged.

`telemetry_event(data)` accepts a typed value. It forwards objects and arrays and wraps a scalar in a one-element array. Heme counts the wrapper and the JSON-RPC envelope against the same outgoing byte limit. A failed send leaves the queue intact. Use telemetry only when your service has permission to collect that data.

## Extensions and failures

Use `client.send_request("example/method", params)` or `client.send_notification("example/event", params)` with an object or vector implementing `std.Json`. Use `send_request_no_params` or `send_notification_no_params` to omit the field. The generic methods handle JSON-RPC and ordering. The application owns the extension's schema and capability negotiation. Use the named helpers above for standard methods, especially registrations, checked edits and progress.

Use `reply.decode<T>()?` for an extension result, including `Option<T>` for a nullable result. Typed getters fail with `std.json.Bad` for a mismatched type. A valid response envelope finishes the call even if decoding its result fails. A well-delimited JSON-RPC 2.0 response with a unique pending integer ID whose payload is malformed (such as invalid Unicode or lone surrogates, a malformed `error` object, or conflicting/duplicate `result` or `error` fields) terminates the call with a local `ClientResponseError` (code `-32700`), frees its pending slot and any `workDoneProgress/create` token, and invokes `Handlers.response`. An oversized response (over 16 MiB) is drained without full decoding and terminates the matching pending call with a local `ClientResponseError` (code `-32803` / `REQUEST_FAILED`), releasing its slot and token before invoking `Handlers.response`. Unknown, duplicate (including escaped duplicates), cancelled, stringified, non-integer, out-of-range, non-`2.0`, `params`-bearing or `method`-bearing messages never consume a pending call. An object with only `jsonrpc` and `id` does not identify a response. The editor may use that same ID for a request, so Heme leaves the outbound call pending. Heme sends no automatic response to a response. Only messages your callback queues are emitted.

Under the concurrent runner, call `client.set_timeout(id, 5000)` to wait up to five seconds for an automatic reply. Test `reply.timed_out()` in the response handler. Calls have no time limit by default, so people can take their time answering a prompt. See [editor timeouts](editor-timeouts.md) for timing and cancellation rules.

Call `client.cancel_request(id)` to send `$/cancelRequest` and retire a pending call. It returns false for an unknown or finished ID, or for a call owned by a waiting command or extension. A failed send leaves the call pending. Clear your own saved state on successful cancellation. Late replies are ignored. Applications can use `client.is_pending(id)`, `client.pending_count()` and `server.pending_client_requests()` to inspect outstanding work. Calls have no implicit timeout. Shutdown, exit and termination of the stdio connection discard pending calls and progress without invoking response handlers.

## Editor-controlled tracing

The [trace setting](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_includes/messages/3.17/logTrace.md) starts off unless the editor requests otherwise. A `$/setTrace` notification changes it for the current connection. Check `workspace.settings.trace` or `client.trace_level()` before computing expensive details.

`client.log_trace(message, .Some(details))` uses the negotiated level. At `.Messages` only the message is sent. At `.Verbose` both fields are sent. Heme does not include source text or filenames automatically. Keep secrets out of both fields. Use `TestClient.set_trace(level)` and `TestMessage.params<TraceMessage>()` to check changes mid-session. To emit `$/logTrace` from request, notification or parallel-read observers without exposing `Client`, use [`Handlers.observer`](request-hooks.md#observers-logtrace-and-notifications).

## Work done progress

Use `work_done_progress: [.References, .WorkspaceSymbols]` to tell editors which providers can report progress. Each entry requires a registered handler. [The provider list](work-done.md) explains how to check the advertised options with `TestClient.reports_work_done`.

1. Choose a fresh `heme.ProgressToken.String("index-1")` or `.Integer(1)`. A string and a number are distinct tokens. Queue `client.create_work_done_progress(token)`.
2. In `Handlers.response`, match the request ID and check `reply.is_null()`. Only this acknowledgement authorizes the token in `reply.progress_token`. Remote errors, malformed responses and oversized responses release the token. If the editor cancels the token before it replies, `Handlers.response` runs with error code `-32800` (`heme.REQUEST_CANCELLED`) right after the cancellation hook, and a late reply is ignored.
3. Use `client.progress(token, "Indexing")` for a simple begin, or `client.progress_begin(token, heme.WorkDoneProgressBegin { title: "Indexing", percentage: .Some(0), cancellable: true })`.
4. Send `client.progress_report(token, heme.WorkDoneProgressReport { percentage: .Some(50), message: .Some("Halfway") })` in a later callback. Percentages must stay within 0 through 100 and cannot decrease. Start with a percentage to enable percentage reports, and request a cancel button at begin to change its enablement later.
5. Finish once with `client.progress_end(token, .Some("Done"))` or use `.None` for no final message.

When you send `$/progress` through `client.send_notification`, work-done values follow the same begin, report and end rules. A retired or unknown token cannot start or resume work. Heme closes unfinished request progress when the provider returns. An active partial-result token still accepts the method's own payload, including a value that happens to have a `kind` field.

An editor may cancel a server-initiated operation even without a cancel button. Heme retires a known token, ends a started stream, and invokes `Handlers.work_done_progress_cancel(mut service, workspace, token, mut client)` if provided. Stop the corresponding application work there. If a long callback is still running on the concurrent host, poll `workspace.is_progress_cancelled(token)` or `ctx.is_progress_cancelled(token)` between chunks and return early. The hook runs in arrival order once that callback returns. After a poll returns true, it runs even if the callback ends the stream itself, unless the token is created again first. Pass the token you obtained from `create_work_done_progress`. For work tied to the editor's current request, use `is_cancelled()` instead. Unknown or repeated cancellations are silent unless a poll reported them.

Use a fresh token for each stream. If you reuse one, Heme drops every cancellation that arrived before the writer took the new creation, since the editor had not seen it yet. Three consequences remain.

- If any callback creates the same token again after a poll returned true and before the hook runs, the hook does not run for the old stream. This can be the callback that polled or one that runs in between, such as `Handlers.response` for an earlier message or a timeout. The hook receives only a token, so it could stop the new work by mistake. Stop the old work before you create its token again.
- Until that creation is flushed, `is_progress_cancelled(token)` can still report the old cancellation.
- A cancellation that crosses the new creation on the wire cancels the new stream. The protocol gives Heme no way to tell them apart.

The hook does not run after shutdown, exit or a disconnect.

For a client-provided `workDoneToken`, any request provider can use `client.work_done_token()` and begin directly. The request itself grants permission. Heme expires the token and closes any unfinished stream immediately before the request's response.

### Show progress during a long callback

In a handler running under `heme_concurrent`, call `ctx.flush(mut client)` or `workspace.flush(mut client)` after a useful batch. The concurrent writer can now deliver queued progress, partial results, logs and editor requests while you work on the next batch. A full output queue can block the flush. Keep polling `ctx.is_cancelled()` or `workspace.is_cancelled()` between batches.

When cancellation wins, Heme closes an already visible work-done stream before sending the cancellation error. It suppresses later progress for that request. Independent messages keep their order. The synchronous runner, `Server.handle_cancellable` and `TestClient` keep everything buffered until return, so the same handler works in tests.

A flush cannot run another handler. Return before waiting for an editor response. Continue the work in `Handlers.response` when the reply arrives.

## Partial results and incoming progress

For references, definitions and the other flat lists, use [`client.stream` or a batch size](partial-results.md). Heme then checks and adapts each part and writes the final reply. For [symbols](symbols.md#partial-results), [pull diagnostics](pull.md) and [semantic tokens](semantic.md), set the batch size of that feature to let Heme split an ordinary answer. Automatic batching combines small batches when necessary to stay within the available message slots.

For any other method, use `client.partial_result_token()` in a provider. If it returns `.None`, return the whole result in one reply. If the editor offers a token, you may send batches with `client.send_partial_result(move items)?`. Each batch must match the method's partial result type. Send every item in a batch and finish with an empty result of the correct type. The token expires with the request, independently of the work-done token. A collision with an active stream disables partial output. A cancelled request drops its unsent progress. Do not combine this with automatic batching of the same result.

To receive editor progress, register `Handlers.progress`. Its arguments are the service, workspace, `ProgressParams<JsonValue>` and client. Match `event.token` and decode `event.value.decode<T>()` for the expected payload. The token is unrelated to any request ID. Missing or duplicate fields have no effect.

Use `editor.send_progress(.String("scan"), move value)?` in a test. Decode outbound batches with `editor.partial_results(token)?`, which returns one value per message. The [consumer test](../tests/consumer/progress_tests.blood) exercises both directions.

## Bounds and verification

- A connection issues positive numeric IDs from 1 through 2,147,483,647, independently of incoming request IDs. `next_request_id()` reserves a fresh number without opening a call. IDs are never reused. Exhaustion returns `.IdExhausted`.
- Limits are 64 pending requests, 64 progress tokens and 256 queued messages per batch. Checked sends enforce a 16 MiB budget for the current batch. An early flush on the concurrent runner starts a new batch. Method names and retained text tokens are limited to 4,096 UTF-8 bytes. The original diagnostic and window methods and required protocol cleanup can still emit messages after the batch fills.
- `.QueueFull` signals exhausted capacity. `.TooLarge` signals an oversized message or name. Other local failures include `.NotReady`, `.Unsupported`, `.InvalidParams`, `.InvalidProgress` and `.InvalidEdit(reason)`. A rejected send consumes no request ID or pending slot.
- Heme counts the escaped method, parameters and ID before reserving the message buffer. Parameters must encode one JSON object or array and fit within Blood's nesting limit inside the request. The `value` in a progress notification sits one level deeper. Invalid encoding returns `.InvalidParams` and leaves the queue unchanged.
- In tests, read `editor.messages()[i].id` and reply with `respond(id, value)`, `respond_null(id)`, `respond_error(id, code, message)` or `respond_error_with_data(id, code, message, data)`. Each exchange replaces the last-action messages.
- The [bounded model](../verification/client_tests.blood) starts with two pending calls and explores ten inputs across 19 reachable states and 190 transitions, including identifiable malformed termination and ambiguous duplicate IDs. It probes a disposable server copy to identify pending IDs, checks wire effects, and detects a negative control that confuses a string ID with a number. [Wire tests](../heme/session/client_rpc_tests.blood) cover saturation, malformed and oversized recovery, progress token reuse, cancellation, late replies, framing and connection cleanup.

See the [LSP 3.18 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/) for the wire protocol and [Tower LSP Server 0.23.0](https://docs.rs/tower-lsp-server/0.23.0/tower_lsp_server/struct.Client.html) for the corresponding Rust methods.

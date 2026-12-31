# Change the available providers during a session

Use `Handlers.dynamic_providers` when an index, a plug-in or a workspace
setting controls when a feature is available. Heme keeps the handler in
your server and negotiates how to advertise it with each editor.

- By default Heme advertises the handler during `initialize`.
- Select a provider and Heme holds back its static capability if the
  editor supports dynamic registration for that method. Call
  `client.uses_dynamic_registration(.Hover)` in `initialized` or later
  to check the outcome.
- On editors without that support the same handler keeps its static
  capability. Decide what it should return before your index is ready.

## Turn hover on and off

Add this test beside the [README hover server](../README.md#build-your-first-server).
The example installs hover at startup and removes it on a custom notification.
The same calls work in a configuration handler.

```blood
namespace greeting

priv fn start_hover(mut _s: Greeting, _ws: heme.Workspace, mut client: heme.Client) {
    if !client.uses_dynamic_registration(.Hover) { return }
    let scope: Vec<heme.DocumentFilter> = [heme.DocumentFilter { language: .Some("greeting") }]
    if (try client.register_provider("greeting.hover", .Hover, move .Some(move scope))).is_err() {
        client.log_message(.Warning, "Could not request hover registration")
    }
}

priv fn stop_hover(mut _s: Greeting, _ws: heme.Workspace, _p: heme.CustomParams, mut client: heme.Client) {
    if client.registration_active("greeting.hover") {
        let _ = try client.unregister_provider("greeting.hover")
    }
}

test "hover follows the editor's acknowledgement" {
    let handlers = heme.Handlers<Greeting> {
        hover: .Some(hover)
        dynamic_providers: [.Hover]
        initialized: .Some(start_hover)
    }
    handlers.custom_notification("greeting/stopHover", stop_hover)?
    let uri = "untitled:hello"
    let fallback = heme.TestClient.new(move heme.Server.checked(move Greeting {}, handlers.clone())?)?
    assert fallback.capabilities().hover == .Some(true) && fallback.messages().is_empty()
    fallback.shutdown()?

    let server = heme.Server.checked(move Greeting {}, move handlers)?
    let editor = heme.TestClient.with_options(move server, profile: .Modern)?
    assert editor.capabilities().hover.is_none()
    let install = editor.messages()[0]
    assert install.method == "client/registerCapability"
    let id = install.id.get()?
    let item = install.params<heme.RegistrationParams>()?.registrations[0]
    assert item.id == "greeting.hover" && item.method == "textDocument/hover"
    let options = item.options<heme.TextDocumentRegistrationOptions>()?.get()?
    assert options.document_selector.get()?[0].language == .Some("greeting")
    let at = editor.open_at(uri, "greeting", "|Hello")?
    assert (try editor.hover(uri, at)) is .Err(.Rejected { code: -32601, .. })
    editor.respond_null(id)?
    assert editor.hover(uri, at)?.get()?.contents.value == "The Unicode scalar count is 5."
    editor.notify("greeting/stopHover", at)?
    let removal = editor.messages()[0].id.get()?
    assert editor.hover(uri, at)?.is_some()
    editor.respond_null(removal)?
    assert (try editor.hover(uri, at)) is .Err(.Rejected { code: -32601, .. })
    editor.shutdown()?
}
```

## Track the two IDs

The string `"greeting.hover"` names the registration. Pick a distinct
name per registration on the connection. The returned integer identifies
the JSON-RPC call. Use it to match `Handlers.response` or set a
[reply deadline](client.md). A successful send means the request was queued.

| State of that registration | `registration_active(id)` | Can this registration serve requests? |
| --- | --- | --- |
| Installation queued | `false` | No |
| Editor replied `null` to installation | `true` | Yes |
| Removal queued | `true` | Yes |
| Editor replied `null` to removal | `false` | No |

Heme updates the registration before calling `Handlers.response`. An error,
malformed or non-null result, timeout or local cancellation restores the
previous state. A late reply has no effect. When an editor might already
have acted on a cancelled call, coordinate retries with that editor.
Closing a connection drops all its registrations.

While no registration for a negotiated family is active, requests get
`MethodNotFound` before parsing or entering request hooks. Notifications
are ignored. A read already admitted to a worker can finish on its snapshot.
Each registration covers the whole family, including resolvers, hierarchy
calls, token variants and other dependent requests.

## Choose what to register

`client.register_provider(id, provider)` uses the negotiated options, including
triggers, progress, legend and resolve flags. For text methods the default
`documentSelector` is `null`, which lets the editor choose its usual scope.
Pass a list of `DocumentFilter` values to select a language, scheme, pattern
or notebook. The editor matches the selectors. Heme gates the provider as
a whole and still enforces its own `language_ids`. Do any additional access
checks in your application.

| What changes | How to request it |
| --- | --- |
| A text or workspace feature, save event, file operation or workspace folder subscription | Pick a [`DynamicProvider`](../heme/features/dynamic_providers.blood) and use `register_provider`. |
| Commands discovered at runtime | Pick `.ExecuteCommand` and call `register_commands(id, move commands)`. |
| Virtual document schemes discovered at runtime | Pick `.TextDocumentContent` and call `register_content_schemes(id, move schemes)`. |
| Files to watch | Use [`register_watched_files`](watched-files.md) and handle the editor's notifications. |
| Changes to editor settings | Use [`register_configuration`](project.md#keep-settings-and-folders-current) with named sections to track values. An unfiltered subscription can send just a change signal with `settings: null`. |

For commands and content, `register_provider` uses the declared names.
The specialized helpers supply a different set per registration. Names
must be valid, nonempty and distinct across pending and active
registrations of that kind. Only acknowledged names are available.
With an empty static fallback, editors without dynamic support get no
commands or schemes. For open, change and close notifications,
[choose which documents to synchronize](#choose-which-documents-to-synchronize).

## Choose triggers per language

A server can use different completion and signature triggers for each selector. Keep useful defaults in `Handlers` for clients that only accept static capabilities. This example runs in the `initialized` callback. The Python registration inherits the server's triggers. The CSS registration uses `:` to request suggestions and `;` to accept one.

```blood
priv fn install_triggers(mut _s: Mirror, _w: heme.Workspace, mut client: heme.Client) {
    if !client.uses_dynamic_registration(.Completion) { return }
    let css = heme.CompletionRegistrationOptions {
        document_selector: .Some([heme.DocumentFilter { language: .Some("css") }])
        triggers: .Some([":"]), all_commit_characters: .Some([";"])
    }
    let python = heme.CompletionRegistrationOptions {
        document_selector: .Some([heme.DocumentFilter { language: .Some("python") }])
    }
    let _ = try client.register_capability(move [
        heme.Registration.completion("style", css), heme.Registration.completion("source", python)
    ])
}
```

The [complete example](../tests/consumer/completion_tests.blood) opens a file of each language, acknowledges the batch and checks both accepted and rejected characters. For a single registration, use the corresponding client helper.

| Client helper | Options | Character lists |
| --- | --- | --- |
| `register_completion(id, options)` | `CompletionRegistrationOptions` | `triggers`, `all_commit_characters` |
| `register_signature_help(id, options)` | `SignatureHelpRegistrationOptions` | `triggers`, `retriggers` |
| `register_on_type_formatting(id, options)` | `OnTypeFormattingRegistrationOptions` | Required `first` and optional `more` |

All three options accept `document_selector`. For completion and signature help, `.None` inherits a list, `.Some([])` clears it and `.Some(["."])` replaces it. Entries must be distinct single Unicode scalars within each list. For formatting, choose a subset of `Handlers.formatting_triggers`. Providing only `first` selects exactly one trigger. Heme keeps the negotiated resolver and work progress options.

`TestClient` checks dynamic characters against all acknowledged registrations, including ones awaiting removal. It uses the open document's language, URI scheme and notebook identity. It leaves glob matching to the editor. On a real connection the editor decides which selector matches. The server still checks request parameters and its own language filters.

## Submit several changes together

Pass several `Registration` values to `client.register_capability`. Heme
checks the whole batch before queueing it. The managed changes take effect
together when the editor returns `null`. Keep `item.unregistration()` for
a later `client.unregister_capability` batch.

| To register | Use |
| --- | --- |
| A managed provider with its negotiated options | `Registration.provider(id, provider)` |
| A text provider for specific documents | `Registration.provider(id, provider, move selector)` |
| A set of commands | `Registration.commands(id, move commands)` |
| Virtual document URI schemes | `Registration.content_schemes(id, move schemes)` |
| Custom trigger characters | `Registration.completion`, `Registration.signature_help` or `Registration.on_type_formatting` |

For example, this server exposes a preview command and the virtual documents
it produces together. Editors must support dynamic registration for both.

```blood
namespace greeting

priv fn install_preview(mut _s: (), _ws: heme.Workspace, mut client: heme.Client) {
    if !client.uses_dynamic_registration(.ExecuteCommand) ||
        !client.uses_dynamic_registration(.TextDocumentContent) { return }
    let sent = try client.register_capability(move [
        heme.Registration.commands("preview.run", move ["example.preview"])
        heme.Registration.content_schemes("preview.read", move ["preview"])
    ])
    if sent.is_err() { client.log_message(.Warning, "Could not request the preview tools") }
}

test "the preview command and its document scheme become available together" {
    let handlers = heme.Handlers<()> {
        dynamic_providers: [.ExecuteCommand, .TextDocumentContent]
        initialized: .Some(install_preview)
        project: heme.ProjectHandlers {
            execute_command: .Some({ mut _s, _ws, _p, mut _c =>
                .Value(heme.JsonValue.new("preview:/result"))
            })
            text_document_content: .Some(heme.TextDocumentContentProvider {
                schemes: []
                run: { mut _s, _ws, _p, mut _c =>
                    .Value(heme.TextDocumentContentResult { text: "Hello" })
                }
            })
        }
    }
    let server = heme.Server.checked(move (), move handlers)?
    let editor = heme.TestClient.with_options(move server, profile: .Modern)?
    assert editor.messages().len() == 1
    let request = editor.messages()[0].id.get()?
    let action = heme.ExecuteCommandParams { command: "example.preview" }
    assert (try editor.execute_command(action)) is .Err(.Rejected { code: -32601, .. })
    editor.respond_null(request)?
    let uri = editor.execute_command(action)?.decode<str>()?
    assert editor.text_document_content(uri)?.text == "Hello"
    editor.shutdown()?
}
```

For extension methods, use `Registration.new(id, method)` and
`item.set_options(options)`. For methods outside `dynamic_providers`, the generic helpers leave
tracking to your application. A raw `send_request` also bypasses this
tracking. Keep their IDs distinct from managed IDs and avoid advertising
the same method twice for the same selector.

## Choose which documents to synchronize

By default Heme advertises incremental synchronization at startup. Set
`Handlers.dynamic_document_sync` to ask for open, change and close events
for specific languages later. When the editor allows this, the startup
reply disables the static open, change and close subscription. Save options
and notebook synchronization keep their own settings. Older editors get
the usual static behavior.

This test uses the [README server](../README.md#build-your-first-server).
Add it to a sibling test file. The handler requests full text on every
change to a greeting document. Use `.Incremental` to request ranged edits.

```blood
namespace greeting

priv struct Subscription { pending: Option<i64> = .None, active: bool = false }

priv fn subscribe(mut s: Subscription, _ws: heme.Workspace, mut client: heme.Client) {
    if !client.uses_dynamic_document_sync() { return }
    let options = heme.TextDocumentChangeRegistrationOptions {
        document_selector: .Some([heme.DocumentFilter { language: .Some("greeting") }])
        sync_kind: .Full
    }
    if (try client.register_document_sync("greetings", move options)) is .Ok(id) {
        s.pending = .Some(id)
    }
}

priv fn subscribed(mut s: Subscription, _ws: heme.Workspace, reply: heme.ClientResponse, mut _client: heme.Client) {
    if s.pending != .Some(reply.id) { return }
    s.pending = .None
    if reply.is_null() { s.active = reply.method == "client/registerCapability" }
}

test "a greeting subscription starts only when the editor accepts the three methods" {
    let handlers = heme.Handlers<Subscription> {
        dynamic_document_sync: true
        initialized: .Some(subscribe)
        response: .Some(subscribed)
    }
    let server = heme.Server.checked(move Subscription {}, move handlers)?
    let editor = heme.TestClient.with_options(move server, profile: .Modern)?
    assert editor.capabilities().sync.change == heme.TextDocumentSyncKind.None.number()
    assert editor.messages().len() == 1 && !editor.state().active
    let batch = editor.messages()[0].params<heme.RegistrationParams>()?
    assert batch.registrations.len() == 3
    let change = batch.registrations[1].options<heme.TextDocumentChangeRegistrationOptions>()?.get()?
    assert change.sync_kind == .Full
    let id = editor.messages()[0].id.get()?
    editor.respond_null(id)?
    assert editor.state().active
    editor.open("untitled:hello", "greeting", "Hello")?
    editor.replace("untitled:hello", "Hello there")?
    editor.close("untitled:hello")?
}
```

To stop, call `client.unregister_document_sync("greetings")` and store the
returned request ID in `s.pending`. A failed request leaves the old state
intact. Reserve the ID suffixes `/open`, `/change` and `/close` for the
three methods. Keep the IDs unique across the session.

These calls follow the same application-managed lifecycle as file watchers.
The editor applies the selector. Heme still tracks incoming document
lifetimes, including opens and closes in flight during registration.
Use `Handlers.language_ids` to restrict which documents the server accepts.
For a custom `register_capability` batch, `textDocument/didChange` needs
a `documentSelector` (which may be `null`) and an active `syncKind`
(`1` for full text or `2` for incremental changes).

## Subscribe to notebooks after startup

Set `Handlers.dynamic_notebook_sync` when the service should decide when to
subscribe. Heme sends [one registration for the notebook lifecycle](https://github.com/microsoft/language-server-protocol/blob/f0e04f524315ea1e9d431437c6a566abdc1b59cb/_specifications/lsp/3.18/notebookDocument/notebook.md#L384-L398).
It uses the same [notebook selectors, cell languages and save preference](notebooks.md)
as the static capability.

An editor must offer `notebookDocument.synchronization.dynamicRegistration`.
Otherwise Heme keeps the static capability. If negotiation removes every
selector, the server has no notebook subscription to send. Both cases return
`false` from `client.uses_dynamic_notebook_sync()`.

```blood
priv struct NotebookSubscription {
    pending: Option<i64> = .None
    active: bool = false
    saves: u64 = 0
}

priv fn subscribe_notebooks(mut s: NotebookSubscription, _w: heme.Workspace, mut client: heme.Client) {
    if !client.uses_dynamic_notebook_sync() { return }
    if (try client.register_notebook_sync("lab-notebooks")) is .Ok(id) {
        s.pending = .Some(id)
    }
}

priv fn notebook_response(mut s: NotebookSubscription, _w: heme.Workspace,
    reply: heme.ClientResponse, mut _client: heme.Client) {
    if s.pending != .Some(reply.id) { return }
    s.pending = .None
    if reply.is_null() { s.active = reply.method == "client/registerCapability" }
}

priv fn lab_server() -> heme.Server<NotebookSubscription> fails { heme.RegistrationError } {
    let handlers = heme.Handlers<NotebookSubscription> {
        dynamic_notebook_sync: true
        language_ids: ["python"]
        notebooks: heme.NotebookHandlers {
            notebook_types: ["lab"]
            did_save: .Some({ mut s, _ctx, mut _client => s.saves += 1 })
        }
        initialized: .Some(subscribe_notebooks)
        response: .Some(notebook_response)
    }
    heme.Server.checked(move NotebookSubscription {}, move handlers)?
}
```

The ID `"lab-notebooks"` names the subscription. The numeric request ID
identifies the reply. Match it before updating the application's state.
To stop, call `client.unregister_notebook_sync("lab-notebooks")` and save
its request ID in `pending`. A failed request leaves the previous active
state intact. Reserve the subscription ID until the editor accepts removal.

Heme still processes notifications already in flight. A late close releases
the notebook and its cells. Ordinary text synchronization has an independent
setting. The [consumer test](../tests/consumer/notebooks_tests.blood) covers
a successful subscription, a rejected one and the static fallback.

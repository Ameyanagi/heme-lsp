# Resolve Completions and Code Actions Later

Send a short list first and compute expensive properties when the user selects an entry. Heme supports `completionItem/resolve` and `codeAction/resolve`. Providers that return complete results need no changes.

## Defer completion properties

Attach typed data to the item, name the properties to compute later and register a resolver next to the completion provider.

```blood
@derive(std.Json)
priv struct SymbolRef { id: u64 }

priv fn complete(mut _state: Index, _ctx: heme.Context, _at: heme.Position, _why: heme.CompletionTrigger,
    mut _client: heme.Client)
    -> heme.Answer<heme.CompletionList> {
    let item = heme.CompletionItem { label: "Map", kind: .Class }
    item.resolve_with(SymbolRef { id: 42 }, .{ documentation: true, additional_edits: true })
    .Value(heme.CompletionList { items: [move item] })
}

priv fn finish(mut _state: Index, _ctx: heme.Context, item: heme.CompletionItem, mut _client: heme.Client)
    -> heme.Answer<heme.CompletionResolution> {
    let .Ok(.Some(symbol)) = try item.data<SymbolRef>() else { return .Empty }
    let top = heme.Position { line: 0, character: 0 }
    .Value(heme.CompletionResolution {
        documentation: if item.defers.documentation { .Some("Symbol ${symbol.id}") } else { .None }
        additional_edits: [heme.TextEdit { range: heme.Range { start: top, end: top }, new_text: "import Map\n" }]
    })
}
```

Set `completion: .Some(complete)` and `resolve_completion: .Some(finish)` in `Handlers<Index>`. The [consumer test](../tests/consumer/resolution_tests.blood) runs this provider in editors with and without lazy edits.

| Offer | Defers | If the editor cannot resolve a property |
| --- | --- | --- |
| `item.resolve_with(data, .{ ... })` | The named `detail`, `documentation`, `additional_edits` and `command` | Heme calls the resolver [while it answers the list](#editors-that-cannot-resolve-a-property) |
| `item.set_data(data)` | `detail` and `documentation` | The item stays as offered. The resolver is not called for the list |
| `item.resolve_with(data, .{})` | Nothing | The item is complete in every editor. It keeps no data and the resolver is never called |

The last call decides. `set_data` after `resolve_with` withdraws the earlier promises. To compute the promises, pass them as one value, for example `.{ additional_edits: needs_import }`. Do not set `item.defers` yourself in a provider. Promises without data reject the list with `-32603` in every editor, and the message names `resolve_with`. If the resolver needs no key, pass any value, such as the label.

Use [`Handlers.completion_resolve_fields`](completion.md#run-on-a-worker) to limit what any item can defer. Choose at least one field and register `resolve_completion`. The declaration restricts both `ctx.can_defer` and the properties the resolver receives. `set_data` keeps only the declared text fields the editor can request. A promise outside the declaration rejects the list even when the item already has a fallback.

`documentation` also covers `markdown`. In the resolver, `item.defers` holds the properties that this call can deliver, so check it before expensive work. Heme ignores the other promised properties and any text that was not promised.

A resolver that returns additional edits or a command that the item did not promise is an error, unless they equal those in the offer. Otherwise they would be lost in some editors. The message names `resolve_with`.

The return type has no label, filter, order or primary edit because the protocol forbids changing them. An omitted property keeps its current value. A value that you set on the item is the fallback: an editor that can resolve the property gets the new value, and any other editor keeps yours. So nonempty `additional_edits` replace the edits offered earlier, which the resolver receives in `item.additional_edits`. Include them again if they still apply. `.Empty` returns the whole item unchanged. See [rich completion items](completion.md) for the fallbacks of each property.

Additional edits change other parts of the same document, for example to add an import. They must use exact positions, and must not overlap or share a start with each other or with `text_edit`. Without a `text_edit`, only the editor knows the primary range, so Heme checks just the additional edits. These rules also apply to `additional_edits` in an immediate item.

### Migrate from set_data

Earlier versions let `set_data` defer every property.

- If the resolver returns only `detail`, `documentation` or `markdown`, change nothing. If that text must also appear in an editor without lazy text, use `resolve_with`.
- If it returns additional edits or a command, replace `item.set_data(data)` with `item.resolve_with(data, .{ additional_edits: true, command: true })` and name the text it returns too.
- If you set `item.defers` directly, call `resolve_with` instead. Reading `item.defers` in the resolver does not change.
- If you called `resolve_with(data, .{})` to defer text, use `set_data(data)`. An empty promise now defers nothing.
- If you call `set_data` after `resolve_with` to change only the data, call `resolve_with` again with the same properties.
- Remove `ctx.can_defer` checks that only chose between a deferred and an immediate value. They still work.

## Defer an action's edit or command

Say what the resolver will supply when you offer the action.

| Offer | The resolver can return |
| --- | --- |
| `heme.CodeAction.deferred(title, data)` | `.Edit` |
| `heme.CodeAction.deferred_command(title, data)` | `.Command` |
| `heme.CodeAction.deferred(title, data).deferring(.EditOrCommand)` | `.Edit`, `.Command` or `.EditAndCommand` |

These are quick fixes. Use `deferred_for(kind, title, data)` or `deferred_command_for(kind, title, data)` for another kind.

Register `resolve_code_action`. It receives a `heme.DeferredAction` with the title, kind, `defers` and `data<T>()`, then a `mut heme.Client`. It returns `heme.Answer<heme.ActionResolution>`.

```blood
priv fn offer(mut _state: Index, ctx: heme.Context, at: heme.Range, _why: heme.CodeActionContext, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.CodeAction>> {
    let actions: Vec<heme.CodeAction> = [heme.CodeAction.deferred_command("Run this test", at)]
    if ctx.supports_action_edits() {
        actions.push(heme.CodeAction.deferred("Extract function", at).deferring(.EditOrCommand))
    }
    .Value(move actions)
}

priv fn finish(mut _state: Index, ctx: heme.Context, action: heme.DeferredAction, mut _client: heme.Client)
    -> heme.Answer<heme.ActionResolution> {
    let .Ok(.Some(at)) = try action.data<heme.Range>() else { return .Empty }
    if action.defers is .Command {
        let run = heme.Command { title: "Run test", command: "index.runTest" }
        run.add_argument(at)
        return .Value(.Command(move run))
    }
    let rename = heme.Command { title: "Name the function", command: "index.rename" }
    .Value(.EditAndCommand { edit: ctx.document.edit(at, "extracted()"), command: rename })
}
```

Heme validates the edit against the current versions exactly as it does for an [immediate action](actions.md#build-and-verify-edits). It checks the command like an [attached command](command-actions.md#safety-invariants). If either part is invalid, or the action did not promise it, the request fails and the editor receives neither. The editor applies the edit first and then runs the command. Heme never runs it.

No check of lazy support is necessary. When the editor cannot resolve every promised part, Heme calls the resolver while answering the original request and sends a complete action. It skips actions excluded by the requested kinds. `.Empty` then removes the choice. In a later resolution request `.Empty` returns `-32803`, because an editor treats an incomplete action as a success.

A deferred command also works in an editor without versioned edits. Heme withholds `.Edit` and `.EditOrCommand` actions there, because it cannot know in advance that the resolver needs no edit. Offer `deferred_command` instead when `ctx.supports_action_edits()` is false.

Use `with_command` to attach a known command to a deferred edit. An action that defers a command cannot already carry an edit or a command. Heme rejects that action as invalid, because some editors skip resolution when an edit is present. Defer both parts instead. Disabled actions, and actions with an immediate edit, never carry data or reach the resolver.

## Capabilities

| Property | Requirements |
| --- | --- |
| `detail`, `documentation` | Both completion handlers, and the property in `completionItem.resolveSupport.properties` |
| `additionalTextEdits`, `command` of a completion item | The same, and the editor is not Neovim |
| `edit` of an action | Both action handlers, literal support, versioned `documentChanges`, `codeAction.dataSupport`, and `edit` in `codeAction.resolveSupport.properties` |
| `command` of an action | Both action handlers, literal support, `codeAction.dataSupport`, and `command` in `codeAction.resolveSupport.properties` |

`edit` and `command` are negotiated separately. An `.EditOrCommand` action is lazy only if the editor can resolve both. `ctx.can_defer(.ActionEdit)` and `ctx.can_defer(.ActionCommand)` report the two decisions.

An editor that does not declare `resolveSupport` can resolve only `detail` and `documentation`. This is the [LSP default](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_completion), and editors older than 3.16 rely on it. It also applies if `completionItem`, `completion` or `textDocument` is absent or null. Such an editor gets plain text unless it lists Markdown in `documentationFormat`. A malformed or duplicate declaration is not absent. It turns off the feature it describes. Heme advertises `resolveProvider` only if at least one property qualifies. Otherwise the method returns `-32601` and completion data is not sent. `ctx.can_defer(field)` reports the same decision to a provider. An item without any property left to resolve has no data.

## Editors that cannot resolve a property

`resolve_with` works in every editor. Heme calls the resolver while it answers the list request for each item that promises a property which the editor cannot resolve and which the item does not have yet. It adds only those properties. The rest stay lazy. VS Code, for example, resolves the import of an item later but gets its command in the list.

- Heme checks the whole list first. An [invalid item](completion.md#validation) rejects it without any resolver call.
- A promise without a registered `resolve_completion` also rejects the list, unless the item already has the value.
- It checks for a cancellation before each item and then stops without a warning.
- If the resolver returns `.Empty`, the item stays as offered.
- If it returns `CONTENT_MODIFIED`, `REQUEST_CANCELLED` or `SERVER_CANCELLED`, Heme stops at once and answers the list request with that error, its message and its data. It logs no warning. If the editor has cancelled the request, the reply is always `-32800`.
- If it returns any other error, an invalid edit or command, or one that was not promised, that item stays as offered and the others are still sent. Heme logs one warning for the list with the count and the first reason.

This costs one resolver call for each such item, and again each time the editor asks for the list. For a long list or a slow resolver, defer only what the item needs, and set cheap values directly.

Neovim cannot resolve additional edits or a command, although it declares both. It inserts an accepted item first and resolves it afterwards. The document has then changed, so Heme [rejects the request](#identity-checks). Heme recognizes the client names `Neovim` and `nvim` in any case and ignores the version, because 0.11.6 and 0.13.0 both work this way. The rule also covers completion plugins, which report the same name. A client without a name keeps the properties it declares.

| Completion behavior | Neovim 0.11.6 | Neovim 0.13.0 |
| --- | --- | --- |
| Declares | `additionalTextEdits`, `command` | The same, `documentation` and `detail` |
| Lazy with Heme | Nothing, so there is no `resolveProvider` and lists have all promised properties | `documentation` and `detail` |
| Resolves | After it inserts the accepted item | The same, and when an item is selected |

In 0.13.0, lazy documentation appears if selecting an item does not change the text, as with `<Down>`. `<C-n>` inserts the selected word, so the request is stale and Neovim shows the error instead. Set `documentation` immediately if it must always appear. Accepting an item with lazy text but no additional edits also sends a stale request there. Neovim shows that error once and still runs the item's own command.

Lazy code actions are not affected, because Neovim resolves them before it changes the text.

## Identity checks

A resolve request does not name its document. Heme wraps provider data with the snapshot's connection-local revision, its version and a checksum of the URI, data and fields that must stay the same. Provider data is stored as a string, so 64-bit integers survive editors that use JavaScript numbers. Items in one list can [share the revision and version](completion.md#large-lists). The checksum of a completion item also covers the properties it defers. The checksum of an action also covers its command and the parts it defers. Treat the `data` of a returned item as opaque outside a resolver.

| Response | Cause |
| --- | --- |
| `-32801` | The original document changed, closed or was reopened, or an action's edit target is stale |
| `-32602` | A field is missing, duplicated, malformed or different from the offer, the returned additional edits are not valid for the document, the returned command is malformed or has a blank identifier, the data did not come from this feature, the item promises nothing that this editor can resolve, an action came back with a tag that this editor cannot have received, or an action that defers a command came back with an edit, a command or the preferred flag |
| `-32803` | A deferred action is no longer available |
| `-32603` | The resolver returned an invalid edit, a completion command with a blank identifier, an invalid action command, or an edit or command that the item or action did not promise |

Editors parse a command's `arguments` and write them again, so Heme compares their values and not their spelling. Key order, whitespace, string escapes and number forms such as `1.0`, `1` and `10e-1` make no difference. Neither does the sign of zero. Everything else does, including array order, Unicode normalization, and the presence, order and values of duplicate keys. Numbers are compared exactly. An editor that rounds a 64-bit integer to a JavaScript number has changed the command, and gets `-32602`. Send such integers as strings.

Always resolve the original offer. Once an action has its deferred command, Heme cannot distinguish that command from an injected one. An entry without data is returned byte for byte, after the same checks of its command and of an action's tags. Resolved responses also preserve unknown properties and data. A repeated `edit` key, including an escaped spelling of the same key, is invalid.

The 16 MiB message limit includes the response ID and JSON escaping. It applies to the entire resolved item or action, including edits to other files. Heme counts only the fields that survive replacement. If the result is too large, the editor receives `-32603` before Heme allocates a buffer for it. See the [resolution boundary tests](../heme/features/resolution_cost_tests.blood).

The checksum detects stale, mixed-up and altered fields. It is **not a signature**, because a client can compute it. Detail, documentation, additional edits, a completion item's command, an action's tags, diagnostics and the preferred flag are not covered. Heme checks returned additional edits against the document before calling the resolver. It also checks the shape and identifier of a returned completion command, but not whether it is the command that was offered. An editor may drop the command or the tags, or send null. It rejects a returned action whose diagnostics carry malformed markup, or any markup or tag the editor did not negotiate. Treat decoded data as untrusted input, and check it against `ctx.document`. Never use it to authorize access to a file or another resource.

Any later edit makes an offer stale, including typing that an editor uses to filter an open completion list. Set `is_incomplete: true` if documentation must remain available while the user types. The editor then asks for a new list.

## Test it

`TestClient` advertises every property above. Pass returned entries to `resolve_completion(item)` and `resolve_action(action)`. Use `action.is_deferred()` to see whether an edit or command is missing. `apply_action` refuses an unresolved action. See the [wire tests](../heme/features/resolution_tests.blood) for capability, staleness and malformed input cases, the [deferred completion tests](../heme/features/deferred_completion_tests.blood) for every combination of support and promised properties, and the [action matrix](../heme/features/action_resolution_tests.blood) for each combination of client support and deferred parts.

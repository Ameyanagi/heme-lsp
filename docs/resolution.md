# Resolve Completions and Code Actions Later

Send a short list first and compute expensive properties when the user selects an entry. Heme supports `completionItem/resolve` and `codeAction/resolve`. Providers that return complete results need no changes.

## Defer completion properties

Attach typed data to the item and register a resolver next to the completion provider.

```blood
@derive(std.Json)
priv struct SymbolRef { id: u64 }

priv fn complete(mut _state: Index, ctx: heme.Context, _at: heme.Position, _why: heme.CompletionTrigger,
    mut _client: heme.Client)
    -> heme.Answer<heme.CompletionList> {
    let item = heme.CompletionItem { label: "Map", kind: .Class }
    if ctx.can_defer(.Documentation) {
        item.set_data(SymbolRef { id: 42 })
    } else {
        item.documentation = .Some("A key-value table")
    }
    .Value(heme.CompletionList { items: [move item] })
}

priv fn describe(mut _state: Index, _ctx: heme.Context, item: heme.CompletionItem,
    mut _client: heme.Client)
    -> heme.Answer<heme.CompletionResolution> {
    let .Ok(.Some(symbol)) = try item.data<SymbolRef>() else { return .Empty }
    .Value(heme.CompletionResolution { documentation: .Some("Symbol ${symbol.id}") })
}
```

Set `completion: .Some(complete)` and `resolve_completion: .Some(describe)` in `Handlers<Index>`. A resolver can return `detail`, `documentation`, `markdown`, `additional_edits` and `command`. See [rich completion items](completion.md) for their fallbacks. Its return type has no label, filter, order or primary edit because the protocol forbids changing them. An omitted property keeps its current value. A nonempty `additional_edits` replaces the edits offered earlier, which the resolver receives in `item.additional_edits`. Include them again if they still apply. `.Empty` returns the whole item unchanged.

Additional edits change other parts of the same document, for example to add an import. They must use exact positions, and must not overlap or share a start with each other or with `text_edit`. Without a `text_edit`, only the editor knows the primary range, so Heme checks just the additional edits. These rules also apply to `additional_edits` in an immediate item.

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
| `detail`, `documentation`, `additionalTextEdits`, `command` | Both completion handlers, and the property in `completionItem.resolveSupport.properties` |
| `edit` of an action | Both action handlers, literal support, versioned `documentChanges`, `codeAction.dataSupport`, and `edit` in `codeAction.resolveSupport.properties` |
| `command` of an action | Both action handlers, literal support, `codeAction.dataSupport`, and `command` in `codeAction.resolveSupport.properties` |

`edit` and `command` are negotiated separately. An `.EditOrCommand` action is lazy only if the editor can resolve both. `ctx.can_defer(.ActionEdit)` and `ctx.can_defer(.ActionCommand)` report the two decisions.

An editor that does not declare `resolveSupport` can resolve only `detail` and `documentation`. This is the [LSP default](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_completion), and editors older than 3.16 rely on it. It also applies if `completionItem`, `completion` or `textDocument` is absent or null. Such an editor gets plain text unless it lists Markdown in `documentationFormat`. A malformed or duplicate declaration is not absent. It turns off the feature it describes. Heme advertises `resolveProvider` only if at least one property qualifies. Otherwise the method returns `-32601` and completion data is not sent. `ctx.can_defer(field)` reports the same decision to a provider. If a resolver returns a completion property the editor did not list, Heme omits it. It logs a warning for skipped edits and commands.

## Identity checks

A resolve request does not name its document. Heme wraps provider data with the snapshot's connection-local revision, its version and a checksum of the URI, data and fields that must stay the same. Provider data is stored as a string, so 64-bit integers survive editors that use JavaScript numbers. Items in one list can [share the revision and version](completion.md#large-lists). The checksum of an action also covers its command and the parts it defers. Treat the `data` of a returned item as opaque outside a resolver.

| Response | Cause |
| --- | --- |
| `-32801` | The original document changed, closed or was reopened, or an action's edit target is stale |
| `-32602` | A field is missing, duplicated, malformed or different from the offer, the returned additional edits are not valid for the document, the returned command is malformed or has a blank identifier, the data did not come from this feature, or an action that defers a command came back with an edit, a command or the preferred flag |
| `-32803` | A deferred action is no longer available |
| `-32603` | The resolver returned an invalid edit, a completion command with a blank identifier, an invalid action command, or a part that the action did not promise |

Editors parse a command's `arguments` and write them again, so Heme compares their values and not their spelling. Key order, whitespace, string escapes and number forms such as `1.0`, `1` and `10e-1` make no difference. Neither does the sign of zero. Everything else does, including array order, Unicode normalization, and the presence, order and values of duplicate keys. Numbers are compared exactly. An editor that rounds a 64-bit integer to a JavaScript number has changed the command, and gets `-32602`. Send such integers as strings.

Resolve an offered action, not an action that already has its resolved command. Heme cannot tell that command from an injected one. An entry without data is returned byte for byte, after the same check of its command. Resolved responses keep unknown properties and data byte for byte too.

The checksum detects stale, mixed-up and altered fields. It is **not a signature**, because a client can compute it. Detail, documentation, additional edits, a completion item's command, diagnostics and the preferred flag are not covered. Heme checks returned additional edits against the document before calling the resolver. It also checks the shape and identifier of a returned completion command, but not whether it is the command that was offered. An editor may drop the command or send null. It rejects a returned action whose diagnostics carry malformed markup, or any markup the editor did not negotiate. Treat decoded data as untrusted input, and check it against `ctx.document`. Never use it to authorize access to a file or another resource.

Any later edit makes an offer stale, including typing that an editor uses to filter an open completion list. Set `is_incomplete: true` if documentation must remain available while the user types. The editor then asks for a new list.

## Test it

`TestClient` advertises every property above. Pass returned entries to `resolve_completion(item)` and `resolve_action(action)`. Use `action.is_deferred()` to see whether an edit or command is missing. `apply_action` refuses an unresolved action. See the [wire tests](../heme/features/resolution_tests.blood) for capability, staleness and malformed input cases, and the [action matrix](../heme/features/action_resolution_tests.blood) for each combination of client support and deferred parts.

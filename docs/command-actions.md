# Command-Backed Code Actions

A `heme.CodeAction` can carry a versioned `WorkspaceEdit`, a typed `heme.Command`, or an edit followed by a command. Deferred actions can also carry an attached command. `heme.Command` uses `heme.JsonValue` arguments and is shared with code lenses and `workspace/executeCommand`.

## Construct actions

Build a `heme.Command` with typed arguments using `add_argument` or `set_arguments`, then construct the action with the helper that matches the workflow:

```blood
let inspect = heme.Command { title: "Show references", command: "lang.showRefs" }
inspect.add_argument(ctx.document.uri())
inspect.add_argument(selection)

// Command-only quick fix (action title defaults to command.title)
let cmd_only = heme.CodeAction.command(move inspect)

// Command-only action for a specific kind
let source_cmd = heme.CodeAction.command_for("source.audit", heme.Command {
    title: "Audit file", command: "lang.audit"
})

// Versioned edit followed by a command
let follow = heme.Command { title: "Jump to import", command: "lang.jump" }
follow.add_argument(ctx.document.uri())
let edit_then_cmd = heme.CodeAction.quick_fix("Add import", ctx.document.edit(span, "import foo\n"))
    .with_command(move follow)

// Deferred edit followed by a command (edit computed in Handlers.resolve_code_action)
let deferred_cmd = heme.CodeAction.deferred("Organize imports", span)
    .with_command(heme.Command { title: "Refresh outline", command: "lang.refresh" })
```

Other helpers:
- `CodeAction.edit_for(kind, title, edit)` builds an edit-only action for a non-`quickfix` kind.
- `action.set_command(move cmd)` attaches a command in place.
- `CodeAction.disabled` and `CodeAction.disabled_for` stay unavailable and strip any edit or command.

## Safety invariants

- **Never silently drop edits or commands.** An action carrying an edit (immediate or deferred) plus a command is never downgraded to a command-only action when an editor lacks versioned edits or when resolution fails. Conversely, an action with an invalid command is rejected rather than emitting its edit alone.
- **No automatic execution.** Returning a `CodeAction` or resolving `codeAction/resolve` never invokes `Handlers.project.execute_command`. Command-backed actions never emit `"isPreferred": true` on the wire, preventing editors from auto-applying commands.
- **Tamper-checked resolution.** When a deferred action is offered with `data`, Heme seals its `title`, `kind`, `data` and optional `command` (including tooltip and typed arguments) against the document snapshot. On `codeAction/resolve`, any client-injected, removed, replaced or altered command, or an injected `"isPreferred": true`, is rejected with `-32602` (`INVALID_PARAMS`) before the resolver runs. Arguments are [compared by value](resolution.md#identity-checks), so an editor can reorder object keys or write `1.0` as `1`. Send integers beyond 2^53 as strings, because many editors round them. If the resolver returns `.Empty`, Heme responds with `-32803` (`REQUEST_FAILED`) rather than leaving the attached command without its edit.
- **Command validation.** Command titles and tooltips must be non-empty single-line labels. Command identifiers must be non-empty single-line strings with no leading or trailing whitespace. Command identifiers may name either editor commands or server commands registered in `Handlers.project.commands`.

## Client capability negotiation and legacy `Command[]`

| Client capabilities | `legacy_code_actions: false` (default) | `legacy_code_actions: true` |
| --- | --- | --- |
| `codeActionLiteralSupport` + `documentChanges: true` | Full `CodeAction` literals (`CodeActionOptions`) | Full `CodeAction` literals (`CodeActionOptions`) |
| `codeActionLiteralSupport` + `documentChanges: false` | Disabled (`-32601`) | Command-only and disabled literals (`CodeActionOptions`, no `resolveProvider`) |
| No `codeActionLiteralSupport` (legacy client) | Disabled (`-32601`) | `codeActionProvider: true`, returns `Command[]` for command-only actions |
| Malformed `codeAction` or `codeActionLiteralSupport` | Disabled (`-32601`) | Disabled (`-32601`) |

Leaving `Handlers.legacy_code_actions` at its default (`false`) ensures edit-focused providers are not advertised to legacy or edit-incapable clients. Opt in with `legacy_code_actions: true` only when the provider offers command-only actions useful on older editors.

Providers can inspect the negotiated mode via `ctx.supports_action_edits()` and `ctx.supports_action_literals()` to skip building edits for legacy clients. Even without those checks, Heme filters out edit-carrying actions rather than dropping their edits, and continues to enforce `context.only` and `source`/`notebook` explicit-request filters.

## Testing with `TestClient`

- `client.code_actions(uri, range)` / `code_actions_with(...)` return `Option<Vec<CodeActionResult>>`, preserving `action.command` and `action.has_edit()`.
- `client.apply_action(action)` applies only the versioned edit; it refuses disabled, unresolved deferred, and command-only actions, and never executes `action.command` automatically.
- `client.execute_action_command(action)` explicitly dispatches `action.command` through `workspace/executeCommand` (refusing disabled, unresolved deferred, or command-free actions).
- For legacy clients initialized via `TestClient.with_options` (e.g. `capabilities_json: .Some("{}")`), check `client.capabilities().code_actions` with `.is_legacy()` and request `Command[]` via `client.legacy_code_actions(uri, range)` or `legacy_code_actions_with(...)`.

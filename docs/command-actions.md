# Command-Backed Code Actions

A `heme.CodeAction` can carry a versioned `WorkspaceEdit`, a typed `heme.Command`, or an edit followed by a command. Deferred actions can also carry an attached command, or compute their command when the user selects them. `heme.Command` uses `heme.JsonValue` arguments and is shared with code lenses and `workspace/executeCommand`.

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

// Command computed in Handlers.resolve_code_action
let late_cmd = heme.CodeAction.deferred_command("Run this test", span)

// Edit, command or both computed there
let late_both = heme.CodeAction.deferred("Extract function", span).deferring(.EditOrCommand)
```

See [deferred actions](resolution.md#defer-an-actions-edit-or-command) for the resolver.

Other helpers:
- `CodeAction.edit_for(kind, title, edit)` builds an edit-only action for a non-`quickfix` kind.
- `action.set_command(move cmd)` attaches a command in place.
- `CodeAction.disabled` and `CodeAction.disabled_for` stay unavailable and strip any edit or command.

## Safety invariants

- **Never silently drop edits or commands.** An action carrying an edit (immediate or deferred) plus a command is never downgraded to a command-only action when an editor lacks versioned edits or when resolution fails. Conversely, an action with an invalid command is rejected rather than emitting its edit alone.
- **No automatic execution.** Returning a `CodeAction` or resolving `codeAction/resolve` never invokes `Handlers.project.execute_command`. Actions with an attached or deferred command never emit `"isPreferred": true` on the wire, preventing editors from auto-applying commands.
- **Tamper-checked resolution.** When a deferred action is offered with `data`, Heme seals its `title`, `kind`, `data`, the parts it defers and its optional `command` (including tooltip and typed arguments) against the document snapshot. On `codeAction/resolve`, any client-injected, removed, replaced or altered command, or an injected `"isPreferred": true`, is rejected with `-32602` (`INVALID_PARAMS`) before the resolver runs. Arguments are [compared by value](resolution.md#identity-checks), so an editor can reorder object keys or write `1.0` as `1`. Send integers beyond 2^53 as strings, because many editors round them. If the resolver returns `.Empty`, Heme responds with `-32803` (`REQUEST_FAILED`) rather than leaving the attached command without its edit.
- **Checked results.** A resolver can return only the parts that the action promised. An unexpected edit or command, or an invalid part, fails the whole request with `-32603`.
- **Command validation.** Command titles and tooltips must be non-empty single-line labels. Command identifiers must be non-empty single-line strings with no leading or trailing whitespace. Command identifiers may name either editor commands or server commands registered in `Handlers.project.commands`.

## Client capability negotiation and legacy `Command[]`

| Client capabilities | `legacy_code_actions: false` (default) | `legacy_code_actions: true` |
| --- | --- | --- |
| `codeActionLiteralSupport` + `documentChanges: true` | Full `CodeAction` literals (`CodeActionOptions`) | Full `CodeAction` literals (`CodeActionOptions`) |
| `codeActionLiteralSupport` without `documentChanges: true` | Commands, supported disabled literals and opted-in local fixes | Commands, supported disabled literals and opted-in local fixes |
| No `codeActionLiteralSupport` (legacy client) | Disabled (`-32601`) | `codeActionProvider: true`, returns `Command[]` for command-only actions |
| Malformed `codeAction` or `codeActionLiteralSupport` | Disabled (`-32601`) | Disabled (`-32601`) |

A command-only choice works with any editor that accepts action literals. This includes a deferred command, which Heme computes immediately unless the editor can [resolve it later](resolution.md#capabilities). A legacy `Command[]` list also gets a deferred command immediately. An editor without versioned edit support can receive an [opted-in local fix](actions.md#offer-a-local-fix-without-version-support). Heme still withholds actions that combine an edit with a command, deferred edits and `.EditOrCommand` actions. Heme sends a disabled choice with an empty workspace edit `{}` if the editor supports explanations. Use `legacy_code_actions: true` to serve bare `Command[]` on older editors.

Check `ctx.supports_action_edits()` before computing versioned edits and `ctx.supports_action_literals()` before building explanations. Heme filters the complete action if it requires an unsupported edit. The `context.only` and `source`/`notebook` filters still apply.

## Testing with `TestClient`

- `client.code_actions(uri, range)` / `code_actions_with(...)` return `Option<Vec<CodeActionResult>>`, preserving `action.command` and `action.has_edit()`.
- `client.apply_action(action)` applies the captured edit. It refuses disabled, unresolved deferred and command-only actions and never executes `action.command` automatically.
- `client.execute_action_command(action)` explicitly dispatches `action.command` through `workspace/executeCommand` (refusing disabled, unresolved deferred, or command-free actions).
- For legacy clients initialized via `TestClient.with_options` (e.g. `capabilities_json: .Some("{}")`), check `client.capabilities().code_actions` with `.is_legacy()` and request `Command[]` via `client.legacy_code_actions(uri, range)` or `legacy_code_actions_with(...)`.

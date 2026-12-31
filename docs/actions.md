# Offer a Quick Fix

Run the [Notes example](../README.md#try-the-included-vs-code-example) and put the caret on `TODO`. Choose **Quick Fix → Mark task as done**. The server offers a change to `DONE`. The editor applies the edit, sends the new text and clears the warning after analysis. One Undo restores the marker and the warning. Select several lines to mark all complete tasks in that selection together. Undo restores the entire selection in one step. The example also accepts a selection ending at column zero just beyond the final line. Heme normalizes that endpoint to the actual end of the document.

## Implement a handler

The [complete Notes service](../example/main.blood) registers `code_actions: .Some(quick_fixes)` on `heme.Handlers<Notes>`. The function receives service state, a `heme.Context`, a selection, a `heme.CodeActionContext` and a `mut heme.Client`. A caret has an empty selection. Return `heme.Answer<Vec<heme.CodeAction>>`.

1. Check `request.allows("quickfix")` before computing expensive choices. A request for `quickfix` includes `quickfix.spelling`. A request for `quick` does not.
2. Locate the problem in `ctx.document`. Match the selection to the actual token. Recheck all assumptions even when a diagnostic includes data returned from your own server.
3. Construct a `heme.CodeAction` with a short `title` and `edit: ctx.document.edit(range, "DONE")`. Attach the current diagnostics the choice resolves. Leave `is_preferred` false when the user must decide.
4. Return `.Value([])` when no choice is appropriate. Applying an action is the editor's decision. Wait for the next `analyze` call before updating any index.

The default advertised kind is `quickfix`. To implement other kinds, list the families in `Handlers.code_action_kinds` and set each action's `kind`. Use dot-separated names such as `refactor.extract`. Names with empty segments, whitespace or control characters are invalid. Heme removes duplicate and malformed registrations. An explicit list with no valid entries disables the provider. Heme filters responses by `context.only`. File-wide `source` and `notebook` actions need an explicit filter. A client may ask automatically as the caret moves. Check `request.trigger` and avoid expensive analysis for speculative requests.

## Build and verify edits

| Operation | Use |
| --- | --- |
| `doc.edit(range, "text")` | Replace one range. Use an empty range to insert, or empty text to delete. |
| `doc.edits(move replacements)` | Replace several spans of one original snapshot using `heme.TextEdit` values. |
| `workspace_edit.add(other, move replacements)` | Add another open document once. See the [two-document example](../tests/consumer/actions_tests.blood). |
| `doc.apply_edits(move replacements)?` | Preview simultaneous edits as a new string. The source snapshot stays unchanged. |
| `ctx.workspace.prepare_edit(move edit)?` | Check targets, versions, ranges and overlap explicitly. The server does this for every action it returns. |

Use an exact range from `doc.range` or `doc.line_range`. Each range uses the negotiated position encoding. Keep all coordinates relative to the original document. Multiple inserts at the same point retain their original order. Put a replacement at that point after any inserts. See the [edit contract](architecture.md#provider-edits) for ordering and limits.

Read `request.diagnostics` as optional hints. Other extensions can supply a numeric or string code, an earlier range or unrelated data. Use `d.data<T>()` with a type that implements `std.Json`, and handle absent or invalid data. `d.message` always holds the text. If the client sent a Markdown message, `d.markdown` is set and both fields hold its source. Heme never renders it, so treat it as untrusted input. A malformed individual hint is skipped, including one whose message has an unknown markup kind or a repeated property. Null data means no attachment. Null `only` or `triggerKind` fields get the same defaults as absent values.

You can check `d.tags.contains(.Unnecessary)`, read the rule link in `d.code_description` and examine `d.related_information` before inspecting the live text with `ctx.document.slice(d.range)`. Heme ignores unknown tags, malformed related entries and a link without a diagnostic code. Verify the current document before editing, even if the diagnostic originally came from your server.

After checking a hint, use `action.diagnostics.push(d.to_diagnostic(.Hint))` to associate it with the fix. The argument supplies a severity only if the editor omitted one. It defaults to `.Error`. Heme adapts the returned finding to the editor's display capabilities. For the reverse direction, use `finding.reported()` when [testing a Quick Fix](../tests/consumer/actions_tests.blood).

## Offer a local fix without version support

Use `ctx.local_quick_fix` for a plain text change in the document that the
editor asked about. It uses the editor's version when available. On an
editor that accepts action literals but lacks `documentChanges`, it opts
into the unversioned [`changes` map](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspaceEdit).

```blood
namespace downstream

priv fn replace_todo(mut _state: (), ctx: heme.Context, selection: heme.Range,
    request: heme.CodeActionContext, mut _client: heme.Client) -> heme.Answer<Vec<heme.CodeAction>> {
    if !ctx.supports_local_action_edits() || !request.allows("quickfix") { return .Value([]) }
    if ctx.document.slice(selection) != .Some("TODO") { return .Value([]) }
    let change = heme.TextEdit { range: selection, new_text: "DONE" }
    .Value([ctx.local_quick_fix("Mark task done", move [move change])])
}
```

Only use this fallback when the editor can discard stale menu entries.
The map carries no version. Heme validates the original document revision
before sending the answer and omits `isPreferred` on this path. The editor
must still check that its buffer is unchanged when the user selects a fix.

- `ctx.supports_local_action_edits()` covers both formats.
  `ctx.supports_action_edits()` requires versioned edits.
- `CodeAction.quick_fix` and `CodeAction.edit_for` keep their version
  requirement by default. Set `action.allow_unversioned = true` for the same
  opt-in when constructing an action by hand.
- The fallback accepts one immediate group of ordinary text edits. Heme
  withholds the entire action if it also touches another document, includes
  a command, changes files, uses annotations or includes snippets.
  Deferred edits and `Client.apply_edit` still require version support.
- [TestClient](../tests/consumer/local_actions_tests.blood) binds the map
  to the original open document, so you can use `action.edit` and
  `editor.apply_action(action)` with either format. When decoding a wire
  response directly, look for `CodeActionResult.unversioned` before
  inspecting `edit`. The raw map is separate because it has no revision.

## Mark generated actions

Tag an action if a language model wrote its edit or command.

```blood
priv fn rewrite(mut _state: Notes, ctx: heme.Context, span: heme.Range, _why: heme.CodeActionContext, mut _client: heme.Client)
    -> heme.Answer<Vec<heme.CodeAction>> {
    let title = if ctx.supports_action_tag(.LlmGenerated) { "Rewrite" } else { "Rewrite (AI)" }
    let action = heme.CodeAction.edit_for("refactor.rewrite", title, ctx.document.edit(span, "done"))
    .Value([(move action).with_tag(.LlmGenerated)])
}
```

Heme sends the tag only if the editor lists it in `textDocument.codeAction.tagSupport`. Other editors get the same action without the tag. That is why this example changes the title for them.

Disabled and [deferred](resolution.md) actions can have a tag too. Set it when you offer the action. A resolver cannot add one later.

## Add help for a kind of action

An editor can show a help entry in its action menu. Give each entry a kind and a command that opens the help.

```blood
let handlers = heme.Handlers<Notes> {
    code_actions: .Some(rewrite)
    code_action_kinds: ["refactor.rewrite"]
    code_action_documentation: [heme.CodeActionDocumentation {
        kind: "refactor"
        command: heme.Command { title: "About refactorings", command: "notes.help" }
    }]
}
```

The menu shows the title of the command. The command can belong to the editor or be one of your [server commands](project.md). An entry for `refactor` also covers `refactor.rewrite`. If several entries fit, the editor shows the closest one.

Heme sends the entries only if the editor sets `textDocument.codeAction.documentationSupport`. [`Server.checked`](registration.md) rejects an entry that no editor could show, for example one for `source` in this server. `Server.new` leaves out such an entry and keeps the others.

Heme checks that command arguments fit within Blood's JSON nesting limit in the message that carries them. For a dynamic code action provider, the arguments must also fit in `client/registerCapability`. Pass a short lookup key when the underlying data has a deep structure.

To test tags and help, use the `Modern` [test profile](test-profiles.md). The default profile supports neither.

## Check the workflow

Use the [executable service test](../example/main_tests.blood) as a template. Open text that includes an emoji and two identical markers. Request actions at the second one with a diagnostic hint for the first one. Check the replacement, call `editor.apply_action(actions[0])?` and inspect both the document and the remaining warning. Also test a changed or reopened document between selecting and applying the fix.

By default, offering an edit requires both [code action literal support](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_codeAction) and `workspace.workspaceEdit.documentChanges`. A [local fix](#offer-a-local-fix-without-version-support) can opt into the single-document fallback. An editor that accepts literals can still receive [commands](command-actions.md) and explanations when it lacks versioned edits. Use `heme.CodeAction.disabled("Fix spelling", "Read-only draft")` when the operation is unavailable. For other kinds, use `heme.CodeAction.disabled_for("refactor.extract", "Extract paragraph", "Select a paragraph")`. Supporting editors get an explanation and an empty edit. Other editors get no disabled choice. To compute an edit or command only when the user selects the action, see [deferred resolution](resolution.md). An edit can also propose [file creation, deletion or renaming](resource-edits.md), [interactive snippets](snippet-edits.md) or [confirmation](change-annotations.md). Heme requires editor support for every operation in the proposal.

Heme omits choices that depend on unavailable file operations, [snippets](snippet-edits.md) or [confirmations](change-annotations.md) without logging a warning or changing the preferred status of other choices. If the editor already selected a deferred action, an unavailable edit at resolution time fails with `-32803`.

### Recovering from a provider mistake

Heme checks titles, advertised kinds and disabled reasons even when the client hides disabled actions. Use short single-line labels. An invalid edit cannot change part of a document. When another choice is valid, Heme keeps it and removes the preferred flag from all remaining choices. The client gets one `window/logMessage` warning with a count and the first invalid action's one-based index. The warning omits titles, paths and replacement text. Check `editor.messages()` in tests.

If no usable choices remain after an error, the request returns `-32801` for a stale edit target or `-32603` for a malformed result. Return `.Value([])` when there is simply nothing to offer.

Cancellation stops eager resolution of deferred actions without calling remaining resolvers or logging a warning, and replies with `-32800` whether it arrives through `ctx.is_cancelled()` or from a resolver returning `Answer.cancelled(...)`.

## Large menus

Set `Handlers.partial_batch_size` to [send the menu in parts](partial-results.md#batch-a-code-action-menu) when an editor supplies a partial result token. The size counts the choices the editor can use. The same filtering, deferred resolution and preferred-action rules apply to every page.

## Editor integration

With Neovim 0.11, the built-in workspace edit helper accepts `documentChanges` but some builds omit this capability from the handshake. Pass the following capabilities when starting the client, as in the [tested setup](../tests/editors/neovim.lua).

```lua
local capabilities = vim.lsp.protocol.make_client_capabilities()
capabilities.workspace.workspaceEdit.documentChanges = true
vim.lsp.start({ name = 'notes', cmd = { '/path/to/notes-lsp' }, capabilities = capabilities })
```

When writing an editor adapter, remember which buffers and versions were open when requesting actions. Discard a late response if a target closes, changes, or the request is cancelled. The [Notes middleware](../editors/vscode/extension.cjs) supports saved and untitled documents. It drops the whole response if the source changes, closes, switches language or the request is cancelled. It also checks every other target of each edit against the open documents at request time. A stale companion discards just the choices that would edit it.

These checks run when the provider returns. VS Code's language client converts the response to a plain `WorkspaceEdit`. An adapter that holds a menu or preview open must recheck every target immediately before applying the edit. Never reuse cached edits after a close and reopen, even when the URI and version match.

# Rich Completion Items

A completion needs only a label. Add the properties below when they help the user. Heme checks what the editor supports and sends the fallback itself, so a provider needs no capability checks.

```blood
priv fn complete(mut _state: Index, ctx: heme.Context, at: heme.Position, _why: heme.CompletionTrigger,
    mut _client: heme.Client)
    -> heme.Answer<heme.CompletionList> {
    let .Some(span) = word_at(ctx, at) else { return .Empty }
    let item = heme.CompletionItem {
        label: "print", kind: .Function
        text_edit: .Some(heme.TextEdit { range: span, new_text: "" })
        documentation: .Some("Write a line"), markdown: .Some("Write a *line*")
    }
    let call = heme.Snippet.new()
    call.text("print(")
    call.placeholder(1, "value")
    call.text(")")
    item.set_snippet(call)
    .Value(heme.CompletionList { items: [move item, heme.CompletionItem { label: "pass" }] })
}
```

An editor with snippet support inserts `print(value)` and selects `value`. Any other editor inserts the plain text `print(value)`.

## Properties and fallbacks

| Field | Required capability in `completionItem` | Without it |
| --- | --- | --- |
| `snippet` | `snippetSupport` | The plain text in `text_edit`, `insert_text` or `label` |
| `markdown` | `documentationFormat` lists `markdown` before `plaintext` | `documentation`, or the Markdown source if that is empty |
| `replace_range` | `insertReplaceSupport` | `text_edit` alone |
| `label_details` | `labelDetailsSupport` | Moved to `detail` if that is empty |
| `deprecated`, or the tag `.Deprecated` | `tagSupport` with tag 1, or `deprecatedSupport` | Omitted |
| `preselect` | `preselectSupport` | Omitted |
| `commit_characters` | `commitCharactersSupport` | Omitted |
| `command` | None | |

A malformed capability turns off only the property it describes. Entries in `commit_characters` that are not exactly one character are dropped.

## Snippets

`Snippet` has `text`, `stop`, `placeholder` and `choice`. It escapes literal text and derives the plain form from the same parts. Index 0 is the final caret position. `set_snippet` stores the plain form in `text_edit` if there is one, otherwise in `insert_text`. Set `text_edit` first.

To supply LSP snippet syntax directly, set the `snippet` field and put the plain text in `text_edit.new_text` or `insert_text`. Otherwise the fallback is the label. Heme does not parse this source. Use a raw string such as `r#"for ${1:x}"#`, because `$` interpolates in an ordinary Blood string.

## Insert or replace

`text_edit` covers the text before the cursor. Set `replace_range` to a larger range with the same start to let the user also overwrite the rest of the word. An editor without this feature never sees the larger range, so it cannot delete text after the cursor unexpectedly.

## Commands

`command` takes the same [`heme.Command`](../heme/features/assist_items.blood) as a code lens. The editor runs it after inserting the item. Use a command that the editor has, or one that your service [registers](project.md). Prefer `additional_edits` for changes to the document.

## Validation

Heme rejects the whole list with `-32603` if an item is invalid. The result does not depend on which properties the editor supports.

- `text_edit` and `replace_range` must be on the cursor's line, contain the cursor and use exact positions.
- `replace_range` needs a `text_edit` with the same start, and must contain its range.
- `additional_edits` must not overlap or share a start with each other or with the larger of the two ranges.
- `command.command` must not be blank. Heme does not restrict the identifier further, and `title` can be empty.

## Compute properties later

A [resolver](resolution.md) can return `detail`, `documentation`, `markdown`, `additional_edits` and `command`. Lazy documentation uses the fallback in the table above. Check `ctx.can_defer(.Command)` before leaving out a command, because many editors cannot resolve one. If a resolver returns a command such an editor did not ask for, Heme omits it and logs a warning.

The snippet format and both ranges are part of the item's identity, so an altered or stale item never reaches the resolver.

## Test it

`TestClient` supports every property above. Set `prefer_markdown: true` in `TestOptions` to receive Markdown, or use `set_capabilities` to model an older editor. A received item with a `snippet` has that same source in `text_edit.new_text` or `insert_text`, because LSP does not send the plain form to an editor that supports snippets. The [consumer test](../tests/consumer/completion_tests.blood) runs one provider with both kinds of editor.

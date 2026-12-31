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
| `label_details` | `labelDetailsSupport` | Combines the detail and description when `detail` is absent |
| `deprecated`, or the tag `.Deprecated` | `tagSupport` with tag 1, or `deprecatedSupport` | Omitted |
| `preselect` | `preselectSupport` | Omitted |
| `commit_characters` | `commitCharactersSupport` | Omitted |
| `insert_text_mode` | `insertTextModeSupport` lists the mode | Omitted, so the editor uses its own default |
| `command` | None | |

A malformed capability turns off only the property it describes. Entries in `commit_characters` that are not exactly one character are dropped.

For example, `detail: .Some(" (value) ")` and `description: .Some("pkg")` in `label_details` become `"(value) pkg"` on an older editor. The fallback trims Unicode whitespace from each part and skips blank parts. Editors with label support receive both strings exactly as supplied.

## Snippets

`Snippet` has `text`, `stop`, `placeholder`, `choice` and `variable`. It escapes literal text and derives the plain form from the same parts. Index 0 is the final caret position. `set_snippet` stores the plain form in `text_edit` if there is one, otherwise in `insert_text`. Set `text_edit` first.

Use `template.variable(.SelectedText, "value")` to insert the selection, with
`value` as the literal default. The editor expands `${TM_SELECTED_TEXT:value}`
at insertion time. An editor without snippet support gets `value`.
The fallback can be a borrowed line or token and defaults to the empty string.
Heme never reads the editor's selection or filesystem to expand a variable.

| `SnippetVariable` | Value at insertion |
| --- | --- |
| `.SelectedText`, `.CurrentWord`, `.CurrentLine` | Selected text, word under the caret or current line |
| `.LineIndex`, `.LineNumber` | Line number starting at zero or one, respectively |
| `.FileName`, `.FileNameBase` | File name with or without its extension |
| `.Directory`, `.FilePath` | Containing directory or full file path |

The same template can produce a [workspace edit](snippet-edits.md) with
`template.edit(range)`. The [consumer test](../tests/consumer/snippet_variables_tests.blood)
checks a borrowed fallback containing literal dollar signs and braces.

To supply LSP snippet syntax directly, set the `snippet` field and put the plain text in `text_edit.new_text` or `insert_text`. Otherwise the fallback is the label. Heme does not parse this source. Use a raw string such as `r#"for ${1:x}"#`, because `$` interpolates in an ordinary Blood string.

## Insert or replace

`text_edit` covers the text before the cursor. Set `replace_range` to a larger range with the same start to let the user also overwrite the rest of the word. An editor without this feature never sees the larger range, so it cannot delete text after the cursor unexpectedly.

## Commands

`command` takes the same [`heme.Command`](../heme/features/assist_items.blood) as a code lens. The editor runs it after inserting the item. Use a command that the editor has, or one that your service [registers](project.md). Prefer `additional_edits` for changes to the document.

## Commit characters for every item

Set `completion_commit_characters: [";"]` in `Handlers` to accept any item with these characters. Heme advertises them as `allCommitCharacters`. They also work in editors without commit characters per item. An item with its own `commit_characters` uses only those. An empty list means that the item has none of its own, so it cannot opt out of the server-wide characters.

`Server.checked` rejects an entry that is a duplicate or not exactly one character.

## Large lists

Items often repeat the same range, commit characters, snippet format, insert mode and resolution data. Write complete items anyway. If the editor supports list defaults, Heme sends each shared value once in `itemDefaults`. No provider code changes, and there is nothing to turn on.

```blood
for word in ["import", "in", "include", "inline"] {
    let item = heme.CompletionItem {
        label: word.clone(), kind: .Keyword, commit_characters: [" "], insert_text_mode: .Some(.AsIs)
        text_edit: .Some(heme.TextEdit { range: typed, new_text: word.clone() })
    }
    if ctx.can_defer(.Detail) { item.set_data(word) }
    list.items.push(move item)
}
```

The [consumer test](../tests/consumer/completion_tests.blood) runs this provider with and without list defaults, and resolves an item in both.

Set `Handlers.partial_batch_size` to [send a long menu in parts](partial-results.md#batch-a-completion-menu) when the editor offers a partial result token. Each page contains complete items, so repeating fields can increase the total number of bytes. An incomplete list keeps its `isIncomplete` flag and always arrives in one reply.

| Default | Sent once when `completionList.itemDefaults` lists it and |
| --- | --- |
| `editRange` | Every item has a `text_edit`. If any item has a `replace_range`, all items must have the same two ranges. |
| `commitCharacters` | It saves space. If the server has `completion_commit_characters`, every item must also have its own characters. |
| `insertTextFormat` | At least two more items are snippets than are not |
| `insertTextMode` | Every item has a mode |
| `data` | The editor also declares `applyKindSupport`, and the list has at least four items, all with data |

Heme uses `applyKind` Merge for `data`, and for commit characters if the items share only some of them. It never sends `applyKind` to an editor that does not declare it. A malformed list capability turns off list defaults only.

List defaults do not affect the [identity checks](resolution.md#identity-checks). Only the document's revision and version are shared. Each item keeps its own checksum and value. An editor must return an item with the defaults applied, as VS Code and Neovim do. Heme rejects an incomplete or mixed-up item with `-32602` and does not call the resolver.

The test measures one JSON reply with 1,000 items. Its Neovim 0.11.6 profile accepts default edit ranges, modes, formats and data. It omits `applyKindSupport` and default commit characters. The final column compares all defaults with none, rounded to the nearest percent. The pinned VS Code language client 12.0.0 and [Neovim 0.13.0](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua) advertise `applyKindSupport`.

| 1,000 items | No defaults | Neovim 0.11.6 | All defaults | Smaller by |
| --- | ---: | ---: | ---: | ---: |
| Snippets, two ranges | 373,812 | 175,034 | 121,120 | 68% |
| Plain text, one range | 279,812 | 154,055 | 117,166 | 58% |
| Half without an edit | 242,312 | 223,348 | 169,434 | 30% |

```sh
blood test -k 'completion list defaults reduce' --show-output
```

The same command without `reduce` also checks each combination of capabilities against an independent reading of the specification: 1,024 cases, with every item resolved.

## Validation

Heme rejects the whole list with `-32603` if an item is invalid. The result does not depend on which properties the editor supports.

- `text_edit` and `replace_range` must be on the cursor's line, contain the cursor and use exact positions.
- `replace_range` needs a `text_edit` with the same start, and must contain its range.
- `additional_edits` must not overlap or share a start with each other or with the larger of the two ranges.
- An item that sets `defers` must also have data. [`resolve_with`](resolution.md#defer-completion-properties) sets both.
- `command.command` must not be blank. Heme does not restrict the identifier further, and `title` can be empty.

## Compute properties later

A [resolver](resolution.md) can return `detail`, `documentation`, `markdown`, `additional_edits` and `command`. Lazy documentation uses the fallback in the table above. Name the edits and commands with `item.resolve_with(data, .{ additional_edits: true, command: true })`. An editor that cannot resolve one of them in time gets it [in the list](resolution.md#editors-that-cannot-resolve-a-property). `item.set_data(data)` defers only the detail and the documentation.

The snippet format and both ranges are part of the item's identity, so an altered or stale item never reaches the resolver.

## Run on a worker

For a list that depends on the current document, put the provider in
[`Reads`](parallel.md). This example offers a call after `log.` and leaves
the plain text fallback to the snippet builder.

```blood
priv fn log_methods(ctx: heme.ReadContext, at: heme.Position, _why: heme.CompletionTrigger)
    -> heme.Answer<heme.CompletionList> {
    let .Some(prefix) = ctx.line_prefix(at) else { return .Empty }
    if !prefix.ends_with("log.") { return .Empty }
    let item = heme.CompletionItem { label: "warn", kind: .Method }
    let call = heme.Snippet.new()
    call.text("warn(")
    call.placeholder(1, "message")
    call.text(")")
    item.set_snippet(call)
    .Value(heme.CompletionList { items: [move item] })
}

priv fn log_reads() -> heme.Reads {
    heme.Reads { completion: .Some(log_methods) }
}
```

Pass `log_reads` to `Server.checked_with_reads` with `completion_triggers: ["."]`.
An [indexed provider](indexed-reads.md) receives the index as its first argument.
Both providers can use `ctx.offset_at(at)` or `ctx.line_prefix(at)` to reuse
the validated cursor offset. Check `ctx.support.completion_snippets` or
`ctx.support.completion_markdown` before doing expensive optional work.

Keep `resolve_completion` on `Handlers`. It has access to mutable service
state and the client. By default Heme assumes an item might need detail,
documentation, additional edits or a command. If your resolver supplies only
documentation, tell Heme which fields the list can promise.

```blood
let server = heme.Server.checked_with_snapshot(move MethodIndex {},
    resolve_completion: .Some(method_docs),
    completion_resolve_fields: .Some(.{ documentation: true }))?
```

With that declaration, an editor that can resolve documentation gets a
worker even when it needs commands and edits immediately. The same option
works with `checked_with_reads`. It applies to the entire provider, across
all triggers and documents.

| Server and editor | Where Heme builds the list on a parallel host |
| --- | --- |
| No resolver | Worker |
| The editor can defer every declared field | Worker |
| Any declared field might be needed immediately | Service thread |

Heme chooses before calling the provider. Each request builds one list, even
if it needs eager fields. `ctx.can_defer(.Documentation)` and its counterparts
report which properties can wait for selection. A later `completionItem/resolve`
always runs on the service thread. If the original document changed or closed,
the editor gets `ContentModified` and the resolver does not run.

Use `resolve_with` to promise a subset of the declared fields for each
item. An undeclared promise rejects the entire list with `-32603` before
any eager resolver runs. `set_data` still offers optional text. With the
example above only documentation can be requested at selection time.
See [deferred completion properties](resolution.md#defer-completion-properties).

The [installed package tests](../tests/consumer/completion_reads_tests.blood)
exercise both signatures with `TestClient`. Like other reads, they run inline
on synchronous hosts.

## Test it

`TestClient.complete_with` checks character triggers against the static options or an active managed registration. A [dynamic trigger](dynamic-registration.md#choose-triggers-per-language) becomes available on acknowledgement and remains available until removal succeeds. A completion item without its own commit characters can inherit them from that registration. Heme keeps the field absent on those items when compressing lists for a dynamic provider.

`TestClient` supports every property above. It applies list defaults, so received items are always complete. Only the `.Modern` profile declares `completionList` and `insertTextModeSupport`. Set `prefer_markdown: true` in `TestOptions` to receive Markdown, or use `set_capabilities` to model an older editor. A received item with a `snippet` has that same source in `text_edit.new_text` or `insert_text`, because LSP does not send the plain form to an editor that supports snippets. The [consumer test](../tests/consumer/completion_tests.blood) runs one provider with both kinds of editor.

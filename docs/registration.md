# Preflight handler validation

`Server.new` stays backward-compatible and silently drops or disables incomplete handler registrations during normalization and initialization. Use `Handlers.validate()` or `Server.checked` when you want static registration mistakes to fail immediately with an actionable `RegistrationError`.

```blood
namespace sample

priv struct State {}

priv fn hover(mut _s: State, ctx: heme.Context, _at: heme.Position, mut _client: heme.Client) -> heme.Answer<heme.Hover> {
    .Value(heme.Hover { text: ctx.document.text().to_owned() })
}

priv fn checked_inline() -> heme.Server<State> fails { heme.RegistrationError } {
    heme.Server.checked(move State {}, hover: .Some(hover))?
}

priv fn checked_explicit() -> heme.Server<State> fails { heme.RegistrationError } {
    let handlers = heme.Handlers<State> {
        server_info: .Some(heme.ServerInfo { name: "Sample" })
        hover: .Some(hover)
    }
    handlers.validate()?
    heme.Server.new(move State {}, move handlers)
}
```

## API

All four constructors default to an empty `Handlers<S>`. If the server only serves reads, use `heme.Server.checked_with_reads(move service, reads)?` or `heme.Server.checked_with_snapshot(move service)?`. You can add callbacks as named fields or build a table incrementally with `heme.Handlers.new<State>()`. Both read constructors still check for at least one provider.

- `Handlers.validate()` borrows `Handlers<S>` and fails with `RegistrationError { field: str, message: str }` on the first static mistake.
- `Server.checked(move service, move handlers)` calls `handlers.validate()?` before forwarding to `Server.new(move service, move handlers)`. Because `handlers` is the trailing struct parameter, Blood also accepts inline handler fields such as `heme.Server.checked(move State {}, hover: .Some(hover))?`.
- `Server.checked_with_reads(move service, reads, move handlers)` also validates and adds [parallel read providers](parallel.md). It calls the named function `reads` once. Inline handler fields work here too, as in `heme.Server.checked_with_reads(move State {}, reads, document_symbol_label: .Some("Outline"))?`. Pass the result to `TestClient`, a serial host or `heme_concurrent.serve_registered`.
- `Handlers.validate_with_reads(reads())` makes the same check without creating a server. It takes the record, not the function. `checked_with_reads` already includes it.
- `Server.checked_with_snapshot(move service, move handlers)` checks the [indexed read providers](indexed-reads.md) on a service that implements `ReadSnapshot<I>`. Use `Handlers.validate_with_snapshot_reads(table)` to check the provider table separately. The resulting server works with `TestClient`, a serial host or `heme_concurrent.serve_snapshot`.
- `RegistrationError.field` names the exact offending or missing field path (with `[index]` for invalid list entries, such as `completion_triggers[1]` or `project.will_create_files.filters[0].scheme`). `RegistrationError.message` states what is wrong and how to fix it.

## Rules checked

Heme treats Unicode whitespace, including nonbreaking and full-width spaces, as blank text. For identifiers that forbid padding, both startup checks and dynamic registration reject leading or trailing whitespace. Spaces inside an identifier keep their original spelling.

Preflight validation reuses Heme's existing capability rules (`valid_action_kind`, `action_label`, `SemanticTokensLegend.valid`, `project_valid_filters`, `project_scheme`, `hierarchy_calls_enabled`, `hierarchy_types_enabled`) so static checks match runtime advertisement.

| Group | Static mistakes rejected |
| --- | --- |
| Identity and document selection | Blank or multi-line `server_info.name` or `server_info.version`, blank, padded, duplicate or `"*"` entries in `language_ids` (leave `language_ids` empty to accept all languages) |
| [Work-done progress](work-done.md) | A repeated entry in `work_done_progress` or an entry without its corresponding provider. |
| [Dynamic registration](dynamic-registration.md) | A repeated entry in `dynamic_providers` or an entry without its corresponding handler, including providers supplied by `Reads` or `SnapshotReads` |
| Notebooks | Blank, padded or duplicate entries in `notebooks.notebook_types`, combining `"*"` with specific notebook types in `notebooks.notebook_types`, setting both `notebooks.notebook_types` and `notebooks.selectors`, a selector with neither a notebook nor cells, a filter without any property, `"*"` as a filter's `notebook_type` or a cell language, invalid schemes, globs or relative base URIs, a scheme that differs from the relative base, cell languages that are repeated or outside `language_ids`, and duplicate selectors |
| Rename and formatting | `prepare_rename` without `rename`, `ranges_formatting` without `range_formatting`, `on_type_formatting` without `formatting_triggers`, `formatting_triggers` without `on_type_formatting`, multi-scalar, empty or duplicate triggers |
| [Reads](parallel.md) and [indexed reads](indexed-reads.md), when validating a provider table | No providers (`reads`), a provider also registered in `Handlers` or `Handlers.structure` (`reads.hover`, `reads.completion`, `reads.document_symbols`, `reads.definition`, `reads.references`, `reads.document_highlight`, `reads.declaration`, `reads.type_definition`, `reads.implementation`), positive `document_symbol_batch_size` with `reads.document_symbols`, or any of those providers in `work_done_progress` when supplied by reads |
| [Symbols](symbols.md) | `document_symbol_label` without `document_symbols` in handlers or checked reads, positive `document_symbol_batch_size` without `document_symbols`, a blank or multi-line `document_symbol_label`, positive `project.workspace_symbol_batch_size` without `project.workspace_symbols` |
| [Partial results](partial-results.md) | Positive `partial_batch_size` without a handler for one of its supported list methods. A provider in reads does not count |
| Code actions | `code_action_kinds`, `code_action_documentation`, `legacy_code_actions: true`, or `resolve_code_action` without `code_actions`, malformed or duplicate entries in `code_action_kinds`, and [help entries](actions.md#add-help-for-a-kind-of-action) with an invalid command or with a kind that is malformed, repeated or unrelated to every advertised kind |
| Completion | `completion_triggers`, `completion_commit_characters` or `resolve_completion` without a completion provider in handlers or checked reads, empty, multi-scalar or duplicate entries in either character list, or `completion_resolve_fields` set without `resolve_completion` or with no fields selected |
| [Semantic features](semantic.md) | A delta handler without a full provider, a hint resolver without a hint provider, an invalid or missing legend for a token provider, a nonempty legend without a token provider, or a positive `semantic.partial_batch_size` without a token handler on the service. Full, range and hint providers may come from either read table. |
| Pull diagnostics | `pull.workspace`, `pull.identifier`, `pull.inter_file_dependencies: true`, or positive `pull.partial_batch_size` without `pull.document`, blank or whitespace-padded `pull.identifier` |
| Assists | `assists.resolve_document_link` without `assists.document_links`, `assists.resolve_code_lens` without `assists.code_lenses`, `assists.signature_triggers` or `assists.signature_retriggers` without `assists.signature_help`, multi-scalar, empty or duplicate signature triggers, only one of `assists.document_colors` and `assists.color_presentations` |
| Project | `project.save_include_text: true` without `project.did_save`, `project.resolve_workspace_symbol` without `project.workspace_symbols`, empty filter lists, invalid URI schemes, or blank/multi-line globs on any of the six file operation handlers |
| Commands | `project.commands` without either `project.execute_command` or `project.execute_command_roundtrip`, both handlers together, blank, padded or duplicate command IDs, or a handler with no commands unless `.ExecuteCommand` is selected for dynamic discovery |
| Virtual documents | Repeated, invalid or oversized schemes in `project.text_document_content.schemes`, or an empty list without `.TextDocumentContent` selected for dynamic discovery |
| Structure | Incomplete call hierarchy (`prepare_call_hierarchy`, `incoming_calls`, `outgoing_calls`) or incomplete type hierarchy (`prepare_type_hierarchy`, `supertypes`, `subtypes`) |

## What stays allowed

- Empty `Handlers<S> {}` and standalone providers (`hover`, `inline_completion`, `formatting`, `semantic.inline_value`, `semantic.inlay_hint`, etc.).
- Optional features left unset, such as `code_actions` with empty `code_action_kinds` (defaults to `["quickfix"]`), `completion` or `assists.signature_help` with empty triggers, `rename` without `prepare_rename`, `range_formatting` without `ranges_formatting`, and `semantic_tokens_range` without `semantic_tokens_full`.
- Notebook synchronization enabled via `notebooks.notebook_types: ["*"]`, specific types or `notebooks.selectors` without hooks, or via hooks with neither list.
- A server created with `Server.checked` still degrades gracefully when an editor lacks optional client capabilities (for example `prepareSupport`, `rangesSupport`, or `documentChanges`).

## Scope and limitations

- Validation stops at the first `RegistrationError`.
- `Handlers.validate()` and `Server.checked` do not know about reads added later with `Server.register_reads`, so they reject a `document_symbol_label`, completion options or a resolver meant for them. Use `checked_with_reads`.
- Only static `Handlers<S>` and `Reads` wiring is checked. Custom method names are already validated when registered via `CustomMethods.request` and `CustomMethods.notification`. Client-dependent negotiation, runtime `initialize` hook replies, and provider return values are still checked during the session.

# Test a language server in Blood

`heme.TestClient` runs your server in the test process. It initializes a session, sends JSON-RPC messages through the server dispatcher and decodes replies into Blood values. Use the same function to build the server in your executable and your tests.

For the usual handshake, call `TestClient.new`. Use [two-phase initialization](lifecycle.md#messages-during-initialize) when a test needs to answer an early prompt or retry a rejected configuration on the same server.

Use `TestClient.with_options` to supply `TestOptions.folders`, `root_uri` or a legacy `root_path` during initialization. [Check the current roots](project.md#find-the-current-root-uris) with `client.workspace().settings.root_uris(.Posix)?`. Call `did_change_workspace_folders` to exercise later additions and removals.

## Replace two occurrences in one edit

Add `edit_tests.blood` beside the [README hover server](../README.md#build-your-first-server). Run `blood test --frozen` or `blood test --frozen --engine vm`.

```blood
namespace greeting

test "changing two words after an emoji uses the original positions" {
    let server = heme.Server.new(move Greeting {}, hover: .Some(hover))
    let editor = heme.TestClient.new(move server)?
    let uri = "untitled:example"
    let at = editor.open_at(uri, "greeting", "🔬 |word word")?
    let first = editor.find_nth(uri, "word", 0)?
    let second = editor.find_nth(uri, "word", 1)?
    editor.apply_edits(uri, move [
        heme.TextEdit { range: first, new_text: "日" }
        heme.TextEdit { range: second, new_text: "本" }
    ])?
    assert editor.workspace().documents.get(uri).get()?.text() == "🔬 日 本"
    let answer = editor.hover(uri, at)?.get()?
    assert answer.contents.value == "The Unicode scalar count is 5."
    editor.shutdown()?
}
```

`open_at` removes the marker before opening the file. The two ranges are measured in the editor's negotiated encoding. Replacing the first word shortens the line, so applying the second range to the shortened text would miss its target.

## Choose the operation

| What happened in the editor | What to call |
| --- | --- |
| The user typed several changes in order | `change` computes each edit against the previous result |
| The editor mixed ranged edits with full replacements | `change_content` takes one ordered batch of `ContentChange` values |
| A provider returned several text edits | `apply_edits` takes all ranges against the same snapshot |
| An edit uses [interactive snippets](snippet-edits.md) | Inspect `has_snippets()` and each target’s `snippets` on `Modern`. The apply helpers refuse unexpanded snippets. Use `Standard` to exercise a plain fallback. |
| A rename affects several open documents | `apply` checks the versions before sending the first change |
| The user chooses which changes to accept | `apply_reviewed` asks once per required annotation |
| A rename also affects a closed file | `apply_external` or `apply_external_reviewed` takes the files and returns their updated text by URI |
| An action includes a command | `apply_action` applies its edit. Run the command explicitly with `execute_action_command` |

## Read the result

- `messages()` contains the last exchange's notifications and server requests. Read it before the next operation. Use `message.params<T>()?` to decode a payload. A request has an `id` you can pass to `respond`.
- `refreshes()` returns each standard [refresh request](client.md#refresh-editor-results) in send order. Save the list before replying with `respond_null(request.id)`. The `target` field includes the URI for a virtual document.
- `partial_results(token)` decodes partial-result `$/progress` payloads for `token`. Work-done notifications, even on a shared token, remain available through `messages()`.
- `collect_items(token, move final_items)` joins matching list pages and the final list, in order. Use it to [compare a streamed search with an ordinary search](partial-results.md). Pass the list from the successful reply, including an empty list if everything was streamed. A matching page of the wrong type fails with `TestError.Unexpected`.
- `capabilities()` holds the static `initialize` capabilities. `complete_with`, `signature_help_with`, `pull_diagnostics`, `pull_workspace_diagnostics`, and `reports_work_done` also reflect active managed dynamic registrations once acknowledged and until the last registration for that provider retires.
- `diagnostics(uri)` is `.None` if the operation sent no publication for that URI. An empty published list clears previous diagnostics.
- A successful request can return `.None`. For example, a hover provider can have nothing to say at the cursor.
- `TestError.Rejected` carries the protocol code, message and optional data. An unavailable method returns `-32601`. `TestError.Unexpected` covers problems such as an ambiguous fixture, an invalid edit or an undecodable reply.
- `workspace()` exposes the current documents. `state()` gives a read-only view of your service. Prefer an assertion on the editor's result when that result tells you what happened.

After a streamed `inline_completion` request, the final list is empty. Read [the pages](partial-results.md#lists-that-can-arrive-in-parts) in order with `let pages: Vec<Vec<heme.InlineCompletionItem>> = client.partial_results(token)?` before sending the next request.

For a [paged completion menu](partial-results.md#batch-a-completion-menu), `completion` and `complete_with` return an empty list. Read the items with `let pages: Vec<Vec<heme.CompletionItem>> = client.partial_results(token)?`. Each one can be passed directly to `resolve_completion`.

For a [paged code action menu](partial-results.md#batch-a-code-action-menu), `code_action_pages(uri, token)` returns a vector of pages. Call it before the next message to bind local and versioned edits to the original workspace. For legacy command menus, use `partial_results` with `Vec<Vec<heme.Command>>`.

## Find a test helper

All names below are methods on `heme.TestClient`. To see a signature in the version you installed, run this command in your package.

```sh
blood show --sig --docs heme.TestClient.apply_external_reviewed
```

| Task | Methods |
| --- | --- |
| [Set up an editor](test-profiles.md) | `new`, `with_options`, `initialize`, `try_initialize`, `initialized`, `capabilities`, `server_info`, `reports_work_done`, `set_trace`, `shutdown`, `exit_code` |
| [Inspect the last exchange](client.md) | `messages`, `diagnostics`, `state`, `workspace`, `pending_client_requests` |
| [Open and edit text](editing.md) | `open`, `open_at`, `find`, `find_nth`, `change`, `change_content`, `replace`, `close` |
| [Compare edits with a clean open](verify-provider.md#compare-edits-with-a-clean-open) | `check_rebuild` |
| [Save a document](project.md) | `will_save`, `will_save_wait_until`, `did_save` |
| [Follow a symbol](structure.md) | `hover`, `declaration`, `definition`, `type_definition`, `implementation`, `references` |
| [Explore an outline](symbols.md) | `symbols`, `flat_symbols`, `workspace_symbols`, `resolve_workspace_symbol` |
| [Walk the call graph](structure.md) | `prepare_call_hierarchy`, `incoming_calls`, `outgoing_calls` |
| [Walk the type hierarchy](structure.md) | `prepare_type_hierarchy`, `supertypes`, `subtypes` |
| [Navigate a document](structure.md) | `document_highlight`, `folding_range`, `folding_range_refreshes`, `selection_range`, `moniker`, `linked_editing_range` |
| [Request completions](completion.md) | `completion`, `complete_with`, `resolve_completion`, `inline_completion` |
| [Inspect links and lenses](assists.md) | `document_links`, `resolve_document_link`, `code_lenses`, `resolve_code_lens` |
| [Check hints and colors](assists.md) | `signature_help`, `signature_help_with`, `document_colors`, `color_presentations` |
| [Request semantic features](semantic.md) | `semantic_tokens_full`, `semantic_tokens_full_delta`, `semantic_tokens_range`, `inlay_hint`, `inlay_hint_resolve`, `inline_value` |
| [Pull diagnostics](pull.md) | `pull_diagnostics`, `pull_workspace_diagnostics` |
| [Rename or format](editing.md) | `prepare_rename`, `rename`, `formatting`, `range_formatting`, `ranges_formatting`, `on_type_formatting` |
| [Get a quick fix](actions.md) | `code_actions`, `code_actions_with`, `code_action_pages`, `resolve_action`, `legacy_code_actions`, `legacy_code_actions_with` |
| [Apply a fix and run a command](command-actions.md) | `apply_action`, `execute_action_command`, `execute_command` |
| [Apply or review text](change-annotations.md) | `apply_edits`, `apply`, `apply_reviewed` |
| [Check closed files](closed-files.md) | `apply_external`, `apply_external_reviewed` |
| [Simulate file operations](project.md) | `will_create_files`, `did_create_files`, `will_rename_files`, `did_rename_files`, `will_delete_files`, `did_delete_files` |
| [Change the workspace](project.md) | `did_change_configuration`, `did_change_workspace_folders`, `did_change_watched_files` |
| [Read virtual documents](virtual-documents.md) | `text_document_content`, `text_document_content_refreshes` |
| [Inspect editor refresh requests](client.md#refresh-editor-results) | `refreshes` |
| [Open and close notebooks](testing-notebooks.md) | `open_notebook`, `open_notebook_with`, `save_notebook`, `close_notebook`, `close_notebook_with` |
| [Edit notebooks](testing-notebooks.md) | `change_notebook`, `set_notebook_metadata`, `splice_notebook`, `change_notebook_cell`, `replace_notebook_cell` |
| [Drive requests that wait for the editor](roundtrips.md) | `start_execute_command`, `start_request`, `has_response`, `take_response`, `cancel_request`, `waiting_requests` |
| [Respond as the editor](client.md) | `respond`, `respond_null`, `respond_error`, `respond_error_with_data`, `timeout` |
| [Let time pass or post an event](background-work.md#test-it-without-waiting) | `advance`, `post` |
| [Report activity](work-done.md) | `send_progress` |
| [Read a list sent in parts](partial-results.md) | `collect_items`, `partial_results` |
| [Use custom methods](custom.md) | `request`, `notify` |

## Choose the next check

- To test a missing capability, try [a minimal editor or a typed capability change](test-profiles.md).
- To test the same rule after several possible sequences of edits, [describe the states and steps](verify-provider.md#check-edits-over-time). Blood replays the reachable transitions and reports the sequence that broke the rule.
- To test message framing, scheduling or a real editor's interpretation of an edit, use [the process and editor checks](verification.md#layers-and-evidence). `TestClient` is synchronous and uses no pipes or editor UI.

# Pull diagnostics

Register `pull.document` to advertise `diagnosticProvider`. Register
`pull.workspace` alongside it to offer workspace diagnostics. These
requests use the [LSP 3.17 pull diagnostics protocol](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/pullDiagnostics.md).
The optional `analyze` callback and `Client.publish_diagnostics` still
work. If both mechanisms cover the same documents, plan which findings
to publish so the editor receives a consistent set.

## Return a report

This check has two possible outputs. Its result ID changes only when the
text switches between empty and nonempty. A real checker must account for
every input that affects its output, including settings and dependencies.
A document version alone can repeat after close and reopen.

```blood
@derive(Copy)
priv struct Checks {}

priv fn inspect(doc: heme.Document, previous: Option<str>) -> heme.DiagnosticReport from {} {
    let empty = doc.text().is_empty()
    let id = if empty { "empty" } else { "present" }
    if previous is .Some(old) && old == id { return .Unchanged(id) }
    let items: Vec<heme.Diagnostic> = []
    if empty {
        let start = heme.Position { line: 0, character: 0 }
        items.push(heme.Diagnostic {
            range: heme.Range { start, end: start }
            message: "Expected some text"
        })
    }
    .Full { items, result_id: .Some(id) }
}

priv fn document(mut _s: Checks, ctx: heme.Context, params: heme.DocumentDiagnosticParams, mut _client: heme.Client)
    -> heme.Answer<heme.DocumentDiagnosticReport> {
    let report = inspect(ctx.document, params.previous_result_id)
    .Value(heme.DocumentDiagnosticReport { report })
}

priv fn workspace(mut _s: Checks, ws: heme.Workspace, params: heme.WorkspaceDiagnosticParams, mut _client: heme.Client)
    -> heme.Answer<heme.WorkspaceDiagnosticReport> {
    let answer = heme.WorkspaceDiagnosticReport {}
    for uri in ws.documents.uris() {
        let .Some(doc) = ws.documents.get(uri) else { continue }
        let report = inspect(doc, params.previous_result_ids.get_cloned(uri))
        answer.items.push(doc.diagnostics(move report))
    }
    .Value(move answer)
}

priv fn handlers() -> heme.Handlers<Checks> {
    heme.Handlers<Checks> {
        pull: heme.PullHandlers {
            document: .Some(document)
            workspace: .Some(workspace)
            identifier: .Some("text")
            partial_batch_size: 32
        }
    }
}
```

Use `.Full { items, result_id: .None }` if you do not cache results.
`.Empty` clears the requested document with an empty full report. For a
workspace pull it returns an empty list of reports. Include an explicit
empty full report for each workspace URI whose old findings should clear.

## Scope and errors

- The document callback receives a current open snapshot. Unopened, closed,
  or language-filtered targets yield a non-null empty full report
  (`{"kind":"full","items":[]}`), a lost edit yields `CONTENT_MODIFIED` until
  a full update arrives, and malformed parameters fail before lookup.
- Use `doc.diagnostics(move report)` for each workspace or related entry.
  Heme checks the snapshot again before sending any reports. For a
  document your service manages outside the overlay, use
  `DocumentDiagnostics.unversioned(uri, move report)`. Workspace entries
  for these documents carry a null version. Heme performs no file reads.
- Set `inter_file_dependencies` if a change in one file can affect another.
  Populate `DocumentDiagnosticReport.related_documents` with distinct
  peers. Heme sends them only if `params.request.related_documents` is
  true. Related report IDs are the provider's responsibility because a
  document request includes a previous ID only for its primary URI.
- `params.request.identifier` is the optional identifier sent by the
  client. Use `params.request.support` to avoid building optional fields
  the client cannot display. Pull diagnostic support is negotiated once at
  `initialize`: each item flag (`relatedInformation`, `tagSupport`,
  `codeDescriptionSupport`, `dataSupport`) inherits field-by-field from
  `textDocument.publishDiagnostics` when omitted in `textDocument.diagnostic`
  (covering LSP 3.17 editors), while explicit values in
  `textDocument.diagnostic` (including LSP 3.18 opt-outs such as `false` or an
  empty `tagSupport.valueSet`) override the inherited flag. A repeated
  item flag disables that field even when push enabled it. A repeated
  `diagnostic` group contributes no overrides or permissions.
  `params.request.related_documents` comes only from
  `textDocument.diagnostic.relatedDocumentSupport`. Push diagnostics
  (`Client.diagnostic_support`) continue to read only
  `textDocument.publishDiagnostics`.
- `params.request.support.markdown` comes only from
  `textDocument.diagnostic.markupMessageSupport` (LSP 3.18). It never
  inherits, and a non-boolean or repeated flag counts as unsupported. The
  same flag governs push diagnostics and those attached to code actions.
  See [Markdown messages](client.md#markdown-diagnostic-messages).
- `.Error { code, message }` preserves the provider's error. Use
  `heme.Answer.cancel_pull(move message, retrigger_request: false)` to return
  `SERVER_CANCELLED` without requesting a retry. Set the flag to true to
  request one. Invalid parameters fail before provider execution.

## Partial results

A positive `partial_batch_size` enables [partial results](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/types/partialResults.md)
for `workspace/diagnostic` when the client sends a partial result token. The
default is zero. Heme batches workspace entries in provider order, echoes the
original string or integer token on each `$/progress` notification, and sends
an empty non-null `{"items":[]}` report as the final response. Repeated
workspace URIs are accepted when streaming is enabled and a token is
available. The [last report for each URI](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_diagnostic)
takes precedence.

Heme checks the available message slots and the byte cost of each page,
including its escaped token, before sending any of them. If separate pages
would exceed the byte budget, Heme tries a single page. If there is no room
for progress, the ordinary reply contains the last report for each URI in
the order of those final occurrences. Heme also uses this fallback when a
diagnostic lookup key fits an ordinary reply but exceeds the JSON nesting
limit in a progress message. A malformed key or one too deeply nested even
for the reply becomes `null`. The finding itself stays in the report.

Heme does not automatically stream `textDocument/diagnostic` via `$/progress`,
even when `partial_batch_size` is positive and the client supplies a
`partialResultToken` (the token is still validated and exposed in
`params.request.partial_result_token`). Both LSP 3.17 and 3.18 define
`DocumentDiagnosticReport` as non-nullable with no empty no-op value (`null`
violates the response type, `{"kind":"full","items":[]}` clears primary
diagnostics and cached result IDs in clients such as `vscode-languageclient`,
and `unchanged` requires a prior result ID), while `partialResultToken` is
optional for servers. Document pulls therefore return one complete non-null
`DocumentDiagnosticReport`, including any supported `relatedDocuments`.

Providers return their entire typed result before Heme validates and queues
workspace batches. The synchronous session flushes them in order. The optional
work-done token is available in `params.request.work_done_token`. The
batching option sends no work-done notifications.

## Test an editor refresh

The in-memory editor negotiates the provider identifier. Call `client.pull_diagnostics(uri)?` to read the non-null primary report and any related documents (unopened or language-filtered URIs decode as an empty full report). For a refresh, set `previous_result_id` to the prior report’s ID. An unchanged report has no items, while a full report may contain an empty list to clear earlier findings.

Use `client.pull_workspace_diagnostics()?` to get the workspace result. Pass its `previous_result_ids()` back in the next request. The default editor supports related reports and rich diagnostics. A minimal editor can use `TestOptions.set_capabilities` to exercise the fallback behavior.

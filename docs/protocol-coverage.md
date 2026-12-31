# Protocol coverage report

The [coverage test](../verification/protocol_coverage_tests.blood) lists each LSP method that crossed the wire, with the direction and message kind that were observed.

Run `scripts/verify.sh models` to write `dist/protocol-coverage.json` and
`dist/protocol-samples.json`, or download `model-coverage` from CI. For a
focused check, run the test directly.

```sh
blood test --frozen --tag coverage --show-output
blood test --frozen -k 'report each LSP method' --show-output 2>&1 |
    sed -n 's/^HEME_PROTOCOL_COVERAGE //p' | jq .
```

The report is one line of JSON after the prefix `HEME_PROTOCOL_COVERAGE `. The test prints it only if every check passed.

## Inspect a message and its reply

The separate `HEME_PROTOCOL_SAMPLES ` line contains one example per method and
direction. To see the hover request, its document position and Heme's reply, run

```sh
jq '.samples[] | select(.message.method == "textDocument/hover")' dist/protocol-samples.json
```

These messages come from the test sessions. No editor logs are collected.
Each entry has a `direction` relative to Heme and a `message` object. Every
request has a `reply` with the same ID, even when its `result` is `null`.
Notifications have no `reply`. The test re-encodes the
JSON values on one line, so whitespace and string escaping can differ from the
original frames.

The message file uses schema version 4. The checker also reads archived
version 1 files with server replies, version 2 files with replies in both
directions and version 3 files that add registrations. The method inventory
keeps its original version 1 schema.

## Inspect a subscription

The `registrations` array contains 48 objects from real `client/registerCapability`
requests. For instance, this query shows which cells the editor should send
and whether the server asked for notebook save events.

```sh
jq '.registrations[] | select(.method == "notebookDocument/sync") | .registerOptions' dist/protocol-samples.json
```

The [registration checker](../checks/protocol_registrations.blood) looks up
the option type for each method. Checking only the request envelope would
allow any JSON value in `registerOptions`. An incorrect cell language, for
example, produces a diagnostic at the precise field.

```text
registration "notebookDocument/sync" registerOptions.notebookSelector[0].cells[1].language: expected string
```

The test records one example per subscription. A missing method, a repeated
example or an ambiguous ID fails the comparison. The 42 provider entries and
six document, notebook, configuration and file subscriptions are additional
examples of one request method. They leave the method totals unchanged.

The checker follows `registrationMethod` for notebooks and semantic tokens.
[Color presentation](https://github.com/microsoft/language-server-protocol/blob/f0e04f524315ea1e9d431437c6a566abdc1b59cb/_specifications/lsp/3.18/language/colorPresentation.md)
shares the document color provider. [Multiple ranges](https://github.com/microsoft/language-server-protocol/blob/f0e04f524315ea1e9d431437c6a566abdc1b59cb/_specifications/lsp/3.18/language/rangeFormatting.md)
share the range formatting provider. Declarations that share a registration
must agree on its type. Workspace folder changes have no registration type
in the pinned model. The checker requires Heme's empty options object there.

## Inspect partial results

The `streams` array records requests with a `partialResultToken` and all the
messages Heme sent in order. A semantic token delta request can return edits
or fall back to a full set of tokens. To see both exchanges, run

```sh
jq '.streams[] | select(.request.method == "textDocument/semanticTokens/full/delta")' dist/protocol-samples.json
```

The [stream checker](../checks/protocol_streams.blood) reads the request's
`partialResult` type from the model. It checks the token and payload of
each `$/progress` notification, then checks the final result against the
request ID and result type. The generic progress notification alone would
accept any JSON value.

The [recordings](../verification/protocol_streams_tests.blood) exercise
**29 methods** in **37 exchanges** with **74 progress pages**. For 28 methods
we require at least two nonempty pages and a separate example for each
alternative, including commands and code actions. These are coverage
requirements for the examples. A provider can still return a single page or
an empty result. Heme sends [document diagnostics](pull.md) in one complete
reply even with a token, since a final empty report could clear the findings.

## Compare the report with LSP 3.18

Run these commands from the Heme workspace.

```sh
scripts/verify.sh models
scripts/check-protocol.sh
```

The second command uses Microsoft's [3.18.0 meta model](https://github.com/microsoft/language-server-protocol/blob/f0e04f524315ea1e9d431437c6a566abdc1b59cb/_specifications/lsp/3.18/metaModel/metaModel.json).
It verifies the downloaded file's SHA-256 digest and runs the Blood checker.
To use the same snapshot offline, pass its path as the only argument to
`scripts/check-protocol.sh`. Only this comparison needs the upstream file.
CI checks the paths and message types before uploading the reports and shows
both results in the **Blood models** job summary.

The checker expands `both` into two directions and matches each observed method,
direction and message kind. It compares incoming paths with `serverCapability`
and outgoing paths with `clientCapability`. This catches a swapped registration
even if the method totals stay the same.

Of 97 directional rows, 70 have a path to compare. In the current inventory,
66 use the exact model path. The other four add one of the details below.
The checker allows each detail only for the named method. It rejects typos,
unrelated subfields and extra requirements.

| Method | Model path | Detail in Heme's inventory |
| --- | --- | --- |
| `textDocument/didChange` | `textDocumentSync` | `.change` |
| `textDocument/semanticTokens/full` | `semanticTokensProvider` | `.full` |
| `workspace/codeLens/refresh` | `workspace.codeLens` | `.refreshSupport` |
| `workspace/applyEdit` | `workspace.applyEdit` | Also requires `workspace.workspaceEdit.documentChanges`. The two paths can appear in either order |

The summary accounts for the other 27 rows separately.

- **15** have no path in either input for that direction.
- **9** have no annotation in the model. The [checker](../checks/protocol_coverage.blood) requires the reviewed paths for the four notebook notifications, the two type hierarchy follow-ups, virtual document refresh, registration and unregistration. A missing path fails the check.
- **3** can be sent to a minimal client. For `textDocument/publishDiagnostics`, `window/showMessage` and `window/showMessageRequest`, the model names optional payload settings. Heme records `null` because those settings do not control whether the server may send the message.

When updating the protocol version, review changes to the model, the method
inventories, the explicit exceptions and the wire tests together before
updating the pinned URL and digest.

## Check the recorded values

The [independent checker](../checks/protocol_samples.blood) matches each example
to exactly one inventory row by method, direction and kind. It checks the
request ID against the inventory and the reply, preserving the distinction
between the number `7` and the string `"7"`. Each request must end in
a successful reply. A duplicate object member anywhere in a message or reply
fails the check.

For the current inventory it checks **88 parameter values**, **9 messages
without parameters**, **54 server results** and **15 editor results**.
The [type checker](../checks/protocol_types.blood)
follows the model's aliases, base structures, mixins, enumerations, unions,
arrays, tuples, maps and literal types. It permits extra properties inside
extensible objects and checks declared optional properties when present.
For example, `initialize.params.rootUri` can be `null` but must be present.
An omitted property produces a diagnostic like this one.

```text
incoming request "initialize" params.rootUri: required property is absent
```

To compare just the inventory in a separate tool, omit the last argument of
`heme-checks protocol-coverage META_MODEL REPORT [SAMPLES]`. The CI script
requires both files to avoid silently skipping type checks.

## What counts

The report repeats the conversations of the wire tests and builds each row from the bytes of a finished exchange.

| Observed | Required before a row exists |
| --- | --- |
| Incoming request | The last message Heme returned is a strict result for exactly the ID that was sent. The original test also checks the callback and the result. |
| Incoming notification | The body had no ID, and the test read back an effect: a callback's log entry, the exit code, the trace level, or the cancelled reply for `$/cancelRequest`. |
| Outgoing request | Heme sent the next consecutive ID. The editor answered in reverse request order. The callback received the original ID, method and result exactly once. |
| Outgoing notification | Heme emitted the expected method and parameters without an ID. A separate cancellation exchange checks that a late reply is ignored. |

The [Tower](../verification/tower_inventory_tests.blood), [incoming](../verification/lsp_incoming_tests.blood) and [outgoing](../verification/server_to_client_inventory_tests.blood) inventories only state what to expect. An inventory entry without evidence is a gap.

The test fails on a missing method, a repeated one, a wrong kind or direction, or a method no inventory names. A second test removes each of the 97 rows in turn and also repeats, misclassifies and redirects one, requiring the exact complaint each time.

## Totals

| Suite | Methods |
| --- | ---: |
| `tower` | 67 |
| `incoming` | 8 |
| `outgoing` | 22 |
| `directional` | 97 |
| `distinct` | 95 |

`$/cancelRequest` and `$/progress` each count once per direction.

## Fields

Each entry in `methods` has these fields.

- `method`, `direction` (`incoming` is editor to server) and `kind`.
- `suite`, the inventory that expects it.
- `capability`, taken from that inventory. For an incoming method it is the path in the server's capabilities. For an outgoing one it is the client capability that permits it, where `+` joins two required paths and `<method>` stands for the registered method. It is `null` if the inventory names none.
- `observed`, the request ID, the effect of an incoming notification, or `emitted` for an outgoing notification.

## Add a method

Add it to its inventory and exercise it in the matching wire test. For an incoming method, build its row with `wire_answered` or `wire_noticed` after the assertions. For an outgoing one, emit it from the census. Then update the totals in the coverage test and here.

## Limits

- A row means one successful conversation. It does not cover every optional field, capability combination or error.
- `capability` is inventory metadata. The wire tests check advertisement and negotiation separately.
- The editor replies come from a simulated client. The [request tests](../verification/server_to_client_requests_tests.blood) also exercise typed decoders, remote errors and unsupported capabilities.
- The test calls `Server.handle` directly, and `Execution` for `$/cancelRequest`. The [native peer](../checks/protocol.blood) covers stdio.
- Type checks cover the recorded values. They do not prove that every possible value is accepted or rejected correctly. URI fields are checked as strings. Rules about document state, relationships between fields, error responses and the effects of accepting or declining a subscription need separate tests.
- The four extra details and nine paths missing from the model depend on reviewed rules. If a future model supplies a missing path, the model takes precedence.

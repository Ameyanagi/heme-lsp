# Protocol coverage report

The [coverage test](../verification/protocol_coverage_tests.blood) lists each LSP method that crossed the wire, with the direction and message kind that were observed.

Run `scripts/verify.sh models` to write `dist/protocol-coverage.json`, or download `model-coverage` from CI. For a focused check, run the test directly.

```sh
blood test --frozen --tag coverage --show-output
blood test --frozen -k 'report each LSP method' --show-output 2>&1 |
    sed -n 's/^HEME_PROTOCOL_COVERAGE //p' | jq .
```

The report is one line of JSON after the prefix `HEME_PROTOCOL_COVERAGE `. The test prints it only if every check passed.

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
CI runs it before publishing the reports.

The comparison expands `both` into two directions and matches method,
direction and message kind for each observation. A count alone could miss
a duplicated method that replaced a missing method. When updating the
protocol version, review changes to the model, the method inventories
and the wire tests together before updating the pinned URL and digest.

## What counts

The report repeats the conversations of the wire tests and builds each row from the bytes of a finished exchange.

| Observed | Required before a row exists |
| --- | --- |
| Incoming request | The last message Heme returned is a strict result for exactly the ID that was sent. The original test also checks the callback and the result. |
| Incoming notification | The body had no ID, and the test read back an effect: a callback's log entry, the exit code, the trace level, or the cancelled reply for `$/cancelRequest`. |
| Outgoing message | Heme emitted the body. The method and kind come from parsing it. The census checks its strict envelope and, for requests, the next consecutive ID. |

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
- Outgoing rows prove emission. The [request tests](../verification/server_to_client_requests_tests.blood) check the editor's replies.
- The test calls `Server.handle` directly, and `Execution` for `$/cancelRequest`. The [native peer](../checks/protocol.blood) covers stdio.
- The comparison checks method identity, direction and message kind. It does not compare parameter and result schemas or capability paths.

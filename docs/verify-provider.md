# Verify your language server

Use the same checks as Heme in your own Blood tests. Start with the
[README hover server](../README.md#build-your-first-server). Add the
verification library as a test dependency, using the same Git revision
as `heme`. Commit your `package.lock`.

```sh
blood pkg add https://github.com/Ameyanagi/heme-lsp.git \
  --name heme_verify --path heme_verify --branch main --test
```

This brings in Blood's `verify` for tests. Neither package needs a new
runtime capability. A server that depends only on `heme` keeps both
verification packages out of its dependency graph.

## Check each supported editor

Save this as `coverage_tests.blood` next to `main.blood`. Run
`blood test --frozen`. The cursor after `水🔬` is at column 7 in UTF-8,
3 in UTF-16 and 2 in UTF-32. The answer should stay the same.

```blood
namespace greeting

test "the hover agrees in all three position encodings" {
    let matrix = heme_verify.Matrix.new()
    matrix.expect(.Reachable, "UTF-8 cursor at byte seven")
    matrix.expect_each("same hover")
    for encoding in [heme.Encoding.Utf8, .Utf16, .Utf32] {
        let server = heme.Server.new(move Greeting {}, hover: .Some(hover))
        let editor = heme.TestClient.with_options(move server, move heme.TestOptions { encoding })?
        let uri = "untitled:sample"
        let at = editor.open_at(uri, "greeting", "水🔬|")?
        let answer = editor.hover(uri, at)?.get()?
        if at.character == 7 { matrix.reachable("UTF-8 cursor at byte seven") }
        assert matrix.always("same hover", answer.contents.value == "The Unicode scalar count is 2.")
        editor.shutdown()?
        matrix.case_checked()
    }
    let report = matrix.finish("Hover", 3)
    assert report.goals[0].hits == 1
    assert report.goals[1].each && report.goals[1].inputs == 3
}
```

Declare each requirement before the first case.

| Declaration | What Blood requires at `finish` |
| --- | --- |
| `matrix.expect_each("same hover")` | `matrix.always` checks this rule at least once in every case, and all observations pass |
| `matrix.expect(.Always, "valid command")` | The condition is checked at least once and holds whenever checked. Use this for a feature only some inputs provide |
| `matrix.expect(.Reachable, "UTF-8 cursor")` | At least one case calls `matrix.reachable` for this label |

Call `case_checked()` after the assertions for each input. Pass the intended
number of inputs to `finish`. The result records each goal's `hits` and
`inputs`. Checking three items from the same menu gives three hits on one
input. It cannot satisfy `expect_each` for a menu you skipped. Repeating
an identical fixture as a new case still counts as a separate input.
Use `std.json.encode(report)` to keep the measurements as JSON.

## Check edits over time

Save this second test as `scenario_tests.blood`. Each row says which
state to start from, the action name, the state you expect next and how
to perform that action. Here the state is exactly what the user sees on
hover. A missing hover means the document is closed in this example.

```blood
namespace greeting

priv fn visible(mut steps: heme_verify.Trace<heme.TestClient<Greeting>>) -> str {
    let server = heme.Server.new(move Greeting {}, hover: .Some(hover))
    let .Ok(c) = try heme.TestClient.new(move server) else { return "" }
    if !steps.run(mut c) { return "" }
    let .Ok(answer) = try c.hover("untitled:test", heme.Position { line: 0, character: 0 }) else { return "" }
    let .Some(hovered) = answer else { return "closed" }
    hovered.contents.value.clone()
}

test "hover reflects each declared edit" {
    let one = "The Unicode scalar count is 1."
    let two = "The Unicode scalar count is 2."
    let plan = heme_verify.Scenario.new("closed", visible)
    plan.step("closed", "open", one, { mut c => (try c.open("untitled:test", "greeting", "🔬")).is_ok() })
    plan.step(one, "add a symbol", two, { mut c => (try c.replace("untitled:test", "水🔬")).is_ok() })
    plan.step(two, "undo", one, { mut c => (try c.replace("untitled:test", "🔬")).is_ok() })
    plan.step(two, "close", "closed", { mut c => (try c.close("untitled:test")).is_ok() })
    let report = plan.check("Hover")
    assert report.states == 3 && report.edges == 4
}
```

Run `blood test --frozen -k 'hover reflects'`. Blood explores the table
and checks its three states and four transitions. To see a counterexample,
change the text in the undo action from `🔬` to `水🔬` and run the test
again. The failure should identify `open -> add a symbol -> undo` and the
expected hover. On failure, Heme runs the failing path once more on a fresh
client to show the actual value. In this example the reply says two scalars
where the test expected one. If a step returns `false`, Heme names that
step instead. A successful replay still fails the test and flags possible
shared state or nondeterminism. Restore the original text to make the test pass.

- `visible` creates a fresh client for each probe. It must run the supplied
  trace once. A skipped trace, a second run, a false result from any action,
  or a blank observation fails the check.
- Use a unique label for each row. Blood reports how often it used that
  label, including the actions needed to reach each starting state.
  An unreachable row fails the test. Terminal states are allowed.
- The checker needs deterministic behavior. It tests only the actions you
  declare, using a shortest path to each state. Two histories with the
  same hover can have different versions or pending requests. Include that
  information in the state if later actions depend on it, or use a
  [refinement model](verification.md#when-two-lines-look-the-same-to-the-model) to check hidden state.
  The table is best for small workflows.

## Compare edits with a clean open

A stale index can return an old answer even when the document is correct.
Save this test as `rebuild_tests.blood` next to the greeting server. It
uses [`TestClient.check_rebuild`](../heme/testing/rebuild.blood) from
`heme` alone. Run `blood test --frozen -k 'clean open'`.

```blood
namespace greeting

test "edited hover matches a clean open" {
    let uri = "untitled:sample"
    let live = heme.TestClient.new(heme.Server.new(move Greeting {}, hover: .Some(hover)))?
    let at = live.open_at(uri, "greeting", "水🔬|A\r\n")?
    let old = live.find(uri, "A")?
    live.change(uri, move [heme.TextEdit { range: old, new_text: "入力" }])?
    let clean = heme.TestClient.new(heme.Server.new(move Greeting {}, hover: .Some(hover)))?
    live.check_rebuild(move clean, uri, "水🔬入力\r\n", |mut editor, path| {
        editor.hover(path, at)?
    })?
    let answer = live.hover(uri, at)?.get()?
    assert answer.contents.value == "The Unicode scalar count is 4."
    live.shutdown()?
}
```

Supply the expected text independently. Copying it from the edited server
would hide a bad edit. The helper checks text and version first, opens the
expected text on the fresh client, and compares the two query results in
JSON wire order. It reports the URI, version and first differing byte.
For different answers, it shows a short excerpt from each side.

Use the same server configuration, position encoding and supporting files
on both clients. Leave the target URI closed on the fresh client. Choose a
deterministic observation that excludes revision numbers and request IDs.
For example, return the diagnostic items before sending another query if
you want to compare publications. A query can replace the live client's
message list. The live client remains open for further edits.

Keep a direct assertion about what the answer means. A bug shared by both
paths can still produce identical results. The [negative controls](../heme/testing/rebuild_tests.blood)
exercise a stale hover and incorrect expected text.

## Use Blood's model interface

For larger state spaces or custom transition rules, run
`blood pkg add verify --test` to use
the [Blood model API](https://github.com/anomalyco/blood/blob/v0.0.28/pkg/verify/README.md)
directly. Use [`heme_verify.replay_graph`](../heme_verify/replay.blood)
to require an exhausted graph, a successful implementation replay, and a
witness for every named goal. The
[diagnostics model](../verification/pull_diagnostics_tests.blood) tests
what an editor observes across changes and reopenings. For liveness,
[`heme_verify.liveness_graph`](../heme_verify/liveness.blood) checks the
conditions for an eventual outcome separately. See the
[verification guide](verification.md) for assumptions and limits.

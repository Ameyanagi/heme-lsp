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
    matrix.expect(.Always, "same hover")
    for encoding in [heme.Encoding.Utf8, .Utf16, .Utf32] {
        let server = heme.Server.new(move Greeting {}, hover: .Some(hover))
        let editor = heme.TestClient.with_options(move server, move heme.TestOptions { encoding })?
        let uri = "untitled:sample"
        let at = editor.open_at(uri, "greeting", "水🔬|")?
        let answer = editor.hover(uri, at)?.get()?
        if at.character == 7 { matrix.reachable("UTF-8 cursor at byte seven") }
        assert matrix.always("same hover", answer.contents.value == "This line contains 2 Unicode scalars.")
        editor.shutdown()?
        matrix.case_checked()
    }
    let report = matrix.finish("Hover", 3)
    assert report.goals[0].hits == 1
    assert report.goals[1].hits == 3
}
```

Declare the requirements before running any cases. Each `.Always` condition
has to hold on every observation. Call it in every iteration to check the
whole matrix. Each `.Reachable` condition needs at least one observation.
Finish with the number of cases you intended to run. Omitting an editor,
removing the only witness or reporting a false condition fails the test.

Read `report.cases` or each goal's `name`, `kind` and `hits`. Use
`std.json.encode(report)` to keep those measurements as JSON. These are
counts for this specific set of inputs.

## Use Blood's model interface

When you need a state machine, add `blood pkg add verify --test` to use
the [Blood model API](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/verify/README.md)
directly. Use [`heme_verify.replay_graph`](../heme_verify/replay.blood)
to require an exhausted graph, a successful implementation replay, and a
witness for every named goal. The
[diagnostics model](../verification/pull_diagnostics_tests.blood) tests
what an editor observes across changes and reopenings. For liveness,
[`heme_verify.liveness_graph`](../heme_verify/liveness.blood) checks the
conditions for an eventual outcome separately. See the
[verification guide](verification.md) for assumptions and limits.

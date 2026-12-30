# Working on Heme

The workspace pins Blood in `workspace.blood`. Use `blood guide` for language rules, `blood guide testing` for the test runner, `blood guide std` for library signatures and `blood show --sig NAME` for a specific API.

- Run `scripts/fetch.sh` once on a cold package cache. Iterate with `blood test -k 'part of the test name'`. After edits run `blood check`, `blood test` and `blood lint`.
- Start with a failing sibling `*_tests.blood` example for a bug. For a protocol change cover both an enabled handler and an unregistered method, valid and invalid inputs, exact response IDs, notification silence and the advertised capability.
- Keep ordinary provider code free of JSON and stdio. Keep each connection's mutable state in its session. Preserve every input edit in order.
- Use `verification/` to model observable state transitions. Update the model bounds and a regression test when extending a transition. For a new bounded model, tag the test `model`, use `heme_verify.replay_graph` with named transition goals and add the measured graph to `verification/coverage_tests.blood`. Run `scripts/verify.sh models`, inspect the names and hit counts in `dist/model-coverage.json` and check the negative controls. Keep the native peer in `checks/` independent of Heme and jsonrpc so it can detect a shared mistake.
- For a capability matrix, declare the goals up front in `heme_verify.Matrix`, call `case_checked()` after checking the complete response for each input and use `finish` with the expected input count. Include the matrix in the reporting test and check `dist/capability-coverage.json`.
- When adding a deliberate fault in `checks/mutations.blood`, pick one unique site and one stable test. Run `scripts/verify.sh mutations` and inspect `dist/mutation-coverage.json`. The same uncached test must complete on clean source and fail on the changed source. A timeout or crash invalidates the run.
- Use Blood for framework code, tests, verification and benchmarks. The editor-specific entry points remain in the languages their hosts require. No application-specific syntax belongs in `heme/`.
- Run `scripts/verify.sh` before submitting a change. See [the verification guide](docs/verification.md) for mutations, memory checks, editor tests, clean consumers and reproducible benchmark commands.

# Measure a real analyzer and request cancellation

Run these commands from the workspace root with the pinned Blood compiler.

```sh
scripts/fetch.sh
scripts/bench-workload.sh > workload.json
```

The [build script](../scripts/bench-workload.sh) fetches the source of
[Heme Python at 4fb9160](https://github.com/Ameyanagi/heme-python-lsp/tree/4fb9160e289230631d226d8f422edb8c038aa694/src)
and compiles it against the Heme sources in this checkout. It uses the workspace lockfile
and a temporary directory. You can supply a local clone containing that commit
with `scripts/bench-workload.sh ../heme-python-lsp`. Changes in that clone's
working tree have no effect. Manually dispatched CI runs include
`workload.json` in the latency artifact.

## Python analysis and navigation

The [independent Blood peer](../checks/workload.blood) sends UTF-16
requests over pipes for two generated CRLF modules. They have 64 and 1,024
helper functions, followed by a declaration and a call to `計算` after an emoji.
The real provider tokenizes and analyzes the module and rebuilds its symbol
index for each edit. It does not run the Python code.

Each cycle measures six exchanges in this order.

| Row | Timed exchange | Checked after receiving the frame |
| --- | --- | --- |
| `python-diagnose` | Replace the call's closing parenthesis with `]` | Exactly one bracket error, including its code, message, source, severity and UTF-16 range |
| `python-repair` | Restore the parenthesis | An empty diagnostic publication |
| `python-reindex` | Insert or remove the first line | An empty publication for the new version |
| `python-hover` | Hover over the call | Signature and current call range |
| `python-definition` | Jump from the call | Current declaration URI and range |
| `python-references` | Include the declaration | Both updated locations |

Every publication must identify the right document and version. Moving the first
line makes stale locations observable. Index maintenance is included in all
three edit measurements. The navigation rows query the index built by the
preceding edit. They measure a single open module and exclude editor rendering.

## Investigate a timing change

Keep the analyzer revision, Blood version and release flags fixed. For a
closer look, save the executables from a successful run. Pass a new
directory. Existing directories are left untouched.

```sh
scripts/bench-workload.sh --save-binaries ../before ../heme-python-lsp > first.json
```

After building the other revision into `../after`, run both pairs with
one copy of the [peer](../checks/workload.blood). Alternate which server
goes first and check the exit status of every run.

```sh
../after/checks workload ../before/python ../before/cancel > before.json
../after/checks workload ../after/python ../after/cancel > after.json
```

A library change can affect which analyzer helpers the release compiler
inlines. Compare the [snapshot and provider benchmarks](verification.md#benchmarks)
with the whole-process measurements. If the two disagree, inspect both
the analyzer and Heme. On Linux, setting `BLOOD_KEEP_SYMS=1` when building
with Blood 0.0.28 retains names for profiling. To check whether your
profiled executable still contains the same instructions, compare the
`.text` sections before interpreting the counts.

```sh
objcopy -O binary --only-section=.text ./python python.code
objcopy -O binary --only-section=.text ./python-with-names names.code
cmp python.code names.code
```

## Try a profile-guided Python build

Keep the normal release build as the baseline. To see how much compiler decisions affect a provider, train a second build on a separate input.

```sh
scripts/bench-workload.sh --save-binaries ../plain ../heme-python-lsp > plain.json
scripts/bench-workload.sh --profile-guided --save-binaries ../trained ../heme-python-lsp > trained.json
```

The optional flag needs Blood's profile runtime and a compatible LLVM profiler. The script uses `llvm-profdata-21` by default. Set `LLVM_PROFDATA` to the matching executable on your system. It stops on a failed training run or build.

1. Blood builds the pinned Python server with `--pgo=generate`.
2. The peer exercises a 128-function module and checks every response. These timings are discarded.
3. The script merges the counters and rebuilds with `--pgo=use`. Only the Python server uses that profile. The measured modules still contain 64 and 1,024 functions.
4. The result records `"python_training_functions":128`. Ordinary runs omit this field. With `--save-binaries`, the trained directory also contains `python.profdata`.

For repeated measurements, use the same peer and cancellation fixture. The last flag labels an already trained executable. It does not train the server.

```sh
../trained/checks workload ../plain/python ../plain/cancel > plain-repeat.json
../trained/checks workload ../trained/python ../plain/cancel --profile-guided > trained-repeat.json
```

Alternate the order of these two commands. Compare each operation and input size separately. This training input exercises the same kinds of edits as the timed ones. For a production service, collect a profile with the mix of documents and operations its users actually send.

## Threaded cancellation

Heme Python uses synchronous stdio. The two `threaded-` rows exercise the
[concurrent fixture](../tests/cancellation/main.blood) in a separate process.

1. Start a waiting hover. It polls its flag about once per 50 µs of work.
   Allow it 2 ms to start, outside the timing window.
2. Time `$/cancelRequest` through the complete `-32800` reply with the original ID.
3. Time the next hover and check the number of callbacks that observed cancellation.

If the counter stayed unchanged, the request may have been cancelled before
the callback started. Discard both latencies and report that attempt in
`cancelled_before_start`. Unexpected counts, IDs or errors fail the run.
The acknowledgement can arrive before the callback stops. The recovery row
measures how soon the same session can serve a new request.

## Reading the report

The peer discards 10 warm-up cycles and keeps 100 observations per row.
Each timer starts before writing a prepared message and stops at the complete
response frame. JSON validation runs outside that interval. The `samples` array
records initial document size in bytes, edits per message, sample count,
median, p95, p99 and maximum latency in nanoseconds. The median averages
the two middle observations. The other percentiles use nearest rank.

For comparisons, alternate runs on the same host with identical compiler and
provider revisions. Keep each report. Scheduling, allocator state and analyzer
cost can dominate individual timings. Use the [snapshot benchmarks](verification.md#benchmarks)
to isolate copying, line indexing and change detection.

# Transport framing model

The [framing model](../verification/framing_tests.blood) checks how `heme.Decoder` turns arbitrary reads into message bodies. Blood's `verify` package explores the finite model, then replays every reachable edge on a fresh decoder.

```sh
blood test --frozen -k 'transport framing'
blood test --frozen --engine vm -k 'transport framing'
```

## What it covers

The input is one fixed 56-byte stream holding two frames. The first body contains `é`, a blank line that looks like a header delimiter, and `🔬`. The second uses a lowercase header name without a space and the body `水!`. The bytes are written by hand, so an error in `heme.frame` cannot hide one in the decoder.

There are 14 cut points: inside each header name, between the digits of a length, inside and after each delimiter, inside three multibyte scalars, and at the end of each frame. A read may stop at any later cut, including one that spans both frames. `Next` asks for one body.

The model has 191 reachable states and 765 directed transitions. A state holds the bytes sent, the offset where the decoder last asked for more input, the frames delivered, the last answer and whether EOF would be clean. Recording the last wait makes the checker replay all 105 ordered pairs of offsets, counting the start, with an unsuccessful poll between the two reads.

The model knows only where the two frames end. It does not parse headers. After every step the test:

- compares the exact body or the request for more input,
- calls `finish`, which must succeed only when every byte sent belongs to a delivered frame,
- sends the rest of the stream to a disposable copy, which must yield exactly the remaining bodies and a clean end.

A wrong answer is reported as a differing state. The adapter never refuses an event.

## Negative controls

The test adapter deliberately introduces two faults. Each must produce an exact `Edge` witness of kind `ConformDrift`.

| Fault | Witness |
| --- | --- |
| Bytes after the first frame are discarded on delivery | `Read { upto: 41 }`, `Next` |
| A read that is not complete UTF-8 on its own is dropped | `Read { upto: 23 }` |

## Limits

- There is one stream of two valid frames. Bad headers, charsets, size limits, oversized bodies and buffer reuse are outside the model. The [framing tests](../heme/wire/framing_tests.blood) cover them with fixed examples and random fragmentation.
- Cuts are chosen offsets, not every byte. The same tests cut a single frame at every byte.
- The caller drains the decoder before supplying more bytes, as its contract requires.
- The adapter tracks the offset, the last wait and the number of bodies returned. The decoder does not expose them.
- Conformance replays one shortest path to each state. Histories with more than one failed poll before the last wait can collapse into the same state.
- `Intake`, stdio, blocking reads and liveness are outside the model.

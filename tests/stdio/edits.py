"""Seeded differential testing against Python's Unicode string model."""

import argparse
import random
import re

from wire import finish, message, request, run, start


BREAK = re.compile(r"\r\n|\r|\n")
PARTS = ("a", " ", "TODO", "TODO", "🧑‍⚖️", "🔬", "法", "９", "e\u0301", "é", "\t",
         "\0", '"', "\\", "\r", "\n", "\r\n", "\u2028", "\u2029")
URIS = ("untitled:実験#1", "virtual://review/scope%20two")


def units(text, encoding):
    if encoding == "utf-8":
        return len(text.encode())
    if encoding == "utf-16":
        return len(text.encode("utf-16-le")) // 2
    return len(text)


def boundaries(text, encoding):
    """Map editor positions to Python indices, skipping the gap inside CRLF."""
    points = []
    start_index = 0
    for number, line in enumerate(BREAK.split(text)):
        for i in range(len(line) + 1):
            pos = {"line": number, "character": units(line[:i], encoding)}
            points.append((start_index + i, pos))
        end = start_index + len(line)
        start_index = end + (2 if text.startswith("\r\n", end) else 1)
    return points


def markers(text, encoding):
    for line_number, line in enumerate(BREAK.split(text)):
        for match in re.finditer("TODO", line):
            start_column = units(line[:match.start()], encoding)
            yield {"start": {"line": line_number, "character": start_column},
                   "end": {"line": line_number, "character": start_column + 4}}


def random_text(rng, size):
    return "".join(rng.choice(PARTS) for _ in range(size))


def batch(rng, text, encoding):
    edits = []
    for _ in range(rng.randint(1, 5)):
        if rng.random() < 0.09:
            text = random_text(rng, rng.randrange(35))
            edits.append({"text": text})
            continue
        points = boundaries(text, encoding)
        first = rng.randrange(len(points))
        last = rng.choice((first, rng.randrange(first, len(points))))
        left, start_pos = points[first]
        right, end_pos = points[last]
        replacement = random_text(rng, rng.randrange(8))
        edits.append({"range": {"start": start_pos, "end": end_pos}, "text": replacement})
        text = text[:left] + replacement + text[right:]
    return text, edits


def trace(binary, encoding, seed, count, mirror):
    rng = random.Random(seed)
    initial = "測定 🔬 TODO\r\n\nαé\rTODO"
    texts = {uri: initial for uri in URIS}
    versions = {uri: 1 for uri in URIS}
    outgoing = [start(encoding)]
    expected = []

    def check(uri):
        text = texts[uri]
        spans = list(markers(text, encoding))
        if not mirror:
            expected.append(("diagnostics", (uri, versions[uri], spans)))
        at = spans[-1]["start"] if spans else {"line": 0, "character": 0}
        number = len(expected)
        outgoing.append(request("hover", uri, at["line"], at["character"], number))
        value = text if mirror else ("TODO marks an unfinished task." if spans else None)
        expected.append(("hover", (number, value)))

    for uri in URIS:
        outgoing.append(message("textDocument/didOpen", {"textDocument": {
            "uri": uri, "version": 1, "languageId": "test", "text": initial,
        }}))
        check(uri)

    total_edits = 0
    for i in range(count):
        uri = rng.choice(URIS)
        versions[uri] += rng.randint(1, 5)
        texts[uri], edits = batch(rng, texts[uri], encoding)
        total_edits += len(edits)
        item = {"uri": uri, "version": versions[uri]}
        outgoing.append(message("textDocument/didChange", {
            "textDocument": item, "contentChanges": edits,
        }))
        if i % 7 == 0:
            outgoing.append(message("textDocument/didChange", {
                "textDocument": dict(item, version=item["version"] - 1),
                "contentChanges": [{"text": "stale TODO"}],
            }))
        check(uri)

    output = run(binary, b"".join(outgoing) + finish())
    caps = output[0]["result"]["capabilities"]
    if caps["positionEncoding"] != encoding or caps["textDocumentSync"]["change"] != 2:
        raise AssertionError(f"Unexpected capabilities {caps!r}")
    if output[-1] != {"jsonrpc": "2.0", "id": "shutdown", "result": None}:
        raise AssertionError("Missing shutdown response")
    if len(output) != len(expected) + 2:
        raise AssertionError(f"Received {len(output)} replies, expected {len(expected) + 2}")
    for index, ((kind, want), msg) in enumerate(zip(expected, output[1:-1], strict=True)):
        if kind == "diagnostics":
            if msg.get("method") != "textDocument/publishDiagnostics" or "id" in msg:
                raise AssertionError(f"Invalid diagnostic envelope {msg!r}")
            p = msg["params"]
            got = (p["uri"], p["version"], [d["range"] for d in p["diagnostics"]])
        else:
            result = msg["result"]
            got = (msg["id"], result["contents"]["value"] if result is not None else None)
        if got != want:
            raise AssertionError(f"Reply {index} ({kind})\nexpected {want!r}\nreceived {got!r}")
    return total_edits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary")
    parser.add_argument("--mirror", action="store_true", help="check the external snapshot consumer")
    parser.add_argument("--steps", type=int, default=150)
    parser.add_argument("--seed", type=int, default=1209)
    parser.add_argument("--seeds", type=int, default=4)
    args = parser.parse_args()
    if args.steps < 1 or args.seeds < 1:
        parser.error("steps and seeds must be positive")
    for encoding in ("utf-8", "utf-16", "utf-32"):
        total = 0
        for seed in range(args.seed, args.seed + args.seeds):
            try:
                total += trace(args.binary, encoding, seed, args.steps, args.mirror)
            except Exception as exc:
                raise AssertionError(f"Replay {encoding} with --seed {seed} --seeds 1 "
                                     f"--steps {args.steps}") from exc
        print(f"{encoding} passed {args.seeds * args.steps} batches, {total} edits")


if __name__ == "__main__":
    main()

"""Compare built servers with warmed, serialized stdio round trips."""

import argparse
import json
import math
import platform
import statistics
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests" / "stdio"))
from wire import finish, message, read_frame, request, start  # noqa: E402


URI = "untitled:bench"
LINE = "第一条 🔬 A sample section with ordinary prose and stable line breaks.\n"


def measure(binary, kib, samples, batch_size):
    lines = kib * 1024 // len(LINE.encode())
    original = LINE * lines + "測定 🔬 TODO"
    rows = []
    with subprocess.Popen([binary.resolve()], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        def exchange(data):
            begin = time.perf_counter_ns()
            proc.stdin.write(data)
            proc.stdin.flush()
            reply = read_frame(proc.stdout)
            elapsed = (time.perf_counter_ns() - begin) / 1_000_000
            if "error" in reply:
                raise AssertionError(reply)
            return elapsed, reply

        def diagnostic(data, version):
            elapsed, msg = exchange(data)
            params = msg["params"]
            if (msg["method"] != "textDocument/publishDiagnostics" or
                    params["version"] != version or len(params["diagnostics"]) != 1):
                raise AssertionError(msg)
            return elapsed

        try:
            _, init = exchange(start())
            capabilities = init["result"]["capabilities"]
            item = dict(uri=URI, version=1, languageId="notes", text=original)
            diagnostic(message("textDocument/didOpen", {"textDocument": item}), 1)
            version = 1
            kinds = [("hover", max(150, samples)), ("full", samples)]
            if capabilities["textDocumentSync"]["change"] == 2:
                kinds.append(("ranged", samples))
                if batch_size and kib == 1024:
                    kinds.append(("batch", min(samples, 20)))
            for kind, count in kinds:
                times = []
                for index in range(count + 10):
                    if kind == "hover":
                        elapsed, reply = exchange(request("hover", URI, lines, 7, index))
                        if reply.get("id") != index or not reply.get("result"):
                            raise AssertionError(reply)
                    else:
                        version += 1
                        replacement = "B" if version % 2 else "A"
                        if kind == "full":
                            changes = [{"text": original.replace("A sample", replacement + " sample", 1)}]
                        else:
                            changes = []
                            for i in range(batch_size if kind == "batch" else 1):
                                pos = dict(line=i % lines, character=7)
                                changes.append({"range": {"start": pos, "end": dict(pos, character=8)},
                                                "text": replacement})
                        data = message("textDocument/didChange", {
                            "textDocument": {"uri": URI, "version": version}, "contentChanges": changes})
                        elapsed = diagnostic(data, version)
                    if index >= 10:
                        times.append(elapsed)
                times.sort()
                rows.append({
                    "binary": binary.name, "kind": kind, "bytes": len(original.encode()), "n": count,
                    "edits": batch_size if kind == "batch" else int(kind != "hover"),
                    "p50": round(statistics.median(times), 5),
                    "p95": round(times[math.ceil(len(times) * 0.95) - 1], 5),
                    "p99": round(times[math.ceil(len(times) * 0.99) - 1], 5),
                    "max": round(times[-1], 5),
                })
            _, reply = exchange(finish())
            if reply["id"] != "shutdown" or proc.wait(timeout=5) != 0:
                raise AssertionError("Unclean shutdown")
        finally:
            if proc.poll() is None:
                proc.kill()
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", nargs="+", type=Path)
    parser.add_argument("--samples", type=int, default=100)
    parser.add_argument("--batch-size", type=int, default=100)
    args = parser.parse_args()
    if args.samples < 1 or args.batch_size < 0:
        parser.error("samples must be positive and batch size cannot be negative")
    rows = [row for binary in args.binary for kib in (1, 128, 1024)
            for row in measure(binary, kib, args.samples, args.batch_size)]
    print(json.dumps({"platform": platform.platform(), "unit": "ms", "rows": rows}, indent=2))


if __name__ == "__main__":
    main()

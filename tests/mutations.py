"""Check that the verification suite detects selected source-level regressions."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
# Each mutation has one target site and one named test that must actually fail.
MUTATIONS = (
    ("incorrect initialization error", "heme/session/server.blood",
     '-32002, "Server not initialized"', '-32601, "Server not initialized"',
     "all reachable lifecycle transitions"),
    ("missed shutdown transition", "heme/session/server.blood",
     "server.phase = .Shutdown", "server.phase = .Ready",
     "all reachable lifecycle transitions"),
    ("lost refresh watermark", "heme/session/documents.blood",
     "next > lost.version", "next < lost.version",
     "ordered incremental overlays"),
    ("retained consumed frames", "heme/wire/framing.blood",
     "if decoder.start > 0 {", "if decoder.start > decoder.buffer.len() {",
     "steady pipeline ending mid-body"),
)


def run(work, case, test, failing):
    result = subprocess.run(
        ["blood", "test", "--json", "--frozen", "-k", test],
        cwd=work, text=True, capture_output=True, timeout=120,
        env=dict(os.environ, BLOOD_NO_VERDICT_CACHE="1"),
    )
    try:
        report = json.loads(result.stdout)
    except ValueError as exc:
        raise RuntimeError(f"Blood did not return a test report for {case}\n"
                           f"{result.stderr[-2000:]}") from exc
    ok = (result.returncode == int(failing) and report["failed"] == int(failing)
          and report["executed"] == 1 and report["picked"] == 1
          and report["refused"] == 0 and report["skipped"] == 0)
    if not ok:
        raise AssertionError(f"Unexpected mutation result for {case}\n"
                             f"{result.stdout[-2000:]}\n{result.stderr[-1000:]}")


def main():
    with tempfile.TemporaryDirectory(prefix="heme-check-") as temp:
        work = Path(temp)
        for name in ("heme", "verification", "example"):
            shutil.copytree(ROOT / name, work / name, ignore=shutil.ignore_patterns(".blood"))
        for name in ("workspace.blood", "package.lock"):
            shutil.copy2(ROOT / name, work / name)
        for case, path, before, after, test in MUTATIONS:
            target = work / path
            original = target.read_text()
            if original.count(before) != 1:
                raise AssertionError(f"Review the mutation site in {path} for {case}")
            run(work, case, test, failing=False)
            target.write_text(original.replace(before, after))
            run(work, case, test, failing=True)
            target.write_text(original)
            print(f"Detected {case}")


if __name__ == "__main__":
    main()

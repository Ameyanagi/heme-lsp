"""Small independent JSON-RPC peer used by the native process tests."""

import io
import json
import subprocess
from pathlib import Path


def frame(body):
    return b"Content-Length: %d\r\n\r\n" % len(body) + body


def message(method, params=None, request_id=None):
    obj = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        obj["params"] = params
    if request_id is not None:
        obj["id"] = request_id
    return pack(obj)


def pack(obj):
    return frame(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode())


def initialize(encoding=None):
    capabilities = {}
    if encoding:
        capabilities["general"] = {"positionEncodings": [encoding, "utf-16"]}
    return message("initialize", {"processId": None, "rootUri": None,
                                  "capabilities": capabilities}, "init")


def request(method, uri, line, column, request_id):
    return message("textDocument/" + method, {
        "textDocument": {"uri": uri},
        "position": {"line": line, "character": column},
    }, request_id)


def start(encoding=None):
    return initialize(encoding) + message("initialized", {})


def finish():
    return message("shutdown", request_id="shutdown") + message("exit")


def read_frame(stream):
    header = stream.readline()
    if not header.startswith(b"Content-Length: ") or not header.endswith(b"\r\n"):
        raise AssertionError(f"Invalid frame header {header[:200]!r}")
    length = int(header.split(b":", 1)[1])
    if stream.readline() != b"\r\n":
        raise AssertionError("Expected a blank line after Content-Length")
    data = stream.read(length)
    if len(data) != length:
        raise AssertionError(f"Truncated response {len(data)}/{length}")
    msg = json.loads(data.decode("utf-8"))
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        raise AssertionError(f"Invalid JSON-RPC response {msg!r}")
    return msg


def decode(data):
    stream = io.BytesIO(data)
    replies = []
    while stream.tell() < len(data):
        replies.append(read_frame(stream))
    return replies


def run(binary, data, status=0):
    proc = subprocess.run([Path(binary).resolve()], input=data, capture_output=True, timeout=20)
    if proc.returncode != status:
        raise AssertionError(f"Process exit {proc.returncode}, expected {status}\n"
                             f"{proc.stderr[-2000:].decode(errors='replace')}")
    if status == 0 and proc.stderr:
        raise AssertionError(f"Unexpected stderr {proc.stderr[-1000:]!r}")
    return decode(proc.stdout)

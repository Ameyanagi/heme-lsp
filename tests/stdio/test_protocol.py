"""Regression cases requiring the actual executable, pipes and OS exit status."""

import os
import subprocess
import unittest
from pathlib import Path

from wire import decode, finish, frame, initialize, message, pack, run, start


SERVER = Path(os.environ.get("HEME_SERVER", "./notes-lsp")).resolve()


class ProtocolTests(unittest.TestCase):
    def test_exit_does_not_wait_for_end_of_input(self):
        stop = pack({"jsonrpc": "2.0", "id": 3, "method": "shutdown", "params": None})
        leave = pack({"jsonrpc": "2.0", "method": "exit", "params": None})
        with subprocess.Popen([SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            try:
                proc.stdin.write(start() + stop + leave)
                proc.stdin.flush()
                self.assertEqual(proc.wait(timeout=5), 0)
                output = decode(proc.stdout.read())
            finally:
                if proc.poll() is None:
                    proc.kill()
        self.assertEqual([m["id"] for m in output], ["init", 3])
        self.assertIsNone(output[-1]["result"])

    def test_closed_output_is_a_controlled_error(self):
        with subprocess.Popen([SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as proc:
            proc.stdout.close()
            try:
                proc.stdin.write(initialize())
                proc.stdin.flush()
                self.assertEqual(proc.wait(timeout=5), 1)
                self.assertTrue(proc.stderr.read())
            finally:
                if proc.poll() is None:
                    proc.kill()

    def test_bad_frame_ends_connection_even_when_followed_by_good_input(self):
        for header in (b"Content-Length: 1\r\ncontent-length: 2",
                       b"Content-Length: 16777217", b"Bad Header: x", b"x" * 8193):
            with self.subTest(header=header[:32]):
                self.assertEqual(run(SERVER, header + b"\r\n\r\n" + start(), status=1), [])
        self.assertEqual(run(SERVER, b"Content-Length: 100\r\n\r\n{}", status=1), [])

    def test_unsupported_charset_gets_one_error_before_disconnect(self):
        packet = b"Content-Type: application/vscode-jsonrpc; charset=latin1\r\n" + initialize()
        output = run(SERVER, packet, status=1)
        self.assertEqual(len(output), 1)
        self.assertEqual(output[0]["error"]["code"], -32700)
        self.assertIsNone(output[0]["id"])

    def test_invalid_json_recovers_at_next_frame_and_responses_stay_silent(self):
        packets = [
            start(), frame(b"{"), frame(b"\xff"), frame(b"[]"),
            pack({"jsonrpc": "2.0", "id": 7, "result": None, "error": {}}),
            pack({"jsonrpc": "2.0", "id": 7, "result": None}),
            message("$/cancelRequest", {"id": "late"}),
            message("$/unknown", request_id=0),
            message("x/unknown", request_id="0"), finish(),
        ]
        replies = run(SERVER, b"".join(packets))
        self.assertEqual([m["id"] for m in replies], ["init", None, None, None, 0, "0", "shutdown"])
        self.assertEqual([m["error"]["code"] for m in replies[1:-1]],
                         [-32700, -32700, -32600, -32601, -32601])

    def test_lifecycle_early_exit_and_eof(self):
        self.assertEqual(run(SERVER, message("exit"), status=1), [])
        self.assertEqual(run(SERVER, b"", status=1), [])
        output = run(SERVER, start() + message("shutdown", request_id=9), status=1)
        self.assertIsNone(output[-1]["result"])

    def test_large_burst_preserves_order_without_backing_up_stdout(self):
        stream = b"".join(message("extension/missing", request_id=i) for i in range(4096))
        output = run(SERVER, start() + stream + finish())
        self.assertEqual(len(output), 4098)
        for i, msg in enumerate(output[1:-1]):
            self.assertEqual(msg["id"], i)
            self.assertEqual(msg["error"]["code"], -32601)


if __name__ == "__main__":
    unittest.main()

# Demo stdio checks

This standalone Blood 0.0.30 package uses only the standard library. Run it
from this directory with absolute paths to the extracted executables and
the demo examples. The peer reads the samples and sends their contents over
stdio. All simulated edits stay in memory.

```sh
blood check --frozen
blood test --frozen
blood lint --frozen
blood build --frozen --release demochecks.main -o "$BIN_DIR/demochecks"
"$BIN_DIR/demochecks" "$BIN_DIR" "$EXAMPLES_DIR"
```

| Executable in `BIN_DIR` | Folder in `EXAMPLES_DIR` |
| --- | --- |
| `heme-us-law-lsp` | `US-Law` |
| `heme-jp-law-lsp` | `JP-Law` |
| `heme-us-patent-lsp` | `US-Patent` |
| `heme-jp-patent-lsp` | `JP-Patent` |
| `heme-blood-lsp` | `Blood` |
| `heme-python-lsp` | `Python` |

Each server gets fresh sessions for `file:` and suffixless `untitled:` URIs.
The peer checks the handshake, IDs, invalid requests, UTF-16 positions,
diagnostics, outlines, definitions and shutdown. The law and patent checks
also reopen the same URI under foreign language IDs and require silence on
open, change and close. Patent checks apply the second of three versioned
Quick Fixes, verify navigation and references, undo the edit and require
fresh fixes. Each failure identifies the service and URI scheme. The process
exits with status 1 if any session fails.

The VS Code smoke test separately covers installation, activation and editor
commands. This peer needs no editor profile.

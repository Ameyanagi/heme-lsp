# Try six Heme servers in VS Code

The Linux x64 demo contains six VSIX packages, fictional examples and an isolated launcher. You need desktop VS Code. The demo includes the compiled servers and leaves your usual profile alone.

1. Download `heme-vscode-example` from the latest successful main run of [VS Code examples](https://github.com/Ameyanagi/heme-lsp/actions/workflows/demo.yml). GitHub may require you to sign in to download a workflow artifact. Extract the artifact to get the example ZIP and its checksum.
2. Run these commands in the extracted folder.

```sh
sha256sum --check heme-vscode-linux-x64.zip.sha256
unzip heme-vscode-linux-x64.zip
cd heme-vscode-linux-x64
bash start.sh
```

The launcher installs the extensions into a temporary VS Code profile, opens the examples in Restricted Mode, and removes the profile when the window closes. If `code` is outside your shell path, use `VSCODE_BIN=/path/to/bin/code bash start.sh`. The sample files live in the extracted folder. Save changes there if you want to keep them or extract a fresh copy to reset.

To install only the Japanese patent server in the temporary profile, use `bash start.sh jp-patent`. The other choices appear below. With no argument the launcher installs all six. Follow the [keyboard and navigation exercises](../demos/vscode/README.md). The first one starts at a missing reference in claim 5. There is an emoji before the number, so highlighting just that digit exercises Unicode positioning.

## Where the code lives

| Service | Launcher argument | First task |
| --- | --- | --- |
| [Heme US Patent](https://github.com/Ameyanagi/heme-us-patent-lsp) | `us-patent` | Choose Claim 2 from the Quick Fix menu and undo the edit. |
| [Heme JP Patent](https://github.com/Ameyanagi/heme-jp-patent-lsp) | `jp-patent` | Change `請求項９` to `請求項２` and follow the link to the heading. |
| [Heme US Law](https://github.com/Ameyanagi/heme-us-law-lsp) | `us-law` | Follow a section reference from one fictional title to another. |
| [Heme JP Law](https://github.com/Ameyanagi/heme-jp-law-lsp) | `jp-law` | Jump from a named act and article to the corresponding open draft. |
| [Heme Blood](https://github.com/Ameyanagi/heme-blood-lsp) | `blood` | Jump from a call in an order to a function in a receipt. |
| [Heme Python](https://github.com/Ameyanagi/heme-python-lsp) | `python` | Find references to a function and try a delimiter error. |

If you installed the previous combined extensions in your usual profile, disable or uninstall `heme-local.heme-law` and `heme-local.heme-patent` there before adding their successors. The historical repositories keep their original commits. The new packages retain the draft file extensions and language IDs. Each uses a distinct extension ID, command, process and diagnostic source.

The programs inspect open text. A service that uses another document needs it open. The programming examples use lexical analysis. The drafting examples check structure and references. They do not determine compliance, validity or filing readiness.

## Rebuild and verify

This optional integration build runs on Linux x64 with Blood 0.0.26, Clang 16 or later, Git, Bash, Node.js 24 with npm, zip, unzip and the usual GNU utilities. A local VS Code executable and display or Xvfb are required for the smoke test. The core library has no editor or Node.js dependency.

```sh
scripts/package-demo.sh
scripts/test-demo.sh
```

The [independent Blood test client](../demos/vscode/checks/) uses only the standard library. The script reads the executable out of each VSIX and checks the real protocol over standard I/O, including replies, diagnostic isolation and the exact versioned edits. The desktop tests then open saved and unsaved examples with all six installed. A fresh profile for each individual launcher checks its installed extension, first cursor position and one useful action.

The [lock file](../demos/vscode/servers.lock) pins each independent Git commit. The packager uses a local sibling repository when the commit is available, otherwise it fetches that revision from GitHub. Only committed sources enter the build. Each application has its own dependency lock, including its Heme version. Building requires network access for uncached dependencies. Each VSIX includes licensing information. The checksum checks for corruption and does not authenticate the publisher.

The [desktop smoke test](../demos/vscode/smoke.cjs) verifies activation in both orders and checks that switching the same document to plain text clears its warnings. The [workflow](../.github/workflows/demo.yml) publishes the tested ZIP as a build artifact. It does not publish to a marketplace. See the [workflow study](workflows.md) for the design priorities and the installed-extension baseline.

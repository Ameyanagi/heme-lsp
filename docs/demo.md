# Try six Heme servers in VS Code

The Linux x64 demo contains six VSIX packages, fictional examples and an isolated launcher. You need desktop VS Code. The demo includes the compiled servers and leaves your usual profile alone.

[See the six screenshots](#screenshots) or [follow a Quick Fix from start to finish](vscode.md) with the smaller Notes example.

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

## Screenshots

These screenshots use the six [pinned extensions](../demos/vscode/servers.lock) in VS Code's Restricted Mode. Open the files from the extracted `examples` folder. For cross-file navigation, keep both tabs open.

### Blood

Open `Blood/receipt.blood` and `Blood/order.blood`. In the loop in `order.blood`, put the caret on `subtotal` and run **Peek Definition**. The preview shows the function in `receipt.blood` while the call stays visible above it.

![Peek Definition connects the subtotal call in order.blood to its definition on line 15 of receipt.blood.](screenshots/blood.png)

### Python

In `Python/greeter.py`, run **Find All References** on `greet` on line 14. Check the three locations. They include the definition and two calls. The identical spelling in the comment on line 15 is absent.

![The References view lists three results for greet in greeter.py, with the call after the rocket emoji selected.](screenshots/python.png)

### US patent claims

Open `US-Patent/dew.uspat`. On line 17, claim 5 refers to a missing claim 9. Invoke **Quick Fix** on the underlined digit. Compare the three excerpts and select **Change reference to Claim 2**. Only the digit changes. Use **Undo** to restore the warning.

![Three Quick Fix choices appear under the missing reference in claim 5. Claim 2 is highlighted.](screenshots/us-patent.png)

### Japanese patent claims

In `JP-Patent/dew.jppat`, delete only the full-width `９` on line 19. Run **Trigger Suggest** after `請求項` and choose `請求項２`. The entry inserts the full-width digit `２` at the caret.

![The Japanese completion menu offers four claim numbers with 請求項２ selected and an excerpt beside it.](screenshots/jp-completion.png)

### US law

Open `US-Law/station.uslaw` and `US-Law/observatory.uslaw`. In the observatory draft, use **Peek Definition** on `98 U.S.C. § 101`. Both drafts have a section 101. The title number selects **Comet log** in the station draft.

![The reference on line 4 of observatory.uslaw opens section 101, Comet log, in station.uslaw.](screenshots/us-law.png)

### Japanese law

Open `JP-Law/lantern.jplaw` and `JP-Law/chart.jplaw`. On line 9 of the chart draft, hover over `第二条` after `「星灯法」`. The hover identifies the other draft and its heading `（灯火）`. Run **Go to Definition** to visit it.

![The hover in chart.jplaw identifies 星灯法 第二条 and its heading 灯火 in the other open draft.](screenshots/jp-law-hover.png)

## Rebuild and verify

This optional integration build runs on Linux x64 with Blood 0.0.28, Clang 16 or later, Git, Bash, Node.js 24 with npm, zip, unzip and the usual GNU utilities. A local VS Code executable and display or Xvfb are required for the smoke test. The core library has no editor or Node.js dependency.

The test client uses the workspace compiler. The six archived server revisions each select Blood 0.0.26, which can be installed alongside it without changing the default.

```sh
blood toolchain install 0.0.26
scripts/package-demo.sh
scripts/test-demo.sh
```

The [independent Blood test client](../demos/vscode/checks/) uses only the standard library. The script reads the executable out of each VSIX and checks the real protocol over standard I/O, including replies, diagnostic isolation and the exact versioned edits. The desktop tests then open saved and unsaved examples with all six installed. A fresh profile for each individual launcher checks its installed extension, first cursor position and one useful action.

The [lock file](../demos/vscode/servers.lock) pins each independent Git commit. The packager uses a local sibling repository when the commit is available, otherwise it fetches that revision from GitHub. Only committed sources enter the build. Each application has its own dependency lock, including its Heme version. Building requires network access for uncached dependencies. Each VSIX includes licensing information. The checksum checks for corruption and does not authenticate the publisher.

The [desktop smoke test](../demos/vscode/smoke.cjs) verifies activation in both orders and checks that switching the same document to plain text clears its warnings. The [workflow](../.github/workflows/demo.yml) publishes the tested ZIP as a build artifact. It does not publish to a marketplace. See the [workflow study](workflows.md) for the design priorities and the installed-extension baseline.

# Try four Heme servers together

The Linux x64 demo contains four VSIX packages, fictional examples and an isolated launcher. It runs on desktop VS Code with no Blood compiler, Python interpreter or package installation in your normal profile.

1. Download `heme-vscode-example` from the latest successful main run of [VS Code examples](https://github.com/Ameyanagi/heme-lsp/actions/workflows/demo.yml). GitHub may require you to sign in to download a workflow artifact. Extract the artifact to get the example ZIP and its checksum.
2. Run these commands in the extracted folder.

```sh
sha256sum --check heme-vscode-linux-x64.zip.sha256
unzip heme-vscode-linux-x64.zip
cd heme-vscode-linux-x64
bash start.sh
```

The launcher installs the extensions into a temporary VS Code profile, opens the examples in Restricted Mode, and removes the profile when the window closes. If `code` is outside your shell path, use `VSCODE_BIN=/path/to/bin/code bash start.sh`. The sample files live in the extracted folder. Save changes there if you want to keep them or extract a fresh copy to reset.

Follow the [keyboard and navigation exercises](../demos/vscode/README.md). The first one starts at claim 5 in a fictional US patent draft. It includes an emoji before the warning so the exercise tests Unicode positions as well as analysis.

## Where the code lives

| Service | First task |
| --- | --- |
| [Heme Patent](https://github.com/Ameyanagi/heme-patent-lsp) | Check a missing claim in US and Japanese drafts and follow an earlier claim. |
| [Heme Law](https://github.com/Ameyanagi/heme-law-lsp) | Open a pair of drafts and follow a section or article across them. |
| [Heme Blood](https://github.com/Ameyanagi/heme-blood-lsp) | Jump from a call in an order to a function in a receipt. |
| [Heme Python](https://github.com/Ameyanagi/heme-python-lsp) | Find the references to a function and try a delimiter error. |

The programs inspect open text. A service that uses another document needs it open. The programming examples use lexical analysis. The drafting examples check structure and references. They do not determine compliance, validity or filing readiness.

## Rebuild and verify

This optional integration build runs on Linux x64 with Blood 0.0.26, Clang 16 or later, Git, Bash, Node.js 24 with npm, zip, unzip and the usual GNU utilities. A local VS Code executable and display or Xvfb are required for the smoke test. The core library has no editor or Node.js dependency.

```sh
scripts/package-demo.sh
scripts/test-demo.sh
```

The [lock file](../demos/vscode/servers.lock) pins each independent Git commit. The packager uses a local sibling repository when the commit is available, otherwise it fetches that revision from GitHub. Only committed sources enter the build. Each application has its own dependency lock, including its Heme version. Building requires network access for uncached dependencies. Each VSIX includes licensing information. The checksum checks for corruption and does not authenticate the publisher.

The [smoke test](../demos/vscode/smoke.cjs) installs the actual VSIX files from the ZIP into another disposable profile, starts a separate driver extension and checks activation, language detection, ranges, navigation and diagnostic isolation across six modes. A second clean profile exercises the unsaved examples and checks that the language-specific defaults leave ordinary code alone. The [workflow](../.github/workflows/demo.yml) publishes the tested ZIP as a build artifact. It does not publish to a marketplace. See the [workflow study](workflows.md) for the design priorities and the installed-extension baseline.

# Follow a Quick Fix in VS Code

Open a note, inspect a warning and let the Notes server turn `TODO` into `DONE`. This walkthrough uses the [Blood server](../example/main.blood), the [VS Code client](../editors/vscode/extension.cjs) and the [sample note](../example/sample.notes) in the same checkout.

Already running the example? [Jump to the first screenshot](#1-find-the-warning).

## Launch the example

Install [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28), Git, Clang 16 or newer, Node.js with npm, and VS Code. The commands below use a Bash shell with `code` on the path.

```sh
git clone https://github.com/Ameyanagi/heme-lsp.git
cd heme-lsp
scripts/fetch.sh
blood build --release --frozen example.main -o notes-lsp
npm ci --prefix editors/vscode --ignore-scripts
code --extensionDevelopmentPath="$PWD/editors/vscode" "$PWD/example/sample.notes"
```

If you already have a checkout, run the last four commands from its root. Work in the new **Extension Development Host** window. Check the language mode in the bottom right. It should say **Heme Notes**.

## 1. Find the warning

Open **View → Problems**. The sample has one warning, **Unfinished task**, on line 2. Select the warning to jump to the four underlined letters.

![VS Code underlines TODO after 測定 and a microscope emoji. The Problems panel shows one Unfinished task warning on line 2.](screenshots/diagnostic.png)

The space, emoji and Japanese characters before `TODO` matter. The server measures the prefix with `doc.encoding().units(...)`. A byte offset would put the underline in the wrong place. In this session the editor uses UTF-16 and displays the start as column 7.

## 2. Read the hover

Point at `TODO`. VS Code combines the diagnostic with the provider’s explanation, “TODO marks an unfinished task.” Move the pointer to `spectrum` and the explanation disappears.

![The hover over TODO shows the unfinished-task diagnostic and the explanation from the Notes server.](screenshots/hover.png)

The `analyze` and `hover` handlers both call `markers`. That keeps the hover range aligned with the warning, even after an edit changes the length of the prefix.

## 3. Ask for a Quick Fix

Put the caret inside `TODO`. Open **Quick Fix** with the light bulb or **Ctrl+.** on Linux and Windows, **Command+.** on macOS. Choose **Mark task as done**.

![The Quick Fix menu beside TODO offers Mark task as done.](screenshots/quick-fix.png)

The `quick_fixes` handler checks the current selection against the current document. It returns a [code action](actions.md) with a text edit for just the marker. A warning left over from an older document cannot choose the text to replace.

## 4. Check the edit and undo

The note now says `測定 🔬 DONE check the spectrum`. The surrounding text stays intact. The server publishes an empty diagnostics list and the warning disappears from **Problems**.

![The note now contains DONE in place of TODO. The Problems panel reports no problems in the workspace.](screenshots/done.png)

Run **Edit → Undo** once. Both `TODO` and its warning should return. For a second experiment, add another `TODO` on a new line, select both lines and run **Mark 2 selected tasks as done**. One Undo restores both markers.

## If the warning is missing

- **Plain Text** in the status bar means the language mode is wrong. Open `example/sample.notes` in the development window or select **Heme Notes** from the language picker.
- **Heme Notes** with no diagnostics can mean the client could not start the executable. Check that `notes-lsp` sits at the repository root, then run **Developer: Reload Window** from the Command Palette.
- **No code actions available** can mean the caret is outside the marker. Put it between the `T` and the first `O`.

## Test the same behavior

The [editor test](../editors/vscode/test.cjs) exercises real VS Code requests. To check the server on its own, keep the executable from the first step and run the independent protocol client from the repository root.

```sh
blood build --release --frozen checks.main -o heme-checks
./heme-checks protocol ./notes-lsp
```

Next, [write a hover provider](../README.md#build-your-first-server), [replay edits with TestClient](test-client.md) or [try the six example servers](demo.md).

# Try Heme in VS Code

Extract this folder on a Linux x64 desktop with VS Code installed. In this folder run `bash start.sh`. Keep the terminal open until you close the example window. If the `code` launcher is outside PATH, use `VSCODE_BIN=/path/to/bin/code bash start.sh`.

The launcher checks the bundled files, installs four extensions in a temporary profile, and opens the examples in Restricted Mode. All servers are compiled Blood executables. You can use them without installing Blood or Python. Closing the window removes the temporary profile. Saved edits stay in the extracted examples. To reset them, extract a fresh copy.

## Try the missing reference

1. Open `Patents/dew.uspat`. The last line of claim 5 refers to claim 9, which is absent.
2. Delete only the `9`, press Ctrl+Space and choose **Claim 2**. The warning clears.
3. Hover over the new `2`. Ctrl+click it to jump to the heading on line 8. Press Shift+F12 to see the heading and both references, including the range 1–3.
4. Open `Patents/dew.jppat` and try the same repair with `請求項９`. Expand the Outline section in Explorer to see the five headings.

## Start without a file

Use Ctrl+Shift+P and type **Heme**. The patent and law commands open a US or Japanese example. **Heme Blood: Open Example** opens a pair of programs. These commands create unsaved copies. Close a previous pair before reopening the same example to avoid duplicate definitions. In an empty tab, use **Change Language Mode** to choose a drafting language, Heme Blood or Python. Ordinary plain text stays unchanged until you choose a mode.

In Japanese, try **Heme Patent** and select the Japanese example. Press F8 to move to the warning for `請求項９`. The editor preserves full-width digits when inserting a completion. The status for the active language describes what it checks.

## Try the other three servers

- **Law** — Open `Law/station.uslaw` and `Law/observatory.uslaw`. In the observatory draft, Ctrl+click the section number following `98 U.S.C.`. Open `Law/lantern.jplaw` alongside `Law/chart.jplaw` and follow `第二条` in the chart draft.
- **Blood** — Open `Blood/receipt.blood` before `Blood/order.blood`. Hover over `subtotal` in the loop, then Ctrl+click to see the definition in the receipt.
- **Python** — Open `Python/greeter.py`, hover over `greet` on line 14 and press Shift+F12. Add an extra `)` and undo it to see the diagnostic appear and clear.

The examples are fictional. Navigation uses open documents. The drafting tools inspect text structure and cross-references only. A clean Problems panel says nothing about legal validity. The programming tools use lexical analysis and have documented limits. Source revisions are in `SOURCES.txt`. Each VSIX contains the original-code licenses and third-party notices.

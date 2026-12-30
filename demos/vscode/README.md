# Try Heme in VS Code

On a Linux x64 desktop with VS Code installed, extract this folder and run `bash start.sh`. Keep the terminal open until you close the example window. If the `code` launcher is outside PATH, use `VSCODE_BIN=/path/to/bin/code bash start.sh`.

The launcher checks the bundled files, installs six extensions in a temporary profile and opens the examples in Restricted Mode. Each server is a compiled Blood program. You can try them without installing Blood or Python. Closing the window removes the temporary profile. Saved edits stay in the extracted examples. To reset them, extract a fresh copy.

## Choose one server

Each command below installs only the named extension in its own temporary profile. The two patent tools have separate parsers, diagnostic sources and commands. The two law tools are also separate.

| Run from the extracted folder | VS Code command category | Examples folder |
| --- | --- | --- |
| `bash start.sh us-patent` | Heme US Patent | `US-Patent` |
| `bash start.sh jp-patent` | Heme JP Patent | `JP-Patent` |
| `bash start.sh us-law` | Heme US Law | `US-Law` |
| `bash start.sh jp-law` | Heme JP Law | `JP-Law` |
| `bash start.sh blood` | Heme Blood | `Blood` |
| `bash start.sh python` | Heme Python | `Python` |

## Repair a claim and check the result

1. The default demo opens `US-Patent/dew.uspat` on line 17. Claim 5 refers to claim 9, which is missing. Press F8 if the cursor has moved.
2. On the `9` press Ctrl+. and choose the entry for **Claim 2**. Inspect the excerpt first. No choice is preferred. Only the number changes.
3. Hover over the new `2`. Ctrl+click it to jump to the heading on line 8. Shift+F12 shows the heading and both references, including the range 1–3. Press Esc to close the reference list.
4. Press Ctrl+Z once. The `9` and its warning return. To try completion, delete the `9` and press Ctrl+Space.
5. Open `JP-Patent/dew.jppat` and repeat the repair on line 19. Expand **Outline** to see the five headings.

**日本語の例**　`bash start.sh jp-patent` で日本の特許請求の範囲の例を開きます。19行目の「請求項９」の数字にカーソルを置いて Ctrl+. を押し、候補の引用先を確認してから請求項２を選択します。全角数字のまま置き換わります。Ctrl+Z で元に戻せます。

## Navigate documents

For a cross-file jump, **visit both tabs**. VS Code can leave the second tab unloaded until you select it. The servers inspect the text of open documents.

- **US law** — Select `US-Law/station.uslaw`, then `US-Law/observatory.uslaw`. Ctrl+click `101` after `98 U.S.C.`. The title number distinguishes this target from the local section with the same number.
- **JP law** — Open `JP-Law/lantern.jplaw` and `JP-Law/chart.jplaw`. Follow `第二条` after `「星灯法」` in the chart draft.
- **Blood** — Open `Blood/receipt.blood` and `Blood/order.blood`. Ctrl+click `subtotal` in the loop to see its definition.
- **Python** — Open `Python/greeter.py`. Hover over `greet` on line 14 and press Shift+F12. Add an extra `)` and undo it to see a warning appear and clear.

## Start without a file

In an empty window press Ctrl+Shift+P and type **Heme**. Choose **Open Example** under one of the categories above. Each command creates unsaved examples. The law and Blood commands load both sides of a cross-file jump. Close saved examples first to avoid duplicate definitions. In an empty tab, use **Change Language Mode** to choose a drafting language, Heme Blood or Python. Plain text stays unchanged until you choose a mode.

The examples are fictional. The drafting tools check text structure and cross-references only. They do not establish legal validity. The programming tools use lexical analysis and have documented limits. Source revisions are in `SOURCES.txt`. Each VSIX contains licenses and third-party notices.

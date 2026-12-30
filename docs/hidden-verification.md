# Hidden buffer model

An editor can hold an open file without sharing its text with Heme. The server might filter out the document’s language or skip synchronization for its notebook. Heme must then refuse to [edit that file as closed](closed-files.md) until every holder has closed it. The [hidden buffer model](../verification/hidden_buffer_tests.blood) checks the reachable states and transitions in a small workspace. Blood replays each transition as JSON-RPC messages through `Server.handle`.

```sh
BLOOD_JOBS=1 blood test --frozen -k 'every hidden buffer' -k 'hidden holder' -k 'hidden cell'
```

## State and inputs

A text document and two notebooks share one file. The first notebook can also hold an extra file. The model tracks three things.

- **Phase** records whether the editor is before or after `initialized`.
- **Buffers** records whether the text document is open, which cells the first notebook has, and whether the second notebook is open. After an open that names no file, all of this is unknown.
- **Edit** records whether an edit prepared earlier is still usable. It covers every file that was closed when it was made.

| Input | Expected result |
| --- | --- |
| Open or close the text document or a notebook | Only that holder changes. A close of something that is not open does nothing |
| Add the extra cell, or remove the shared one | Only the first notebook changes |
| Add or remove a cell with the current or an older version | Nothing is acquired or released. A pending edit stays usable |
| Send a change for a closed notebook | Its cells stay available for closed-file edits |
| Retry an identical text or notebook open | The retry keeps the same holders and preserves a pending edit |
| Close or change without `jsonrpc`, or with damaged metadata | The same as the intact message |
| Close with a repeated or missing target, method or parameters, or of the wrong kind | Nothing is released |
| Open a document or a cell without a readable URI | Every file is refused for the rest of the connection |
| Propose | A new edit of every closed file |

An input that changes a holder retires the earlier edit. No input may produce a reply.

The model has no hold counts, versions or revisions. To test one holder, the test copies the server, closes all other views and asks `closed_document` whether the file is still open. It also checks another spelling of the shared file, an unrelated file, and that closing everything releases everything. `prepare_edit` decides whether the edit is usable.

## Result

82 states and 1,147 transitions, with depth 7 and 21 named goals. The same graph is replayed twice, for a server without notebook support and for one that filters out this notebook type. These take different paths through Heme.

The whole graph runs natively. The Blood VM has a step budget for each test, so it replays two parts of the same model, each explored completely.

| Part | States | Transitions |
| --- | ---: | ---: |
| All three holders of the shared file, without cell changes | 32 | 288 |
| The first notebook with both cells and its damaged messages | 22 | 195 |

Three more tests plant ten tracking defects in the messages, for both servers, and require the shortest counterexample for each.

| Defect | Counterexample |
| --- | --- |
| An ignored notebook is not tracked | `OpenSecond` |
| A close before `initialized` is lost | `OpenText`, `CloseText` |
| A text close also releases notebooks | `OpenSecond`, `CloseText` |
| A damaged change is dropped with its new cell | `OpenFirst`, `TornAddExtra` |
| A late change releases a cell | `OpenFirst`, `LateDrop` |
| A change for an unopened notebook acquires a cell | `OrphanChange` |
| A late addition acquires a cell | `OpenFirst`, `LateAdd` |
| An identical open retires the edit | `OpenText`, `Propose`, `OpenText` |
| An ambiguous close is guessed | `OpenText`, `VagueClose` |
| An open without a name is dropped | `NamelessText` |

## Limits

- Two shared files, three holders and one connection. The [session tests](../heme/session/hidden_opens_tests.blood) cover random histories and more kinds of damage. The [notebook model](../verification/notebook_tests.blood) covers notebooks that Heme synchronizes.
- The editor opens nothing twice and changes only an open notebook.
- The model tries a late change only after the edit is retired. The effect on an edit that is still fresh falls outside this graph.
- Messages above the size limit and unparseable JSON are not included.
- Replay follows one shortest path to each state. Other histories that reach it could differ internally. It sends every message of a path again, but observes each distinct history once.
- These guarantees apply to the states and inputs listed above.

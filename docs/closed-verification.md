# Closed file model

The [closed file model](../verification/closed_edit_tests.blood) checks [edits of files that are not open](closed-files.md). A rename callback edits an open document and a closed file together. Blood explores every state of the model and replays each transition through the callback, Heme's wire messages and `TestClient`. The file contents are strings in the test. Nothing reads a disk.

```sh
BLOOD_JOBS=1 blood test --frozen -k 'edit of a closed file never' -k 'closed file faults produce'
```

## State and inputs

The model records three things and no version or revision number:

- **Buffer:** the closed file is closed, or open under the same URI, under another spelling, or in a language the server filters out.
- **Renamed:** both files have the new name, or neither does.
- **Edit:** none, fresh, retired (the contents must be declared again) or superseded (the open document changed).

| Input | Expected result |
| --- | --- |
| Open the file in one of the three ways, or close it | An open retires a fresh edit. Closing does not revive it |
| Change the open document | The edit is superseded |
| Change an unrelated document | Only the declared contents are retired |
| Propose | A new edit, or a refusal while the file is open |
| Send the previous edit again | Accepted while fresh, otherwise `-32801` |
| Accept with contents declared now | Applied if the file is closed and the open document is unchanged |
| Accept with the contents from the proposal | Applied only while fresh |
| Accept with unsuitable contents | Refused if they are missing, repeated, too short or under another spelling, and by plain `apply` |

After each input the test checks that:

- Unsaved text in a visible buffer is unchanged.
- The open document and the closed file agree on the name. A refused edit leaves the open document's version alone.
- Both spellings of the file are refused while it is open and accepted while it is closed.
- Another closed file can still be edited.

## Result

22 states and 174 transitions, with depth 4 and 14 named goals. `closed_edit_coverage()` adds them to the [model report](verification.md).

A second test plants three editor mistakes and requires the shortest counterexample for each:

| Mistake | Counterexample |
| --- | --- |
| A filtered buffer is never reported | `OpenHidden` |
| Retired contents are silently declared again | `Propose`, `WriteOther`, `AcceptOld` |
| `PreparedEdit.external` is ignored | `Propose`, `Accept` |

## Approval of a project rename

The [review matrix](../heme/testing/review_matrix_tests.blood) takes a rename through the provider, wire response and test editor. One open buffer and two closed files share four decisions. Two groups have the same label and different descriptions. The editor can approve either one.

The matrix checks all 16 subsets of approvals with and without an unconditional insertion, in UTF-8, UTF-16 and UTF-32. Each of the 96 cases checks text after an emoji, insertion order, the open version, and the exact set of closed files returned. The eight default Blood seeds run all cases on the VM. The [capability report](verification.md#measure-model-coverage) lists the cases separately from the state graph.

```sh
blood test --frozen --engine vm -k 'a rename across buffers'
```

## Overlapping files

The [overlap tests](../heme/features/closed_overlap_tests.blood) build each file from a volume and a list of names. Every use picks another spelling, with different letter case, escapes, separators and hosts. The names, not the URIs, decide which files overlap. The tests compare that with two answers from Heme:

- Whether a closed file is edited after an operation on the file, its folder or something below it. Random edits mix closed files with creates, renames and deletes. The provider and the decoder must refuse the same ones.
- Whether a before callback edits a closed file at or below a pending target. A file that only changes letter case can still be edited under its old name.

```sh
blood test --frozen --engine vm --tag property --fuzz 256 heme/features/closed_overlap_tests.blood
```

## Moving a folder of open files

Heme counts protected files under each parent. A single-file move can
use those counts directly. For repeated small folder moves in a larger
workspace, Heme also records each folder's immediate children. Removing
a child swaps its last sibling into the vacated slot.

The [directory model](../heme/features/resource_tree_model_tests.blood)
replays 672 transitions among 64 states. It checks every subset of five
paths before and after building the child lists. A path may itself have
children, and two names may share a prefix. A flat scan checks the counts,
enumerations and each sibling's slot. Three negative controls lose a
path during indexing, retain a deleted path or confuse prefix siblings.
[Longer randomized histories](../heme/features/resource_paths_tests.blood)
vary insertion order and the point where indexing starts.

## Limits

- One closed file, one open target, UTF-16 and an editor with `documentChanges`. The [feature tests](../heme/features/closed_edit_tests.blood) cover other encodings, missing capabilities, file operations, annotations, notebooks and damaged messages.
- The file never changes on disk between reading and applying. Heme cannot detect that.
- The model does not check that a buffer the editor never reports is safe. The first planted mistake shows that it is not.
- `TestClient` stands in for the editor. A real editor may apply a null version differently.
- Replay follows one shortest path to each state. Other histories that reach it could differ internally.
- This is a safety check of a finite model, not a proof for all inputs.

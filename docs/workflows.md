# Editing with Heme

Start with one task. In the [fictional patent exercise](../demos/vscode/README.md), a writer sees claim 5 refer to a missing claim 9. They need to find the problem, inspect the alternatives, deliberately choose one, check the destination and undo the change if necessary. The same sequence applies to a programmer fixing a broken reference. A drafter also needs to know which version of which text was searched.

This is the design and test plan for that experience. The [demo guide](demo.md) describes what the packaged build actually does.

## Evidence

In December 2026 we ran ten fresh profiles of VS Code 1.151.1 on Linux x64, each with all four locally installed extensions in Restricted Mode. The baseline used [Blood b817455](https://github.com/Ameyanagi/heme-blood-lsp/tree/b817455c4eaef41b34fdb294ae429d53d12ce1c8), [Python 85afe4a](https://github.com/Ameyanagi/heme-python-lsp/tree/85afe4a96b1696136b2e782fc63b8127874a0b6c), [Law 269789e](https://github.com/Ameyanagi/heme-law-lsp/tree/269789eaa4fdc21ec6611624311df99b0c31af94) and [Patent dd275d1](https://github.com/Ameyanagi/heme-patent-lsp/tree/dd275d196e2923d93a5065f127fd42f4ac900421). These observations describe those revisions. See [the current demo pins](../demos/vscode/servers.lock) for later builds.

| Observation | Consequence for the design |
| --- | --- |
| All six modes returned symbols for saved examples. Only Python returned symbols for the corresponding unsaved sample in all ten runs. | Test creating an unsaved document and choosing its language before writing any files. |
| The US warning on claim 9 was repeated in hover, with zero Quick Fixes in ten runs. | Give a new piece of information or omit the hover. Let the writer inspect actual earlier headings at the warning. |
| The scripted deletion and completion took two undo steps to restore the original sentence. | A selected fix should be a single versioned edit with one undo. Retain completion for new text. |
| The example launcher changed general editor settings. A clean untrusted profile marked ordinary Japanese characters and full-width spaces. | Test Japanese in a clean profile. Scope exceptions to the affected drafting language. Keep invisible control warnings. |
| A reference to a pre-amendment article could jump to the current article. Renumbering headings by hand could also leave a valid number pointing to a different claim. | Check authority and edition before offering a target. An existing number alone cannot prove the intended referent. |

**Measurement method.** A temporary variant of the [installed-extension test](../demos/vscode/smoke.cjs) opened the nine examples in order. The first US patent outline took a median 143 ms from requesting the file through showing it and receiving symbols. Deleting the digit and asking for completion took a median 23 ms. Inserting the chosen number and observing the warning disappear took a median 4 ms. These times include editor scheduling, callbacks and retries at 15 ms intervals. The probe checked unsaved copies at 750 and 1,500 ms after opening the last one. It queried Quick Fixes at the diagnostic range, normalized escaped spaces in hover text and checked undo against the original sentence. The measurements exclude starting VS Code and installing extensions. They describe one machine and these examples. They provide no estimate of human task time, user preference or typical latency on large files.

### First follow-up

We repeated the same ten-profile probe after updating [Patent a410c30](https://github.com/Ameyanagi/heme-patent-lsp/tree/a410c302728cb21b6f20fba7187ecc36d044df2d), [Law 54d5685](https://github.com/Ameyanagi/heme-law-lsp/tree/54d5685a38feb5604f39c91a9a7f7ee3c313dc27) and [Blood 9b0d5b5](https://github.com/Ameyanagi/heme-blood-lsp/tree/9b0d5b5613289077b47a5c50db7e11ee9c8c727a). Python stayed at the baseline revision. Unsaved copies returned symbols in 60 of 60 checks, up from 10 of 60. The diagnostic repeated in zero of ten hovers, down from ten. The repair still required manual completion. Starting with these revisions, CI exercises both file opening and unsaved examples with all four extensions in the same profile.

## What to improve first

1. **Give the right answer or explain the limit.** On a law citation, distinguish a matching article in this draft, a named authority in another open draft, an unavailable target and an ambiguous reference. Never substitute today's Article 1 for `改正前の第一条`. Prefer an explanation on request over warnings for every excerpt. In a program, distinguish a local definition from a same-spelled name elsewhere. If closing a tab removes a target, make the open-document limit discoverable.
2. **Let people start from the editor.** Offer a Command Palette action to open a fictional example as an unsaved copy. The language picker should work in a new buffer and in a file the writer deliberately reclassified. A generic text file must stay quiet by default. Display one scoped language status with the analysis scope and startup failures. Keep the path usable with a keyboard and without write access.
3. **Finish the correction.** Navigate via Problems or Next Problem. Offer a short, labelled choice at the warning. Show the identifier and enough surrounding text to distinguish candidates. For a missing claim, the writer picks the replacement. Give no candidate automatic preference. Preserve full-width digits, punctuation and the rest of the sentence. One undo restores the text and warning. Offer no action if the range, referent, document version or edit is unsafe.
4. **Reduce interruption.** Group duplicate reports when two versions of a document are open. Link to the conflicting declaration. In Japanese drafts give Japanese explanations with stable machine-readable codes. Check IME composition and the caret just after a token. Let a Python user choose one provider for overlapping features.
5. **Scale navigation before adding another panel.** Use Outline, Peek, references, folding and highlights to show structure in the draft. Next, search across known open documents. Consider a dependency tree only after testing tasks where those tools are inadequate.

## Which layer owns the work?

| Layer | Responsibility | Acceptance check |
| --- | --- | --- |
| Heme in Blood | Negotiation, encoding, typed requests, versioned edits, diagnostics, cancellation and tests | Test registered and absent handlers, stale inputs, invalid ranges and exact reply IDs. Run the same request through an independent protocol peer. |
| Language service in Blood | Meaning, uncertainty, safe edits, target identity, localized explanations | A service can reject an uncertain target and prove what a proposed edit preserves. No file format, jurisdiction or keyword list enters Heme. |
| VS Code extension | Selectors, sample commands, language status, configuration and recovery | Start from a clean profile with no prior workspace trust. Test the installed VSIX from cold activation, a language switch, an unsaved edit, close and reopen. Avoid changing global preferences. |
| Documentation and tooling | Working examples and repeatable tests for maintainers and agents | A fresh consumer can build the README, use a typed in-process client, run the stdio peer and reproduce the editor checks. Examples need no private documents or external analysis service. |

## What existing tools teach us

- [VS Code document selectors](https://code.visualstudio.com/api/references/document-selector) distinguish local files from untitled documents. Use both with an explicit language ID. Keep virtual and remote inputs outside the selector until the service supports them. Follow [Workspace Trust](https://code.visualstudio.com/api/extension-guides/workspace-trust) at startup. The demo should run bundled code and never execute a workspace program.
- VS Code has [walkthroughs](https://code.visualstudio.com/api/ux-guidelines/walkthroughs), [contextual status](https://code.visualstudio.com/api/references/vscode-api#LanguageStatusItem) and [notification guidance](https://code.visualstudio.com/api/ux-guidelines/notifications). A sample command and a short status explanation come first. Keep routine diagnostics in the editor.
- [VS Code accessibility](https://code.visualstudio.com/docs/configure/accessibility/accessibility) covers announced problem navigation and Accessible View. [Quick Fix and Refactor Preview](https://code.visualstudio.com/docs/editing/refactoring) work from the keyboard. For Linux, try F8, Shift+F8, Ctrl+. and the command names if the desktop captures a shortcut. Check dark, light and high-contrast themes, zoom, Japanese composition, screen reader output and key-only recovery. Automated provider checks cover part of this list.
- [Harper](https://writewithharper.com/docs/integrations/visual-studio-code) exposes corrections, dictionaries and ignore controls. [LTeX+](https://ltex-plus.github.io/ltex-plus/vscode-ltex-plus/setting-scopes-files.html) documents where user decisions are stored. Start with local actions. Any future suppression needs an explicit scope, a way to reverse it and a clear explanation before persisting changes. [Ruff](https://docs.astral.sh/ruff/editors/features/) separates manual choices from routine bulk fixes.
- [Patent Bots](https://www.patentbots.com/feature-overview) and [特許ストーリー](https://www.ibr.co.jp/patstory/check_help.html) illustrate dependency navigation and checking. Number changes can have procedural consequences. For instance, [37 CFR 1.126](https://www.ecfr.gov/current/title-37/section-1.126) restricts renumbering during US prosecution. Do not infer the stage of a draft or renumber on save. A clean structural check cannot establish legal validity.
- [UK Lawmaker](https://help.lawmaker.legislation.gov.uk/help/live/references) distinguishes internal and external links and shows invalid or edited references. [VSCode-Lawtext](https://github.com/yamachig/VSCode-Lawtext) already supports Japanese legal text and references. A [2024 Digital Agency presentation, page 9](https://www.digital.go.jp/assets/contents/node/basic_page/field_ref_resources/2bffaa69-0ae4-4dc0-8db8-111703402ef6/e94b03b5/20240418_meeting_digital-system-reform-wg-legal-practice_outline_01.pdf#page=9) describes a gap for relative references such as `前条` in a drafting workflow at that time. This is a good test case for conservative resolution. Preserve uncertainty for excerpts and missing predecessors.

The external examples come from their publishers’ documentation. We did not benchmark competitors. In particular, a plain text file has no durable reference identity after an arbitrary external edit.

## Verification before broader use

Use the [LSP code action](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_codeAction) and [workspace edit](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspaceEdit) contracts. Honor the requested action kind and client support. A delayed result must never edit a newer snapshot silently. Keep correction tests separate from the analyzer that suggested them.

| Exercise | What can go wrong | What to record |
| --- | --- | --- |
| Paste a Japanese claim into an unsaved tab, choose its mode, find an error and correct it with the keyboard | The picker changes the label while the service stays idle, the IME triggers a premature fix, or a full-width space draws a warning | First useful result, unexpected warnings, exact text after one undo |
| Open two acts with identically numbered articles, follow a citation, close one and try again | A jump lands on the wrong act, edition or tab | Correct targets, wrong targets and unresolved cases separately |
| Insert a claim in a draft with a range, then follow the end points and inspect dependencies | A new number silently changes a range's membership | Sets of resolved source and target identities before and after any proposed rewrite |
| Open Python beside another provider or close Blood's supporting document | Duplicate actions or unexplained empty results | Duplicate items, visible analysis scope and recovery steps |
| Build an external provider, replay malformed edits and inspect diagnostic codes without a GUI | Public tests rely on an undeclared dependency, or an editor test passes while a raw response is wrong | Clean dependency graph, reply IDs, versions and text from an independent client |

A follow-up study with consenting users should observe task completion, wrong turns, undo and recovery, using only fictional documents. Test English and Japanese sessions, different input methods and keyboard-only use. Do not collect file contents or assume a passing integration test demonstrates usability.

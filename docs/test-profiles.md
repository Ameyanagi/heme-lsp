# Test capability profiles

`heme.TestOptions` supports built-in client capability profiles and typed capability customization so tests do not have to hand-craft raw JSON capability blobs.

## Built-in profiles

Choose a `heme.TestProfile` on `heme.TestOptions`:

- `TestProfile.Minimal`: bare client (`{}`) with no optional capabilities enabled. Changing `encoding` (away from `.Utf16`) or setting `prefer_markdown: true` still advertises that preference while keeping all optional capabilities disabled. An editor like this can still [resolve](resolution.md#capabilities) the detail and documentation of a completion.
- `TestProfile.Standard` (default): backward-compatible profile used by `TestClient.new` and `TestOptions {}`. Advertises UTF-16 (or `options.encoding`), plain text (or Markdown), versioned workspace edits with resource operations, workspace folders, file operations, workspace/document symbols, code actions with resolve, prepare-rename (with `prepareSupportDefaultBehavior: 1`), completion with resolve, and push/pull diagnostics.
- `TestProfile.Modern`: opts in to mature LSP capabilities currently supported by Heme, including `window` (`workDoneProgress`, `showDocument`, action item properties), `workspace` (`configuration`, `applyEdit`, [change annotations](change-annotations.md), [snippet text edits](snippet-edits.md), `normalizesLineEndings`, `failureHandling: "transactional"`, `metadataSupport`, refresh requests, dynamic registration), `textDocument` (`signatureHelp` with offsets/active/inactive parameter support, navigation `linkSupport`, `documentLink` tooltips, code action [tags and help](actions.md#mark-generated-actions), `foldingRange` kinds and collapsed text, `semanticTokens` full/delta/range with the standard LSP 3.18 token types (including `label`) and modifiers, `inlineValue`, `inlayHint` with all resolve properties, `filters.relativePatternSupport`, dynamic registration, completion list defaults with `applyKind`, insert text modes), and `notebookDocument` synchronization dynamic registration. With `prefer_markdown: true` it also accepts Markdown diagnostic messages.

Profiles describe protocol capability tiers rather than any specific editor implementation.

```blood
let minimal = heme.TestClient.with_options(
    my_server(),
    move heme.TestOptions { profile: .Minimal },
)?

let modern = heme.TestClient.with_options(
    my_server(),
    move heme.TestOptions { profile: .Modern, encoding: .Utf8, prefer_markdown: true },
)?
```

The modern profile advertises both dynamic notebook synchronization and execution summaries. To test an editor that supplies a summary without declaring support, use the same `NotebookCellInput.execution_summary` with the minimal profile. The callback can inspect both the [cell and the advertised flag](notebooks.md#inspect-snapshots-and-events).

## Customizing one group or patching capabilities

Define a small `@derive(std.Json)` struct for just the capability fields you want to change and apply it without losing the rest of the profile:

- `options.patch_capability_group(group, patch)?`: deep-merge into one top-level group (`General`, `Window`, `Workspace`, `TextDocument`, `NotebookDocument`, `Experimental`) using RFC 7396 merge patch (nested objects merge, arrays and primitives replace, `null` removes a key).
- `options.set_capability_group(group, value)?`: replace one top-level group while keeping all other groups.
- `options.remove_capability_group(group)`: remove one top-level group.
- `options.patch_capabilities(patch)?`: deep-merge a typed object across multiple top-level groups.

```blood
@derive(Copy, std.Json)
priv struct ConfigOff { configuration: bool = false }

let options = heme.TestOptions { profile: .Modern, encoding: .Utf8 }
options.patch_capability_group(.Workspace, ConfigOff {})?
let client = heme.TestClient.with_options(my_server(), move options)?
```

Patches run at initialization time on top of the selected profile, `encoding`, and `prefer_markdown`, so changing `options.encoding` or `options.prefer_markdown` before `TestClient.with_options` still applies unless a patch explicitly overrides `general.positionEncodings` or `hover.contentFormat`.

## Validation and full explicit overrides

- `patch_capabilities`, `patch_capability_group`, and `set_capability_group` reject malformed JSON, unpaired UTF-16 surrogates, duplicate keys (including Unicode-escaped duplicates), excessive nesting, and non-object values for standard object groups (`General`, `Window`, `Workspace`, `TextDocument`, `NotebookDocument`). `Experimental` accepts any valid JSON value.
- `options.set_capabilities(value)` remains a full explicit override and clears any prior patches.
- Setting `options.capabilities_json = .Some(raw)` without patches still passes `raw` verbatim so protocol resilience tests can send deliberately malformed capabilities. Combining `capabilities_json` with patches requires `raw` to be a valid, duplicate-free JSON object.

## Place the cursor by example

Use a marker to describe what a user typed. `open_at` removes it before
the service sees the text and returns a position in the negotiated encoding.

```blood
let at = client.open_at(uri, "text", "🔬 |water")?
let result = client.hover(uri, at)?
let span = client.find(uri, "water")?
assert span.start == at
```

Use `marker: "◆"` as the final argument if the source uses `|` itself.
The marker must occur exactly once. `find` looks up a unique literal in
the latest readable server snapshot. For a repeated literal, choose a
zero-based occurrence with `client.find_nth(uri, "water", 1)?`. Overlapping
starts count. An empty search string or a boundary between CR and LF
fails the test. The lookups leave earlier diagnostics and messages intact.

When testing synchronization itself, compare the server text with an
expected string as well. Deriving all positions from a mistaken snapshot
can otherwise hide a missed change.

# Completion and resolve model

The [completion model](../verification/completion_tests.blood) checks `textDocument/completion` and `completionItem/resolve` through Heme's public JSON-RPC wire under explicit modern client capabilities. Blood's `verify` package explores the finite model to exhaustion, then replays every reachable edge on a fresh server.

```sh
blood test --frozen -k 'completion and resolve' -k 'completion fault' -k 'completion resolve regression'
blood test --frozen --engine vm -k 'completion and resolve' -k 'completion fault' -k 'completion resolve regression'
```

## What it covers

The session negotiates explicit modern capabilities (`utf-16`, snippets, `insertReplaceSupport`, `labelDetailsSupport`, `commitCharactersSupport`, `preselectSupport`, `deprecatedSupport`, `tagSupport`, `markdown` documentation, and `resolveSupport` for `detail`, `documentation`, `additionalTextEdits`, and `command`). It starts with three open documents: the target `untitled:doc` containing `"\nma🔬p"` at version 1, a mutable sibling `untitled:other`, and a static live sibling `untitled:foreign` used to mint a valid cross-document seal.

The model has 17 reachable states and 155 directed transitions. A state holds the target document status (`Closed` or `Live`), the saved offer status (`None`, `Fresh`, `Stale`, or `Reopened` at version 1 after a close and reopen), and the last wire outcome (`Silent`, `Offered`, `NullCompletion`, `Resolved`, `ContentModified`, or `InvalidParams`).

The model offers ten inputs:

- `Open`, `Edit`, `EditOther`, and `Close`: document lifecycle and incremental UTF-16 edits. Reopening after `Close` uses version 1 and the exact same text, which must still leave pre-close offers stale. Edits on `untitled:other` must leave fresh offers on `untitled:doc` intact.
- `Complete`: `textDocument/completion` on `untitled:doc`, returning a rich sealed item when live and `null` when closed.
- `Resolve` and `ResolveRebuilt`: `completionItem/resolve` with the saved item, and with rebuilt presentation fields, an unknown `"future":[1]` member, and valid `additionalTextEdits`. Both resolve when fresh (emitting the resolver's `window/logMessage`, merged fields, intact sealed `data`, and preserved `"future"` member) and return `-32801` (`CONTENT_MODIFIED`) without invoking the resolver when stale or reopened.
- `ResolveTampered` and `ResolveBadEdits`: tampering a sealed field (`label`) or injecting `additionalTextEdits` overlapping `replace_range`. Both return `-32602` (`INVALID_PARAMS`) when fresh, and `-32801` (`CONTENT_MODIFIED`) when stale or reopened (because live document lookup precedes checksum and edit validation), without invoking the resolver.
- `ResolveForeignSeal`: transplanting a live sealed `data` object minted on `untitled:foreign` onto `untitled:doc`'s item. Because `untitled:foreign` stays live, Heme finds it and rejects the seal mismatch with `-32602` in every state.

Each step checks JSON-RPC version, exact request IDs (numeric `11` for completion, string `"res-1"` for resolve), message count (two messages with `window/logMessage("resolved")` only when the resolver runs; one message otherwise), non-leaking error messages on `-32801`, and exact merged fields. `observe` derives document state from `Server.documents()` and offer freshness from a disposable server copy over the public wire.

## Negative controls

Each planted fault runs in its own `@tag("model")` test and must yield an exact shortest `Edge` witness of kind `ConformDrift`.

| Fault | Shortest witness |
| --- | --- |
| Same-version, same-text reopen accepts a pre-close offer | `Complete`, `Close`, `Open`, `Resolve` |
| Sealed-field tampering bypasses integrity verification | `Complete`, `ResolveTampered` |
| Document edit fails to invalidate a prior offer | `Complete`, `Edit`, `Resolve` |

## Regression coverage

A sibling `@tag("model")` regression test exercises behaviors kept outside the finite alphabet:

- Immediate (data-less) items echo byte-for-byte across live, edited, and closed documents without calling the resolver.
- Re-resolving an already-resolved item succeeds while live and fails with `-32801` once modified.
- Stale-version `didChange` is ignored and preserves freshness; empty `didChange` (`contentChanges: []`) with a higher version retires both original and already-resolved offers.
- Invalid incremental edits (`needs_refresh`) block both `completion` and `resolve` with `-32801`, and full-text recovery keeps pre-invalidation offers stale.
- Full tamper matrix across `label`, `kind`, `filterText`, `sortText`, `insert`/`replace`/`newText`, `insertTextFormat`, 64-bit `data.value`, `data.check`, duplicate keys, out-of-range `additionalTextEdits`, cross-document revision swaps, and structurally malformed `data` (which fails with `-32602` even after edits or close).
- Servers without a registered `resolve_completion` handler omit `resolveProvider` and `data`, and reject `completionItem/resolve` with `-32601`.

## Limits

- The model negotiates one explicit modern capability set. Older or missing capability defaults are outside this model.
- One target document, two siblings, and one fixed cursor position are exercised; trigger kinds, partial-result progress, cancellation, and concurrent execution are outside the model.
- Conformance replays one shortest path to each abstract state; histories that collapse to the same state can differ in version numbers or internal revision counters.
- This is a safety check over the declared abstraction, not a proof over arbitrary JSON inputs or liveness.

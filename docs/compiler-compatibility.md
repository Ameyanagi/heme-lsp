# Compiler compatibility

Known Blood 0.0.26 limitations that affect code using Heme.

## `UseUninit` after a closure in a branch

Blood can refuse a valid handler with this error:

```text
[lower] unsupported ownership: BIR ownership rule UseUninit: reading from an uninitialized or already-moved slot
```

It happens when a handler declares a local inside an `if`, `match` or loop, captures it in a closure there, and reads `ctx` or `ctx.document` after that block. The error points at the later read, not at the closure.

**Declare the captured local before the block.**

```blood
priv fn analyze(mut s: Session, ctx: heme.Context, mut client: heme.Client) {
    let doc = ctx.document
    let hit = false // Inside the if, Blood 0.0.26 refuses the reads of doc below.
    if s.drafts.index_of_str_opt(doc.uri()) is .Some(i) {
        s.drafts.with_value_mut(i, |mut n| { n += 1; hit = n > 3 })
        if hit { return }
    }
    s.drafts.insert(doc.uri().to_owned(), doc.text().len())
}
```

Moving the block into a helper that returns the flag also works. Binding `ctx.document` again after the block does not.

### Cause

This is a compiler limitation. It needs no Heme code:

```blood
namespace repro

pub struct Doc { size: u64 }
@derive(Copy)
pub struct Context { document: view Doc, hook: fn() -> () }

pub fn size(doc: Doc) -> u64 { doc.size }
pub fn apply(f: () -> ()) { f() }

pub fn analyze(ctx: Context, known: bool) -> u64 {
    if known {
        let hit = false
        apply({ => hit = true })
        if hit { return 0 }
    }
    size(ctx.document)
}
```

`blood check` refuses the last read. It accepts the program if `hook` is a `u64`, or if `let hit = false` moves above the `if`.

`heme.Context` has contained function values since [`57d28d7`](https://github.com/Ameyanagi/heme-lsp/commit/57d28d7), in the private record behind `is_cancelled` and `flush`. The same handler passes on the parent of that commit. The spelling of `Server.new` makes no difference.

### Why Heme keeps the function values

- Direct calls fix the handler, but the VM test engine then refuses handlers that call `is_cancelled` or `flush`: `host effects require native execution`.
- A `Vec`, `Box` or enum around the function values does not help.
- `Shared` cannot lend them to a callback, because function values are not `Portable`.

After a compiler update, run `blood check` on the program above. If it passes, this section can go.

# Convert paths and file URIs

An editor names files with URIs. A project scan, a compiler or a settings file uses paths. `heme.file_path` and `heme.file_uri` convert between them and fail rather than name a different file.

```blood
let path = heme.file_path("file:///work/a%20b/100%25.md", .Posix)?
assert path == "/work/a b/100%.md"
assert heme.file_uri(path, .Posix)? == "file:///work/a%20b/100%25.md"
```

Neither function looks at the disk. A result does not show that the file exists or that your server may read it. A URI can also name a file on another machine.

## Open a neighboring file

This definition provider reads a relative path from the first line of a document. It converts the document's URI, joins the path and returns a new URI.

```blood
priv struct Includes { flavor: std.path.PathFlavor }

priv fn open_include(mut state: Includes, ctx: heme.Context, _at: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.GotoResult> {
    let flavor = state.flavor
    // An unsaved document has no folder.
    let .Ok(path) = try heme.file_path(ctx.document.uri(), flavor) else { return .Empty }
    let .Ok(folder) = try std.path.parent_in(flavor, path) else { return .Empty }
    let name = (ctx.document.line(0) ?? "").to_owned()
    if name.is_empty() { return .Empty }
    let target = std.path.normalize_in(flavor, std.path.join_in(flavor, folder, name))
    let .Ok(uri) = try heme.file_uri(target, flavor) else { return .Empty }
    let top = heme.Position { line: 0, character: 0 }
    .Value(.Location(heme.Location { uri, range: heme.Range { start: top, end: top } }))
}
```

`normalize_in` resolves `..` from the text alone. If a folder on the way may be a symbolic link, resolve the path on disk in your server instead.

## Choose the flavor

The second argument is Blood's `std.path.PathFlavor`. Pass the flavor of the machine that holds the files.

- If your server runs there, as it does with VS Code Remote, use `std.path.host_flavor()`.
- If a Windows editor talks to a server on Linux, use `.Windows` for its URIs. Map `c:\work` to your own mount before reading a file, and map it back before calling `file_uri`.

Heme never guesses. `file:///c:/work` is `c:\work` on Windows, while on POSIX it is a folder named `c:` with `work` inside.

## What converts exactly

| Path | Flavor | URI |
| --- | --- | --- |
| `/home/me/茶.md` | `.Posix` | `file:///home/me/%E8%8C%B6.md` |
| `/src/(group)/[id].ts` | `.Posix` | `file:///src/%28group%29/%5Bid%5D.ts` |
| `/a%20b?` | `.Posix` | `file:///a%2520b%3F` |
| `/a\b` | `.Posix` | `file:///a%5Cb` |
| `C:\Work\a b.md` | `.Windows` | `file:///C:/Work/a%20b.md` |
| `\\files\Team\a.md` | `.Windows` | `file://files/Team/a.md` |

Converting any accepted path to a URI and back returns the same path. The one change is that Windows results use backslashes, since `C:/Work` and `C:\Work` are the same folder. Letter case, Unicode normalization and a final slash stay as they are.

`file_path` also reads the other spellings editors use, such as `file:/a`, `file://localhost/a`, `file:///c%3A/a`, unescaped Unicode and lowercase hexadecimal digits. An authority of `localhost` means the same as none.

Roots and folders convert too, so you can pass the URI of a workspace folder. An [edit of a closed file](closed-files.md) still needs a URI with a filename.

## What is refused

| `FileUriError` | Reason | Examples |
| --- | --- | --- |
| `NotFile` | The URI has another scheme. Expect this for unsaved text | `untitled:Untitled-1` |
| `InvalidUri` | The URI is relative or damaged, has a query or fragment, or its authority is not a plain server name | `file:a`, `file:///a%zz`, `file:///a?b`, `file://host:80/a/b` |
| `NotAbsolute` | The path has no root. On Windows it needs a drive and a separator, or a server and a share | `a/b`, `C:a`, `\a`, `\\server` |
| `InvalidHost` | A POSIX path cannot name a server. On Windows, `localhost`, `\\?\` and `\\.\` have no exact URI | `file://server/share/a`, `\\localhost\share\a` |
| `NotNormalized` | A segment is empty, `.` or `..` | `/a//b`, `/a/../b`, `file:///a/%2E%2E/b` |
| `InvalidName` | A name has a control character or an escaped separator, or Windows would open something else | `file:///a%2Fb`, `C:\a.txt:b`, `C:\nul.txt`, `C:\a.` |

The rules for scheme, authority, escapes and control characters are those of [closed files](closed-files.md#what-heme-checks). Some refused inputs work in other libraries, which then name another file. For example, `file://localhost/share/a` cannot stand for `\\localhost\share\a`, because its authority already means the local machine. Windows also drops a final dot or space from a name.

If a path fails with `NotNormalized`, pass it through `std.path.normalize_in` first. Convert a `\\?\` path to its ordinary form yourself, since the two do not always name the same file.

## Find an open document

Look up a document with the URI the editor sent. A URI you build can be spelled differently. For `C:\Work\(1).md`, `file_uri` writes `file:///C:/Work/%281%29.md`, VS Code writes `file:///c%3A/Work/%281%29.md` and Neovim writes `file:///C:/Work/(1).md`.

If you only have a path, compare it with the paths of the open documents.

```blood
priv fn open_at_path(workspace: heme.Workspace, path: str, flavor: std.path.PathFlavor)
    -> Option<view heme.Document> from { workspace } {
    for uri in workspace.documents.uris() {
        if (try heme.file_path(uri, flavor)) is .Ok(other) && other == path { return workspace.documents.get(uri) }
    }
    .None
}
```

Equal paths name the same file, but different paths can do so as well. Heme cannot see links or short names, and it does not know whether a disk distinguishes letter case. Windows usually does not, and VS Code sends its drive letters in lowercase. When you edit a file that seems closed, `closed_document` applies its own [stricter check](closed-files.md#what-heme-checks) against open buffers.

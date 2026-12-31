# Markdown in provider replies

A file can contain Markdown syntax, a command link or HTML. When you want
the reader to see that source literally, keep it separate from the formatting
your provider adds. Keep the original text for editors that ask for plain text.

## Show a line of code

Save this example as `source_tests.blood` in the
[greeting package](../README.md#build-your-first-server).
Run `blood test --frozen -k 'the source hover'`. The test asks two editors to
hover over a line that itself contains three backticks.

```blood
namespace greeting

@derive(Copy)
priv struct SourceExample {}

priv fn source_hover(mut _state: SourceExample, ctx: heme.Context, at: heme.Position, mut _client: heme.Client)
    -> heme.Answer<heme.Hover> {
    let .Some(line) = ctx.document.line(at.line) else { return .Empty }
    .Value(heme.Hover.code(line, "blood", ctx.document.full_line_range(at.line)))
}

test "the source hover keeps a plain fallback and a complete code block" {
    let uri = "untitled:source"
    let line = "// ``` [literal](command:example) 語"
    let at = heme.Position { line: 0, character: 3 }
    for rich in [false, true] {
        let server = heme.Server.new(move SourceExample {}, hover: .Some(source_hover))
        let editor = heme.TestClient.with_options(move server, move heme.TestOptions { prefer_markdown: rich })?
        editor.open(uri, "blood", line)?
        let hover = editor.hover(uri, at)?.get()?
        assert hover.range == .Some(editor.find(uri, line)?)
        if rich {
            assert hover.contents.kind == "markdown"
            assert hover.contents.value == "~~~blood\n$line\n~~~"
        } else {
            assert hover.contents.kind == "plaintext"
            assert hover.contents.value == line
        }
        editor.shutdown()?
    }
}
```

`Hover.code` builds both forms. Heme chooses the one to send using the
editor's initialization preferences. For expensive formatting, check `ctx.support.hover_markdown`
before constructing the optional `Hover.markdown` yourself.

## Compose your own Markdown

| To insert | Use |
| --- | --- |
| Prose with its original line endings | `heme.escape_markdown(text)` |
| Text inside a heading, list item or paragraph | `heme.escape_markdown_inline(text)` |
| A literal identifier or expression | `heme.markdown_code(text)` |
| A standalone code block, optionally with syntax highlighting | `heme.markdown_fence(text, "blood")` |
| A typed markup value such as an inlay hint tooltip | `heme.Markup.plain("name")` or `heme.Markup.markdown("**name**")` |

For example, a provider can add emphasis around a title and show a literal
expression underneath.

```blood
namespace greeting

priv fn expression_hover(title: str, expression: str) -> heme.Hover {
    let name = heme.escape_markdown_inline(title)
    let value = heme.markdown_code(expression)
    heme.Hover { text: "$title\n$expression", markdown: .Some("**$name**\n\n$value") }
}

test "a title cannot create a command link in the expression hover" {
    let hover = expression_hover("[title](command:run)", "x`y")
    assert hover.text == "[title](command:run)\nx`y"
    let safe = r#"**\[title\]\(command\:run\)**"#
    assert hover.markdown == .Some("$safe\n\n``x`y``")
    assert heme.Markup.plain("x").kind == "plaintext"
    assert heme.Markup.markdown(heme.escape_markdown("x")).kind == "markdown"
}
```

The prose helpers escape ASCII punctuation and protect leading indentation.
They isolate the `@` in an email address using a code span because some
readers recognize addresses after backslash escapes have been processed.
Inline text and inline code fold each line ending into a single space.

Code spans preserve surrounding spaces. Heme chooses delimiters that do
not occur in the source. For unusually long runs of delimiters, it uses a
shorter unused length, escaped prose, or an indented code block. Language
labels may contain ASCII letters, digits, `_`, `-`, `.`, `+` and `#`.
Other labels are omitted.

Use the prose helpers in Markdown text positions only. A URL, HTML attribute
or snippet placeholder has its own syntax. `Markup.markdown` takes formatted
content as supplied. For arbitrary content that must stay plain across
renderers, send plain text. See the [CommonMark rules for code spans](https://spec.commonmark.org/0.31.2/#code-spans)
and [GitHub Flavored Markdown autolinks](https://github.github.com/gfm/#autolinks-extension-).

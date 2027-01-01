# Heme documentation site

[Read the published guides](https://ameyanagi.github.io/heme-lsp/) or open the [Notes walkthrough](../docs/vscode.md) and [six-server gallery](../docs/demo.md#screenshots) on GitHub.

## Edit a guide

Keep the content in [docs](../docs/) and use repository-relative Markdown links. Add new files to [the navigation](navigation.mjs). A file named `docs/completion.md` becomes `/heme-lsp/completion/`. The build checks for missing guides, duplicate page names and missing linked source files.

The first-server tutorial and the provider reference come from the [project README](../README.md). Its Blood code blocks also run in the [consumer test](../scripts/test-consumer.sh). Keep the section boundaries and the order of the examples consistent with those tests.

For the editor screenshots, use a clean VS Code profile and the samples in the guides. The Notes screenshots follow `example/sample.notes` before and after **Mark task as done**. For the other six, use the extensions pinned in [servers.lock](../demos/vscode/servers.lock). Store PNGs in `docs/screenshots/` and describe the visible result in the Markdown alt text. The home page also uses the four Notes screenshots in walkthrough order.

## Three-minute walkthrough

The [homepage player](https://ameyanagi.github.io/heme-lsp/#watch) sits beside the introduction. The README link scrolls to the paused player. Playback starts only when a visitor presses play or selects a chapter. The widescreen video from the README and the portrait cut for phones share narration, English captions and chapter timing.

The first build downloads about 74 MB from GitHub. [The video loader](walkthrough.mjs) verifies each MP4 against its SHA-256 digest and reuses matching files in `dist/site/` on subsequent builds. For an offline rebuild, keep `walkthrough.mp4` and `walkthrough-portrait.mp4` there. Pages serves the verified copies, so visitors never need access to the editing project.

When changing the edit, update the attachment URLs and digests in `walkthrough.mjs`, the standalone widescreen URL in the project README, both WebP posters and `walkthrough.en.vtt`. Check the chapter times in `layout.mjs` against both cuts.

## Build and check

Use Node.js 24 or newer and npm. The browser tests use an installed Google Chrome. Run the commands from the repository root.

```sh
npm ci --prefix website --ignore-scripts
npm test --prefix website
```

The test command rebuilds `dist/site/`, validates the generated HTML, links, anchors, search entries and screenshot dimensions, and exercises the site in headless Chrome. Browser requests resolve to generated files locally under the GitHub Pages project path. For a build alone, run `npm run build --prefix website`.

## Publish

The [Documentation workflow](../.github/workflows/pages.yml) checks pull requests. On `main`, changes to the guides, renderer, version files or workflow publish only `dist/site/` to GitHub Pages. A manual run on `main` can republish the same tree. The repository uses **Settings → Pages → GitHub Actions**.

The site serves its own CSS, JavaScript and fonts. Search loads its index when opened and runs locally. The build copies the SIL Open Font License for Geist and Geist Mono beside their WOFF2 files.

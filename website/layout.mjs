import { base, escape, icon, origin, read, repository, url } from "./site.mjs"
import { groups, pages } from "./navigation.mjs"

const version = read("heme/package.blood").match(/version: "([^"]+)"/)[1]
const blood = read("workspace.blood").match(/toolchain: "([^"]+)"/)[1]
const brand = `<a href="${base}" class="brand" aria-label="Heme home">
  <img src="${base}mark.svg" width="35" height="35" alt="">Heme</a>`

function header({ slug, group }) {
  const active = group === "Verification" ? "verification" : ["demo", "vscode"].includes(slug) ? "demo" : ""
  const link = (to, text) => `<a href="${url(to)}"${active === to ? ' class="active"' : ""}>${text}</a>`
  return `<header class="site-header"><div class="bar">
    <button class="menu-toggle" aria-label="Open navigation" aria-haspopup="dialog">${icon("menu")}</button>
    ${brand}
    <nav aria-label="Main">${link("", "Documentation")}${link("demo", "Examples")}${link("verification", "Verification")}</nav>
    <button class="search-button" aria-keyshortcuts="Control+k Meta+k /" aria-haspopup="dialog">
      ${icon("search")}<span>Search docs</span><kbd>Ctrl K</kbd>
    </button>
    <a class="source" href="${repository}">GitHub ${icon("external")}</a>
    <button class="theme" aria-label="Switch color theme">${icon("moon")}${icon("sun")}</button>
  </div></header>`
}

function navigation(page) {
  return `<nav id="guides" aria-label="Documentation">
    ${groups.map(([group, entries]) => `<details ${[groups[0][0], page.group].includes(group) ? "open" : ""}>
      <summary>${group}${icon("chevron")}</summary>
      ${Object.entries(entries).map(([slug, label]) =>
        `<a href="${url(slug)}"${page.slug === slug ? ' aria-current="page"' : ""}>${label}</a>`).join("")}
    </details>`).join("")}
    <a class="nav-repo" href="${repository}">GitHub repository ${icon("external")}</a>
  </nav>`
}

const dialogs = `<dialog id="mobile-nav" aria-label="Guide navigation">
  <div class="dialog-bar">${brand}<button data-close aria-label="Close navigation">${icon("close")}</button></div>
</dialog>
<dialog id="search" aria-label="Search documentation">
  <div class="dialog-bar">${icon("search")}
    <input type="search" placeholder="Search guides and APIs…" aria-label="Search guides and APIs"
      aria-controls="matches" autocomplete="off" spellcheck="false" autofocus>
    <button data-close aria-label="Close search">${icon("close")}</button></div>
  <p role="status" id="feedback"></p>
  <div id="matches"></div>
  <div class="keys"><kbd>↑</kbd> <kbd>↓</kbd> Navigate <kbd>Enter</kbd> Open <kbd>Esc</kbd> Close</div>
</dialog>
<dialog id="photo" aria-label="VS Code screenshot">
  <button data-close aria-label="Close screenshot">${icon("close")}</button>
  <figure tabindex="0"><img alt=""><figcaption></figcaption></figure>
</dialog>`

export function layout(page, content, kind) {
  const title = escape(page.title + " · Heme")
  const description = escape((page.description || page.label).replace(/\s+/g, " ").slice(0, 230))
  const canonical = kind === "missing" ? '<meta name="robots" content="noindex">' :
    `<link rel="canonical" href="${origin}${url(page.slug)}">`
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  ${canonical}
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${origin}${base}${kind === "home" ? "walkthrough.webp" : "screenshots/hover.png"}">
  <link rel="icon" href="${base}mark.svg">
  <link rel="preload" href="${base}geist.woff2" as="font" type="font/woff2" crossorigin>
  <script>
    const site = document.documentElement
    site.classList.add("js")
    try { site.dataset.theme = localStorage.getItem("heme-theme") || "" } catch {}
  </script>
  <link rel="stylesheet" href="${base}style.css">
  <script type="module" src="${base}client.js"></script>
</head>
<body class="${kind}">
  <a href="#content" class="skip">Skip to content</a>
  ${header(page)}
  <div class="layout">
    <div id="sidebar">${navigation(page)}</div>
    ${content}
  </div>
  <footer><div><span>Heme ${version} · Blood ${blood}</span>
    <a href="${url("migration")}">Migration notes</a>
    <a href="${url("reference")}#license">License</a>
    <a href="${repository}">GitHub ${icon("external")}</a></div></footer>
  ${dialogs}
</body>
</html>`
}

export const overview = {
  ...pages[0], title: "Language servers in Blood",
  description: "Build and test a language server in Blood. Heme handles the Language Server Protocol, document updates and Unicode positions.",
}

export function home(walkthrough) {
  const steps = [
    ["Diagnostic", "The editor underlines only TODO, even after Japanese text and an emoji."],
    ["Hover", "The hover explains the marker at the same range as the warning."],
    ["Quick Fix", "Choose “Mark task as done” to replace just the four selected letters."],
    ["Result", "The warning clears. One Undo brings back the marker and its warning."],
  ]
  const shots = walkthrough.screenshots
  if (shots.length !== steps.length) throw new Error("Check the walkthrough screenshots")
  const guides = [
    ["code", "provider-design", "Design a provider", "Separate analysis from session state."],
    ["layers", "reference", "Find a feature", "Match editor requests to handlers."],
    ["check", "test-client", "Test client", "Replay edits without launching an editor."],
    ["book", "verify-provider", "Verify a provider", "Check every transition in a model."],
  ]
  return layout(overview, `<main id="content">
    <section class="hero">
      <div>
        <div class="eyebrow"><span class="dot"></span> Heme ${version} <span class="muted">/</span> Experimental</div>
        <h1>Build language<br>servers in <em>Blood.</em></h1>
        <p>Write typed handlers and test them without an editor. Heme manages LSP messages, incremental edits and Unicode positions.</p>
        <div class="actions"><a class="primary" href="${url("getting-started")}">Get started ${icon("next")}</a>
          <a class="secondary" href="${url("reference")}">Provider reference</a></div>
      </div>
      <a class="model" id="watch" href="${base}walkthrough.mp4" aria-haspopup="dialog" aria-controls="film">
        <img src="${base}cell.svg" alt="" width="510" height="350">
        <span class="play"><svg width="27" height="27" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M6 4.9c0-1.35 1.46-2.18 2.62-1.5l12 7.1a1.74 1.74 0 0 1 0 3l-12 7.1C7.46 21.28 6 20.45 6 19.1Z"/>
        </svg></span>
        <span class="watch-label">Watch Heme in action <span>3:00</span></span>
      </a>
    </section>
    <dialog id="film" aria-labelledby="film-title">
      <div class="dialog-bar">
        <strong id="film-title">Heme in three minutes</strong>
        <button data-close aria-label="Close video">${icon("close")}</button>
      </div>
      <video controls playsinline preload="none" aria-labelledby="film-title"
        src="${base}walkthrough.mp4" data-portrait="${base}walkthrough-portrait.mp4">
        <track kind="captions" label="English" srclang="en" src="${base}walkthrough.en.vtt" default>
      </video>
      <div class="chapters" role="group" aria-label="Video chapters">
        <button data-time="0"><span>0:00</span>Hover</button>
        <button data-time="52.5"><span>0:52</span>Six servers</button>
        <button data-time="124.5"><span>2:04</span>Benchmarks</button>
        <a href="${base}walkthrough.mp4" download="heme-lsp.mp4">Download MP4</a>
      </div>
    </dialog>
    <section class="tour" aria-labelledby="tour-heading">
      <div class="tour-text">
        <div class="eyebrow">Editor walkthrough</div>
        <h2 id="tour-heading">A Quick Fix in VS Code</h2>
        <p>Follow the Notes server as it finds an unfinished task and offers a one-click edit.</p>
        <div class="steps" role="group" aria-label="Choose a screenshot">
          ${steps.map(([name], i) => `<button aria-pressed="${i === 1}" aria-controls="frame-${i}">
            <span>0${i + 1}</span>${name}${icon("chevron")}</button>`).join("")}
        </div>
        <a href="${url("vscode")}" class="more">Open the walkthrough ${icon("next")}</a>
      </div>
      <div class="frames">
        ${shots.map((shot, i) => `<figure id="frame-${i}" ${i === 1 ? "" : "hidden"}>
          ${shot.html}
          <figcaption>${steps[i][1]}</figcaption>
        </figure>`).join("")}
      </div>
    </section>
    <section class="explore">
      <h2>Explore the guides</h2><div>
      ${guides.map(([symbol, slug, title, subtitle]) => `<a href="${url(slug)}">
        ${icon(symbol)}<strong>${title}</strong><span>${subtitle}</span>${icon("next")}</a>`).join("")}
      </div>
    </section>
  </main>`, "home")
}

export function article(page) {
  const i = pages.findIndex(p => p.slug === page.slug)
  const adjacent = (p, prev) => p ? `<a href="${url(p.slug)}" rel="${prev ? "prev" : "next"}">
    <small>${prev ? icon("back") + " Previous" : "Next " + icon("next")}</small>${p.label}</a>` : ""
  const sections = page.headings.slice(1)
  const list = sections.map(h =>
    `<a href="#${escape(h.id)}"${h.level > 2 ? ' class="subsection"' : ""}>${escape(h.title)}</a>`).join("")
  const source = `<a class="source" href="${repository}/blob/main/${page.source}">View source ${icon("external")}</a>`
  return layout(page, `<main id="content">
    <div class="crumb"><a href="${base}">Docs</a> ${icon("chevron")} ${page.group}</div>
    ${sections.length ? `<details class="compact-toc"><summary>On this page</summary>${list}</details>` : ""}
    <article>${page.html}</article>
    <div class="article-end">${source}</div>
    <nav class="adjacent" aria-label="More guides">${adjacent(pages[i - 1], true)}${adjacent(pages[i + 1], false)}</nav>
  </main>
  <aside>${sections.length ? `<nav aria-label="On this page"><strong>On this page</strong>${list}</nav>` : ""}${source}</aside>`, "reader")
}

export function missing() {
  return layout({ title: "Page not found", description: "Find a guide in the Heme documentation." },
    `<main id="content"><div class="eyebrow">404</div><h1>Page not found</h1>
    <p>Search the guides or return to the documentation.</p><a class="primary" href="${base}">Heme documentation ${icon("next")}</a></main>`, "missing")
}

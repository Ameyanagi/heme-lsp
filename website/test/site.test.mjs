import assert from "node:assert/strict"
import { readFileSync, statSync } from "node:fs"
import test from "node:test"
import { parse } from "parse5"
import { pages } from "../navigation.mjs"
import { search } from "../search.js"
import { base, origin, read, root, url } from "../site.mjs"
import { films } from "../walkthrough.mjs"

function* elements(node) {
  if (node.tagName) yield { name: node.tagName, ...Object.fromEntries(node.attrs.map(a => [a.name, a.value])) }
  for (const child of node.childNodes ?? []) yield* elements(child)
}

const index = JSON.parse(read("dist/site/search.json"))
const pagePaths = [...pages.map(p => url(p.slug)), base + "404.html"]
const html = path => read("dist/site/" + path.slice(base.length) + (path.endsWith("/") ? "index.html" : ""))

const targets = new Map(pagePaths.map(path => {
  const errors = []
  const all = [...elements(parse(html(path), { onParseError: error => errors.push(error.code) }))]
  const ids = new Set(all.filter(e => e.id).map(e => e.id))
  return [path, { ids, all, errors }]
}))

test("every document parses, with a unique title heading and addressable sections", () => {
  for (const [path, { ids, all, errors }] of targets) {
    assert.deepEqual(errors, [], path)
    assert.equal(all.filter(e => e.name === "h1").length, 1, path)
    assert.equal(all.filter(e => e.id).length, ids.size, `Duplicate id on ${path}`)
  }
})

test("links, navigation, search results and assets resolve under the project path", () => {
  const failures = new Set()
  const check = (path, ref) => {
    const address = new URL(ref, origin + path)
    if (address.origin !== origin) return
    const { pathname, hash } = address
    if (!pathname.startsWith(base)) failures.add(`${path} escapes site: ${ref}`)
    else if (targets.has(pathname)) {
      const id = decodeURIComponent(hash.slice(1))
      if (id && !targets.get(pathname).ids.has(id)) failures.add(`${path}: ${ref}`)
    } else {
      try {
        const asset = statSync(root + "/dist/site/" + pathname.slice(base.length))
        if (!asset.isFile() || asset.size < 1) failures.add(ref)
      } catch {
        failures.add(`${path}: ${ref}`)
      }
    }
  }
  for (const [path, { all, ids }] of targets) {
    for (const element of all) {
      for (const attr of ["href", "src", "poster", "data-portrait", "data-portrait-poster"]) {
        if (attr in element) check(path, element[attr])
      }
      for (const attr of ["aria-controls", "aria-labelledby"]) {
        if (attr in element) assert.ok(ids.has(element[attr]), `Missing ${element[attr]} in ${path}`)
      }
    }
  }
  for (const result of index) check(base, result.href)
  assert.deepEqual([...failures], [])
  const addresses = new Set(index.map(s => s.href))
  for (const p of pages) {
    assert.ok(addresses.has(url(p.slug)), p.slug)
    assert.ok(read("dist/site/sitemap.xml").includes(`<loc>${origin}${url(p.slug)}</loc>`))
  }
})

test("the README and homepage both lead to the captioned walkthrough", () => {
  const intro = read("README.md").split("## Build your first server")[0]
  assert.ok(intro.includes(`\n\n${films[0].attachment}\n\n`))
  assert.ok(intro.includes(origin + base + "#watch"))
  const { all } = targets.get(base)
  const video = all.find(e => e.name === "video")
  assert.equal(video.preload, "none")
  assert.ok("controls" in video && "playsinline" in video && !("autoplay" in video))
  assert.equal(all.find(e => "download" in e).href, video.src)
  assert.equal(video.poster, base + "walkthrough.webp")
  assert.equal(video["data-portrait-poster"], base + "walkthrough-portrait.webp")
  assert.equal(video.src, base + films[0].file)
  assert.equal(video["data-portrait"], base + films[1].file)
  const captions = all.find(e => e.name === "track" && e.kind === "captions")
  assert.equal(captions.srclang, "en")
  assert.match(read("dist/site/" + captions.src.slice(base.length)), /^WEBVTT\n/)
})

test("VS Code images are original PNGs with accurate dimensions and useful alt text", () => {
  for (const [path, count] of [[base, 4], [url("vscode"), 4], [url("demo"), 6]]) {
    const images = targets.get(path).all.filter(e => e.name === "img" && e.src?.endsWith(".png"))
    assert.equal(new Set(images.map(e => e.src)).size, count)
    for (const { src, alt, width, height } of images) {
      const name = src.slice(base.length)
      const file = readFileSync(root + "/dist/site/" + name)
      assert.ok(file.equals(readFileSync(root + "/docs/" + name)))
      assert.equal(file.toString("ascii", 1, 4), "PNG")
      assert.equal(file.readUInt32BE(16), Number(width))
      assert.equal(file.readUInt32BE(20), Number(height))
      assert.ok(alt.length > 30, src)
    }
  }
})

test("search ranks features and API names above incidental mentions", () => {
  for (const [query, slug] of [
    ["testclient", "test-client"], ["heme.TestClient", "test-client"], ["vscode", "vscode"],
    ["VS Code", "vscode"], ["semantic tokens", "semantic"], ["quick fix", "actions"],
    ["publish_diagnostics", "diagnostic-set"], ["heme.Server.new", "getting-started"],
  ]) assert.equal(search(index, query)[0]?.href, url(slug), query)
  assert.deepEqual(search(index, "doesNotExistInTheFramework"), [])
})

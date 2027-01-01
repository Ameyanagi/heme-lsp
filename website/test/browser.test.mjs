import assert from "node:assert/strict"
import test, { after, before } from "node:test"
import { pages } from "../navigation.mjs"
import { launch, openPage, site } from "./browser.mjs"

let browser
before(async () => { browser = await launch() })
after(async () => { await browser?.close() })

async function fixture(t, options) {
  const { page, errors } = await openPage(browser, options)
  page.setDefaultTimeout(6000)
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  return page
}

function videoRequests(page) {
  const requests = []
  page.on("request", request => {
    if (request.url().endsWith(".mp4")) requests.push(request.url())
  })
  return requests
}

test("the embedded home video waits for native playback and supports captioned chapter jumps", async t => {
  const page = await fixture(t)
  const requests = videoRequests(page)
  await page.goto(site)
  const video = page.locator("#watch video")
  assert.ok(await video.isVisible())
  assert.ok(await video.evaluate(v => v.paused && v.controls && v.playsInline && !v.closest("dialog")))
  assert.equal(await video.evaluate(v => v.poster), site + "walkthrough.webp")
  assert.deepEqual(requests, [])
  await video.press("Space")
  await page.waitForFunction(() => {
    const v = document.querySelector("#watch video")
    return v.currentTime > 0 && !v.paused && v.textTracks[0]?.cues?.length > 0
  }, null, { timeout: 20000 })
  assert.deepEqual(await video.evaluate(v => [v.duration, v.videoWidth, v.textTracks[0].mode]), [180, 1920, "showing"])
  assert.ok(requests.length > 0 && requests.every(url => url === site + "walkthrough.mp4"))
  await page.getByRole("button", { name: /Benchmarks/ }).click()
  await page.waitForFunction(() => {
    const v = document.querySelector("#watch video")
    return !v.seeking && v.currentTime > 124.5 && v.currentTime < 130 && !v.paused
  }, null, { timeout: 20000 })
  await video.press("Space")
  await page.waitForFunction(() => document.querySelector("#watch video").paused)
  assert.equal(await page.locator("dialog[open]").count(), 0)
})

test("navigating to #watch stays inline and leaves the page interactive", async t => {
  const page = await fixture(t)
  const requests = videoRequests(page)
  await page.goto(site)
  await page.goto(site + "#watch")
  assert.equal(await page.locator("dialog[open]").count(), 0)
  assert.ok(await page.locator("#watch video").evaluate(v => v.paused && v.currentTime === 0))
  assert.deepEqual(requests, [])
  await page.getByRole("link", { name: "Get started" }).click()
  await page.waitForURL(site + "getting-started/")
})

test("the embedded video and download remain available without JavaScript", async t => {
  const page = await fixture(t, { javaScriptEnabled: false })
  const requests = videoRequests(page)
  await page.goto(site + "#watch")
  const video = page.locator("#watch video")
  assert.ok(await video.isVisible())
  assert.ok(await video.evaluate(v => v.controls && v.paused && v.poster))
  assert.ok(await page.getByRole("link", { name: "Download MP4" }).isVisible())
  assert.equal(await page.locator(".chapters button:visible").count(), 0)
  assert.deepEqual(requests, [])
})

test("the README link shows a paused inline portrait player on phones", async t => {
  const page = await fixture(t, { viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true })
  const requests = videoRequests(page)
  await page.goto(site + "#watch")
  assert.equal(await page.locator("dialog[open]").count(), 0)
  const video = page.locator("#watch video")
  assert.ok(await video.isVisible())
  assert.ok(await video.evaluate(v => v.paused && v.playsInline && v.getBoundingClientRect().bottom <= innerHeight))
  assert.equal(await video.evaluate(v => v.poster), site + "walkthrough-portrait.webp")
  const download = page.getByRole("link", { name: "Download MP4" })
  assert.ok(await download.isVisible())
  assert.equal(await download.evaluate(a => a.href), site + "walkthrough-portrait.mp4")
  assert.deepEqual(requests, [])
  await page.getByRole("button", { name: /Six servers/ }).tap()
  await page.waitForFunction(() => {
    const v = document.querySelector("#watch video")
    return !v.paused && !v.seeking && v.currentTime > 52.5 && v.currentTime < 60
  }, null, { timeout: 20000 })
  assert.deepEqual(await video.evaluate(v => [v.duration, v.videoHeight]), [180, 1920])
  assert.ok(requests.length > 0 && requests.every(url => url === site + "walkthrough-portrait.mp4"))
  assert.equal(await page.locator("dialog[open]").count(), 0)
  assert.equal(page.url(), site + "#watch")
})

test("desktop search, deep links, copy and color preference", async t => {
  const page = await fixture(t, { colorScheme: "light", permissions: ["clipboard-read", "clipboard-write"] })
  await page.goto(site)
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource")
    .some(r => r.name.endsWith("/search.json"))), false)
  await page.getByRole("button", { name: "Use dark theme" }).click()
  await page.keyboard.press("Control+k")
  const field = page.getByRole("searchbox")
  await field.fill("testclient")
  const first = page.locator("#matches a").first()
  await first.waitFor()
  assert.equal(await first.getAttribute("href"), new URL(site).pathname + "test-client/")
  await page.keyboard.press("ArrowDown")
  assert.equal(await page.locator("#matches a").nth(1).getAttribute("aria-current"), "true")
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("Enter")
  await page.waitForURL(site + "test-client/")
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark")
  await page.locator(".example .copy").first().click()
  const code = await page.locator(".example code").first().textContent()
  assert.ok(code.includes("TestClient"))
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code)
  const heading = page.locator("aside nav a").first()
  const hash = await heading.getAttribute("href")
  await heading.click()
  await page.waitForURL(site + "test-client/" + hash)
  const top = await page.locator(hash).evaluate(el => el.getBoundingClientRect().top)
  assert.ok(top > 67 && top < 125, String(top))
  await page.keyboard.press("/")
  await field.fill("doesNotExistInTheFramework")
  await page.locator("#feedback").getByText("No results", { exact: false }).waitFor()
  await page.keyboard.press("Escape")
  assert.equal(await page.locator("dialog[open]").count(), 0)
})

test("mobile walkthrough cycles through real screenshots, zooms and returns to the guide", async t => {
  const page = await fixture(t, { viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true })
  await page.goto(site)
  for (const [i, name] of ["diagnostic", "hover", "quick-fix", "done"].entries()) {
    await page.locator(".steps button").nth(i).tap()
    const shot = page.locator(".frames figure:visible img")
    assert.equal(await shot.getAttribute("src"), new URL(site).pathname + "screenshots/" + name + ".png")
    await shot.evaluate(img => img.decode())
  }
  await page.getByRole("link", { name: "Open the walkthrough" }).tap()
  await page.waitForURL(site + "vscode/")
  await page.locator("article .screenshot").nth(2).tap()
  const large = page.locator("#photo[open] img")
  await large.evaluate(img => img.decode())
  assert.match(await large.getAttribute("alt"), /Mark task as done/)
  await page.getByRole("button", { name: "Close screenshot" }).tap()
  await page.getByRole("button", { name: "Open navigation" }).tap()
  await page.locator("#mobile-nav summary").getByText("Language features", { exact: true }).tap()
  await page.locator("#mobile-nav").getByRole("link", { name: "Completion", exact: true }).tap()
  await page.waitForURL(site + "completion/")
  assert.equal(await page.locator("#mobile-nav").isVisible(), false)
})

test("every guide fits a phone viewport, including wide tables and examples", async t => {
  const page = await fixture(t, { viewport: { width: 320, height: 700 }, colorScheme: "dark" })
  for (const { slug } of pages) {
    await page.goto(site + (slug ? slug + "/" : ""))
    const width = await page.evaluate(async () => {
      await document.fonts.ready
      return document.documentElement.scrollWidth
    })
    assert.equal(width, 320, slug || "home")
  }
})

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

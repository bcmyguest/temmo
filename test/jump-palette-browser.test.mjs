// The jump palette in a browser: Control+J at desktop width, the Jump button at phone width, arrow keys move the active
// option, and Enter opens a thread that belongs to another project than the one on screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
// The fixture's threads all belong to its first project; the page opens on the second.
const OTHER = "decision-second";

async function open(t, options) {
  const fixture = await phoneFixture({ peers: "claude", threads: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: OTHER, level: "project" }));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  return { fixture, page };
}

// Moves down the list until the given thread is the active option, checking aria-activedescendant follows each step.
async function arrowTo(page, search, id) {
  const options = page.getByRole("dialog").getByRole("option");
  const count = await options.count();
  for (let step = 0; step <= count; step++) {
    const active = await search.getAttribute("aria-activedescendant");
    assert.ok(active, "the search box names an active option");
    assert.equal(await page.locator("#" + active).getAttribute("aria-selected"), "true");
    if (active === "jump-" + id) return;
    await page.keyboard.press("ArrowDown");
    assert.notEqual(await search.getAttribute("aria-activedescendant"), active, "ArrowDown moves the active option");
  }
  throw new Error(id + " never became active");
}

async function jumpWithKeys(page, fixture) {
  const dialog = page.getByRole("dialog", { name: "Jump to a thread" });
  await dialog.waitFor();
  const search = dialog.getByRole("combobox", { name: "Search threads" });
  assert.equal(await search.evaluate(el => el === document.activeElement), true, "the search box takes focus");
  // The rows come with the snapshot; the first one is active once they are listed.
  await dialog.getByRole("option").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[role=combobox][aria-activedescendant]"));
  const first = await search.getAttribute("aria-activedescendant");
  await page.keyboard.press("ArrowDown");
  assert.notEqual(await search.getAttribute("aria-activedescendant"), first, "ArrowDown moves aria-activedescendant");
  const target = fixture.threads.find(thread => thread.title === "UI redesign");
  await arrowTo(page, search, target.id);
  await page.keyboard.press("Enter");
  await page.waitForFunction(({ project, id }) => {
    const hash = new URLSearchParams(location.hash.slice(1));
    return hash.get("project") === project && hash.get("level") === "thread" && hash.get("thread") === id;
  }, { project: fixture.project, id: target.id });
  await dialog.waitFor({ state: "hidden" });
}

test("at desktop width Control+J opens the palette, ArrowDown moves the active option and Enter opens another project's thread", browserTest, async (t) => {
  const { fixture, page } = await open(t, { viewport: { width: 1280, height: 860 } });
  await page.keyboard.press("Control+J");
  await jumpWithKeys(page, fixture);
});

test("at phone width the Jump button opens the palette as a sheet with 44px rows, and Enter opens another project's thread", browserTest, async (t) => {
  const { fixture, page } = await open(t, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Threads", exact: true }).tap();
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  await sidebar.getByRole("button", { name: "Jump to a thread", exact: true }).tap();
  const dialog = page.getByRole("dialog", { name: "Jump to a thread" });
  await dialog.waitFor();
  await dialog.getByRole("option").first().waitFor();
  const box = await dialog.getByRole("option").first().boundingBox();
  assert.ok(box && box.height >= 44, "an option is a 44px target: " + JSON.stringify(box));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  await jumpWithKeys(page, fixture);
});

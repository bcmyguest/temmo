// The Cmd-J palette over every project's threads, and the phone's Search tab that opens it.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

// Set TEMMO_SCREENSHOTS to a directory to keep the 390x844 phone and 1280 wide desktop shots.
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

async function open(t, options) {
  const fixture = await phoneFixture({ peers: "claude" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  return { page };
}

test("Ctrl+J opens the thread palette at 1280 wide, and Escape closes it", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 1280, height: 860 } });
  await page.keyboard.press("Control+j");
  const dialog = page.getByRole("dialog", { name: "Jump to a thread" });
  await dialog.waitFor();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  assert.equal(focused, "Search threads", "the search field takes focus");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "quick-open-1280.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
});

test("the phone's Search tab opens the same palette at 390x844", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const bar = page.getByRole("navigation", { name: "Sections" });
  await bar.waitFor();
  await bar.getByRole("button", { name: "Search threads in every project", exact: true }).tap();
  const dialog = page.getByRole("dialog", { name: "Jump to a thread" });
  await dialog.waitFor();
  const box = await dialog.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390 + 0.5, "the palette fits the phone width: " + JSON.stringify(box));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "quick-open-390.png"), animations: "disabled" });
});

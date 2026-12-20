// Home's project rows and the deploy gate read the same markup: deploy/verify-ui.mjs takes the first span of the first
// Threads row as the project id, then looks up the row's "New thread in <id>" button by its exact accessible name.
// #499 wrapped that span in a flex column, so the read returned "jev-debugger2 running · 202 idle" and every deploy
// after it failed the gate with "New thread in jev-debugger2 running · 202 idle" not visible.
//
// This pins the contract rather than the CSS: the first span of a Home project row is the id alone, and the row's
// "New thread in <id>" button is found by its exact name while the row shows a session summary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

// The same read deploy/verify-ui.mjs does, against the fixture's Home.
test("a Home project row's first span is the project id alone, so the deploy gate can find its New thread button", browserTest, async (t) => {
  // homeSessions gives the first project live sessions, so its row shows a summary and the old bug would return.
  const fixture = await phoneFixture({ homeSessions: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(fixture.url + "/#home");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  await sidebar.waitFor({ timeout: scaled(15_000) });
  const row = sidebar.getByRole("navigation", { name: "Threads" }).getByRole("button").first();
  const id = (await row.locator("span").first().textContent()).trim();
  assert.equal(id, fixture.project, `the first span holds the id alone, not the id plus its summary: ${JSON.stringify(id)}`);
  // The row does show a summary, which is what made the concatenation possible.
  await row.getByText(/\d+ (running|idle)/).first().waitFor({ timeout: scaled(10_000) });
  // The gate then opens the project and waits for its New thread button by that exact name; do the same.
  await row.click();
  await sidebar.getByRole("button", { name: "New thread in " + id, exact: true }).waitFor({ timeout: scaled(10_000) });
});

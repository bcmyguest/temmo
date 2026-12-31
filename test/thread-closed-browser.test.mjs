// A thread that closed by itself says why in the Archived group, and Unarchive brings it back (docs/threads.md "Closing").
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const id = n => "th_" + String(n).padStart(16, "0");

test("the Archived group says why a thread closed, and Unarchive brings it back", browserTest, async (t) => {
  const now = Date.now();
  const closed = (n, title, closedReason, more = {}) => ({ id: id(n), project: "decision-first", title, sessions: [], prs: [], status: "archived", closedReason, createdAt: now - 9e8, updatedAt: now - n * 3600_000, ...more });
  const pr = { id: 1, position: 0, number: 398, url: "https://github.com/acme/app/pull/398", head: "fix/login", base: "main", state: "merged" };
  const login = closed(1, "Fix the login timeout", "merged", { prs: [pr] });
  const fixture = await phoneFixture({ threads: true, moreThreads: [
    login, closed(2, "Compare the two parsers", "quiet"), closed(3, "Old notes", null),
  ] });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  for (const [width, colorScheme] of [[360, "dark"], [390, "dark"], [390, "light"]]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=threads");
    const group = page.locator("[data-group=archived]:visible");
    await group.waitFor({ timeout: scaled(15_000) });
    // By keyboard: the group opens with Enter.
    await group.getByRole("button", { name: /Archived/ }).press("Enter");
    const row = n => group.locator(`[data-thread="${id(n)}"]`);
    await row(1).waitFor();
    assert.equal(await row(1).locator("[data-closed-reason]").innerText(), "Merged");
    assert.equal(await row(2).locator("[data-closed-reason]").innerText(), "Quiet for a week");
    assert.equal(await row(3).locator("[data-closed-reason]").count(), 0, "the operator's own archive gives no reason");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "nothing runs off the screen");
    await row(3).scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `after-closed-${width}-${colorScheme}.png`), animations: "disabled" });
    await context.close();
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 844 } });
  const sent = [];
  // The fixture's store ignores updates, so the test applies the one the menu sends.
  await page.route("**/api/thread", async route => {
    sent.push(route.request().postDataJSON());
    if (sent.at(-1).op === "status") Object.assign(login, { status: sent.at(-1).status, closedReason: "reopened" });
    await route.fallback();
  });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.locator("[data-group=archived]:visible").getByRole("button", { name: /Archived/ }).click();
  await page.locator(`[data-thread-menu="${id(1)}"]:visible`).click();
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  await page.locator(`[data-group=active] [data-thread="${id(1)}"]:visible`).waitFor({ timeout: scaled(15_000) });
  assert.equal(await page.locator("[data-group=active] [data-closed-reason]").count(), 0);
  assert.deepEqual(sent.filter(body => body.op === "status").map(body => [body.thread, body.status]), [[id(1), "active"]]);
});

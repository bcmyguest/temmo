// The phone's Decisions tab shows its count on Home too, the same number as Home's Waiting on you line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

test("the Decisions tab shows its count on Home, matching Home's Waiting on you line", browserTest, async (t) => {
  const fixture = await phoneFixture({ peers: "claude" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  await page.goto(fixture.url + "/#level=home");
  const tab = page.locator('[data-phone-tab="Decisions"]');
  await tab.waitFor();
  const count = Number(/^Decisions, (\d+) waiting on you$/.exec(await tab.getAttribute("aria-label") ?? "")?.[1]);
  assert.ok(count > 0, "the fixture has a decision waiting");
  assert.ok((await tab.textContent()).includes(String(count)), "the tab shows its count on Home");
  await page.getByText(`Waiting on you · ${count}`, { exact: true }).first().waitFor();
});

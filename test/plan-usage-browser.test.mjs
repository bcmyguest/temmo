// Home's plan usage in a browser: the bars with percent and reset, the warning at the threshold, and a reset window going away.
// TEMMO_SHOT_DIR=<dir> also writes Home at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { recordAccountUsage } from "../lib/account-usage.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const HOUR = 3_600_000;

test("Home shows a bar per account window and warns at the threshold", browserTest, async (t) => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const now = Date.now();
  const window = (key, name, percent, resetsAt) => ({ key, name, limit: "", percent, resetsAt });
  recordAccountUsage(fixture.stateDir, { harness: "claude", windows: [window("five_hour", "5-hour", 42, now + 2.5 * HOUR)] }, now);
  recordAccountUsage(fixture.stateDir, { harness: "claude", windows: [window("seven_day", "weekly", 63, now + 80 * HOUR)] }, now - 3 * HOUR);
  recordAccountUsage(fixture.stateDir, { harness: "codex", windows: [window("codex:primary", "30-day", 91, now + 290 * HOUR), window("codex:secondary", "weekly", 99, now - HOUR)] }, now - 2 * HOUR);
  recordAccountUsage(fixture.stateDir, { harness: "cursor", windows: [window("gone", "weekly", 99, now - HOUR / 2)] }, now - HOUR);
  // An overage past the plausible range: the 63% stays, marked.
  recordAccountUsage(fixture.stateDir, { harness: "claude", windows: [window("seven_day", "weekly", null, now + 80 * HOUR)] }, now);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 768 }, colorScheme, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(fixture.url + "/#level=home");
    const usage = page.getByRole("region", { name: "Plan usage", exact: true });
    await usage.waitFor({ timeout: scaled(15_000) });
    const meter = name => usage.getByRole("meter", { name });
    assert.match(await meter("Claude Code 5-hour").getAttribute("aria-valuetext"), /^42% used, resets in 2 h \d+ min$/);
    assert.match(await meter("Claude Code weekly").getAttribute("aria-valuetext"), /^63% used, resets in 3 d \d h · latest report unreadable, value from 3 h \d+ min ago$/);
    // The 30-day window is over the threshold. The weekly Codex window and Cursor's (labelled Grok) have reset, so neither has a bar.
    await meter("Codex 30-day").waitFor();
    assert.match(await meter("Codex 30-day").getAttribute("aria-valuetext"), /percent unverified$/);
    await usage.getByText(/Latest report from any session on this host/).waitFor();
    await usage.getByText("No report for the current window: Grok", { exact: true }).waitFor();
    assert.equal(await usage.getByRole("meter").count(), 3);
    assert.doesNotMatch(await usage.innerText(), /No usage reported.*Grok/);
    const warning = page.locator("[data-usage-warning]");
    assert.match(await warning.innerText(), /^Codex 30-day limit: 91% used · resets in 12 d/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "Home does not scroll sideways");
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `home-top-${width}-${colorScheme}.png`), animations: "disabled" });
      await usage.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shots, `home-usage-${width}-${colorScheme}.png`), animations: "disabled" });
    }
    await page.close();
  }
});

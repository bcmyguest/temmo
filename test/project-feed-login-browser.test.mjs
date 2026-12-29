// The project chat's row for a turn that failed for want of a login. TEMMO_SHOT_DIR=<dir> also writes each state.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const shots = process.env.TEMMO_SHOT_DIR;

test("the project chat says a turn without a login failed", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async (t) => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const [peer, session] = fixture.address.split("#");
  const say = (event) => fixture.inject(activityTopic(fixture.project), buildActivity({ project: fixture.project, peer, session }, peer, event).message);
  say({ type: "prompt", input: "Fix the flaky runner test" });
  say({ type: "error", output: "Not logged in · Please run /login" });
  say({ type: "stop", input: "turn ended · failed" });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const colorScheme of ["light", "dark"]) for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme });
    const page = await context.newPage();
    await page.addInitScript((theme) => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
    const row = page.locator('[data-type="completion"]', { hasText: "Not logged in" });
    await row.waitFor();
    assert.match(await row.innerText(), /failed · Not logged in/);
    if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `failed-${width}-${colorScheme}.png`), animations: "disabled" }); }
    await context.close();
  }
});

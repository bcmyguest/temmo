// Review agents of another project show inside the thread they review for, at phone width and by keyboard (docs/threads.md "Helpers").
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const OTHER = "decision-second";
const ROOT_THREAD = "th_00000000000000a1";

test("a helper from another project is one tap inside its thread, and leads back", browserTest, async (t) => {
  const now = Date.now();
  const session = name => "claude#" + sessionLabel(name);
  const helper = (n, title, updatedAt) => ({ id: "th_" + String(n).padStart(16, "d"), project: OTHER, title, sessions: [session("review-" + n)], leadSession: session("review-" + n), parentThreadId: ROOT_THREAD, status: "active", createdAt: now - 3600_000, updatedAt });
  const live = helper(1, "Review the search API", now - 60_000), done = helper(2, "Check the release notes", now - 1800_000);
  const own = { ...helper(3, "Publish the site", now - 90_000), parentThreadId: null };
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode", moreThreads: [live, done, own] });
  t.after(() => fixture.close());
  for (const [n, fields] of [[1, { pid: process.pid, pidStart: processStart(process.pid) }], [2, { seenAt: now - 1800_000, event: "SessionEnd" }], [3, { pid: process.pid, pidStart: processStart(process.pid) }]]) {
    writeState(join(fixture.stateDir, OTHER, "registry", session("review-" + n) + ".json"), { id: session("review-" + n), sessionId: "review-" + n, harness: "claude", cwd: "/tmp", seenAt: now, name: "Reviewer " + n, parent: fixture.threads[0].leadSession, ...fields });
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  for (const [width, colorScheme] of [[360, "dark"], [390, "dark"], [390, "light"]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const shot = name => SHOTS ? page.screenshot({ path: join(SHOTS, `after-${name}-${width}-${colorScheme}.png`), animations: "disabled" }) : null;
    const list = page.getByRole("complementary", { name: "Projects and threads" });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=threads");
    const toggle = list.getByRole("button", { name: "Show sessions in UI redesign" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    const row = list.getByRole("button", { name: "Open helper Review the search API in " + OTHER });
    await row.waitFor();
    assert.equal(await list.getByRole("button", { name: /Check the release notes/ }).count(), 0, "a finished helper stays folded");
    const more = list.getByRole("button", { name: "1 finished helper" });
    await more.focus();
    await page.keyboard.press("Enter");
    await list.getByRole("button", { name: /Check the release notes/ }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "nothing runs off the screen");
    await more.evaluate(node => node.scrollIntoView({ block: "center" }));
    await shot("helpers");

    await row.focus();
    await page.keyboard.press("Enter");
    const back = page.getByRole("button", { name: "Back to UI redesign" });
    await back.waitFor();
    assert.match(page.url(), new RegExp(`project=${OTHER}.*thread=${live.id}`));
    await shot("helper-thread");
    await back.click();
    await page.getByRole("button", { name: "Open helper Review the search API in " + OTHER }).filter({ visible: true }).first().waitFor();
    await shot("thread");

    await page.goto(fixture.url + "/#project=" + OTHER + "&level=threads");
    await list.locator(`[data-thread="${own.id}"]`).waitFor();
    assert.equal(await list.locator(`[data-thread="${live.id}"]`).count(), 0, "a review is no thread of its own");
    await shot("other-project");
    await page.close();
  }
});

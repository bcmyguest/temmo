// The auto-merge switch in a browser, on the pull requests page and in Settings. TEMMO_SHOT_DIR=<dir> also writes both at 390 and 1440 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { prRows } from "../lib/pr-flow.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const pr = (number, title, branch) => ({ number, title, url: "https://example.test/" + number, headRefName: branch, headRefOid: "a".repeat(40), additions: 12, deletions: 3, statusCheckRollup: green });

test("the switch turns auto-merge on where the reason shows, and says when the server decides", browserTest, async t => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const colorScheme of ["light", "dark"]) for (const width of [390, 1440]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    let setting = { autoMerge: false, fixed: false }, refuse = true;
    await page.route("**/api/auto-merge", route => {
      if (route.request().method() === "PUT") {
        if (refuse) { refuse = false; return route.fulfill({ status: 409, json: { error: "defaults.json is busy; retry" } }); }
        setting = { ...setting, ...route.request().postDataJSON() };
      }
      return route.fulfill({ json: setting });
    });
    await page.route("**/api/pr-flow?**", route => route.fulfill({ json: { enabled: setting.autoMerge, repos: [{ project: fixture.project, repo: "o/one", base: "main" }], prs: prRows([pr(7, "Fix the queue", "team/queue"), pr(8, "Tighten the scan", "team/scan")], [], setting.autoMerge).map(row => ({ ...row, project: fixture.project, repo: "o/one" })) } }));
    await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
    const list = page.getByRole("region", { name: "PR flow" });
    const toggle = list.getByRole("switch", { name: "Auto-merge" });
    const reason = list.getByText("Not ready: not approved yet", { exact: true }).first();
    await reason.waitFor();
    assert.equal(await toggle.isChecked(), false);
    await shot("prs-off");
    await toggle.click();
    await list.getByRole("alert").getByText("Not saved: defaults.json is busy; retry").waitFor();
    assert.equal(await toggle.isChecked(), false);
    await toggle.click();
    await reason.waitFor({ state: "detached" });
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await list.getByRole("button", { name: "Merge now" }).count(), 0);
    await shot("prs-on");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
    setting = { autoMerge: true, fixed: true };
    await page.reload();
    await list.getByText("TEMMO_FORGE_AUTO_MERGE sets this on the server, so the switch cannot change it.").waitFor();
    assert.equal(await toggle.isDisabled(), true);
    await shot("prs-fixed");
    setting = { autoMerge: false, fixed: false };
    await page.reload();
    await reason.waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).filter({ visible: true }).click();
    await page.locator('[data-settings-section="pull-requests"]').click();
    await list.waitFor({ state: "detached" });
    const second = page.getByRole("switch", { name: "Auto-merge" });
    await second.scrollIntoViewIfNeeded();
    await shot("settings");
    await second.click();
    await page.waitForFunction(() => document.querySelector("[role=switch]")?.getAttribute("aria-checked") === "true");
    await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
    await list.getByText("Fix the queue").first().waitFor();
    await reason.waitFor({ state: "detached" });
    await context.close();
  }
});

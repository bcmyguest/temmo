// The PR list in a browser: a refusal on the last card scrolls into view, and Merge now is absent while auto-merge is on.
// TEMMO_SHOT_DIR=<dir> also writes the page at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { prRows } from "../lib/pr-flow.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const SHA = "a".repeat(40);
const TITLES = ["Fix the queue", "Tighten the scan", "Name the lanes", "Trim the log", "Sort the inbox"];
const checks = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];

test("a refusal on the last card is on screen, and auto-merge on leaves no button that can never work", browserTest, async t => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const open = TITLES.map((title, at) => ({ number: at + 1, title, url: "https://example.test/" + at, headRefName: "team/" + at, headRefOid: SHA, additions: 2, deletions: 1, statusCheckRollup: checks }));
  const tasks = TITLES.slice(1).map((_, at) => ({ id: "build-" + (at + 1), risk: "low", review: { branch: "team/" + (at + 1), commit: SHA, decision: { action: "accept" } } }));
  const flowWith = enabled => ({ enabled, repos: [{ project: fixture.project, repo: "o/one", base: "main" }], prs: prRows(open, tasks, enabled).map(row => ({ ...row, project: fixture.project, repo: "o/one" })) });
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const context = await browser.newContext({ viewport: { width, height: 640 }, colorScheme, ...(width === 360 ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    let answer = flowWith(false);
    await page.route("**/api/pr-flow?**", route => route.fulfill({ json: answer }));
    await page.route("**/api/pr-land", route => route.fulfill({ status: 409, json: { error: "the head moved since you looked at it, so nothing was merged; read the new diff and press the button again" } }));
    await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
    const list = page.getByRole("region", { name: "PR flow" });
    const last = list.getByRole("listitem").filter({ hasText: TITLES.at(-1) });
    const merge = last.getByRole("button", { name: "Merge now" });
    // Put the button at the bottom edge, as after a thumb scroll, so the refusal lands below the fold.
    await merge.evaluate(node => node.scrollIntoView({ block: "end" }));
    await merge.click();
    const alert = last.getByRole("alert");
    await alert.waitFor();
    await shot("last-refused");
    const visible = await alert.evaluate(node => new Promise(done => new IntersectionObserver(([entry]) => done(entry.intersectionRatio)).observe(node)));
    assert.ok(visible > 0.99, `the refusal is fully on screen at ${width}, not ${visible}`);

    answer = flowWith(true);
    await page.reload();
    await last.getByRole("button", { name: "Approve and land" }).waitFor();
    assert.equal(await list.getByRole("button", { name: "Merge now" }).count(), 0, "auto-merge decides, so no direct merge is offered");
    await list.getByRole("listitem").first().getByText("Cannot merge: the PR head is not approved").waitFor();
    await shot("auto-on");
    await context.close();
  }
});

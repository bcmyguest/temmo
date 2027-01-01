// One PR, one answer: the PR page sends the operator to the Merge question in Decisions, and its link opens it.
// TEMMO_SHOT_DIR=<dir> also writes both pages at 390 and 1280 px.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { sweepAskName } from "../lib/merge-ask.ts";
import { prRows } from "../lib/pr-flow.ts";
import { readStore, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const SHA = "a".repeat(40);

test("a PR whose Merge question waits says so and links to it", browserTest, async t => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const file = taskStoreFile(fixture.project, { XDG_DATA_HOME: join(dirname(fixture.stateDir), "data") });
  const doc = readStore(file);
  const [task] = doc.tasks;
  task.question = { by: "merge-sweep", at: Date.now(), text: `${sweepAskName(7, SHA)} It touches package.json.`, options: ["Merge", "Hold"] };
  writeStore(file, doc);
  const pr = { number: 7, title: "Fix the queue", url: "https://example.test/7", headRefName: "team/ready", headRefOid: SHA, additions: 12, deletions: 3, statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] };
  const prs = prRows([pr], doc.tasks, false).map(row => ({ ...row, project: fixture.project, repo: "o/one" }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}.png`), animations: "disabled" }); } };
    await page.route("**/api/pr-flow?**", route => route.fulfill({ json: { enabled: false, repos: [{ project: fixture.project, repo: "o/one", base: "main" }], prs } }));
    await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
    const card = page.getByRole("region", { name: "PR flow" }).getByRole("listitem").filter({ hasText: "Fix the queue" });
    const link = card.getByRole("link", { name: "answer Merge in Decisions" });
    await link.waitFor();
    await shot("pr-page");
    assert.equal(await card.getByText(/^Not ready/).count(), 0);
    assert.equal(await card.getByRole("button", { name: /Merge now|Approve and land/ }).count(), 0, "the question is the one place to merge it");
    if (phone) assert.ok((await link.boundingBox()).height >= 44, "a 44 px link");
    await link.click();
    const inbox = page.getByRole("region", { name: "Decisions", exact: true });
    await inbox.getByText(/^Merge #7 \(a{12}\)\?/).first().waitFor();
    await shot("decisions");
    await page.close();
  }
});

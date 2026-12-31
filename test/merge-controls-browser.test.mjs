// The PR page in a browser: Merge now is disabled with its reasons until the server would merge, then it sends a direct merge.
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
const check = (status, conclusion) => [{ __typename: "CheckRun", name: "test", status, conclusion }];
const pr = (number, title, branch, statusCheckRollup) => ({ number, title, url: "https://example.test/" + number, headRefName: branch, headRefOid: SHA, additions: 12, deletions: 3, statusCheckRollup });
const files = [
  { path: "lib/queue.ts", kind: "update", added: 1, removed: 1, folded: false, patch: "--- a/lib/queue.ts\n+++ b/lib/queue.ts\n@@ -1 +1 @@\n-const limit = 5;\n+const limit = 8;\n" },
  { path: "docs/queue.md", kind: "add", added: 1, removed: 0, folded: false, patch: "--- /dev/null\n+++ b/docs/queue.md\n@@ -0,0 +1 @@\n+The queue holds 8.\n" },
  { path: "docs/queue.png", kind: "update", added: 0, removed: 0, binary: true, folded: false },
];

test("Merge now is live only on the PR the server would merge, and a failure reads as one", browserTest, async t => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const accepted = { id: "build-a", review: { branch: "team/ready", commit: SHA, decision: { action: "accept" } } };
  const prs = prRows([pr(7, "Fix the queue", "team/ready", check("COMPLETED", "SUCCESS")), pr(8, "Tighten the scan", "team/early", check("IN_PROGRESS", ""))], [accepted], false)
    .map(row => ({ ...row, project: fixture.project, repo: "o/one" }));
  const flow = { enabled: false, repos: [{ project: fixture.project, repo: "o/one", base: "main" }], prs, collisions: { pairs: [{ a: 7, b: 8, sameFiles: ["lib/queue.ts"], gitConflict: false }], mergeOrder: [7, 8] } };
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const phone = width === 360;
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    let answer = flow;
    await page.route("**/api/pr-flow?**", route => route.fulfill({ json: answer }));
    await page.route("**/api/pr-flow/diff?**", route => route.fulfill({ json: { files } }));
    const landed = [];
    await page.route("**/api/pr-land", route => { landed.push(route.request().postDataJSON()); return route.fulfill({ status: 409, json: { error: "the head moved" } }); });
    await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
    const list = page.getByRole("region", { name: "PR flow" });
    const card = title => list.getByRole("listitem").filter({ hasText: title });
    const early = card("Tighten the scan").getByRole("button", { name: "Merge now" });
    const notReady = card("Tighten the scan").getByText(/^Not ready: /);
    await notReady.waitFor();
    await shot("prs");
    assert.equal(await early.count(), 0);
    await card("Tighten the scan").getByText("Not ready: not approved yet, checks are pending").waitFor();
    assert.equal(await card("Fix the queue").getByText(/^Not ready: /).count(), 0);
    assert.equal(await list.getByText(/auto-merge is off \(separate from auto-deploy\)/).count(), 0, "no card names auto-merge as the reason");
    const top = async locator => (await locator.boundingBox()).y;
    assert.ok(await top(notReady) < await top(list.getByRole("table")), "the list comes before the conflict table");
    if (phone) assert.ok((await card("Fix the queue").getByRole("link").first().boundingBox()).height >= 44, "a 44 px title link");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");

    await card("Fix the queue").getByText("Diff", { exact: true }).click();
    await card("Fix the queue").getByText("team/ready · aaaaaaa → main").waitFor();
    await card("Fix the queue").getByText("const limit = 8;").first().waitFor();
    await shot("prs-diff");
    await card("Fix the queue").getByText("Diff", { exact: true }).click();

    await card("Fix the queue").getByRole("button", { name: "Merge now" }).click();
    await card("Fix the queue").getByRole("alert").filter({ hasText: "the head moved" }).waitFor();
    assert.equal(await list.getByRole("alert").count(), 1, "the refusal shows once, in its card");
    await shot("prs-refused");
    assert.deepEqual(landed, [{ project: fixture.project, number: 7, headSha: SHA, direct: true }]);

    answer = { enabled: false, repos: [], prs: [], error: "gh pr list failed: HTTP 502" };
    await page.reload();
    await list.getByRole("alert").filter({ hasText: "HTTP 502" }).waitFor();
    await shot("prs-error");
    answer = flow;
    await list.getByRole("button", { name: "Retry" }).click();
    await notReady.waitFor();
    await context.close();
  }
});

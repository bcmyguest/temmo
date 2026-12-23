// The PRs page asks for the project in the address, and Home for every project with the repository named on each row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
const SHA = "a".repeat(40);

test("Approve and land sends the row's own project", browserTest, async (t) => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const row = (project, repo, number, title) => ({ project, repo, number, title, url: "https://example.test/" + number, branch: "team/x", headSha: SHA, additions: 12, deletions: 3, task: "build-a", approved: true, checks: "success", gate: { merge: true } });
  const one = { project: fixture.project, repo: "o/one", base: "main" }, two = { project: "two", repo: "o/two", base: "master" };
  const asked = [], landed = [];
  await page.route("**/api/pr-flow?**", route => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query.toString());
    return route.fulfill({ json: query.has("project") ? { enabled: true, repos: [one], prs: [] }
      : { enabled: true, repos: [one, two], prs: [row(one.project, one.repo, 7, "Fix the queue"), row("two", "o/two", 7, "Tighten the scan")] } });
  });
  await page.route("**/api/pr-land", route => { landed.push(route.request().postDataJSON()); return route.fulfill({ status: 201, json: { status: "auto-merge", detail: "queued" } }); });

  await page.goto(fixture.url + "/#level=pull-requests");
  const list = page.getByRole("region", { name: "PR flow" });
  await list.getByText("o/two", { exact: true }).waitFor({ timeout: scaled(15_000) });
  if (process.env.TEMMO_SHOT) await page.screenshot({ path: process.env.TEMMO_SHOT });
  await list.getByRole("listitem").filter({ hasText: "Tighten the scan" }).getByRole("button", { name: /Approve and land/ }).click();
  await assert.doesNotReject(page.waitForResponse("**/api/pr-flow?**", { timeout: scaled(10_000) }));
  assert.deepEqual(landed, [{ project: "two", number: 7, headSha: SHA }]);

  await page.goto(fixture.url + "/#level=pull-requests&project=" + fixture.project);
  await list.getByText("No open PRs into main in o/one.").waitFor({ timeout: scaled(10_000) });
  assert.equal(asked.at(-1), "project=" + fixture.project);
});

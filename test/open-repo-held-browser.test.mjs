// Open a repo shows the last list at once, dated, and GitHub's own when it comes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

for (const width of [360, 1280]) test(`Open a repo lists the last repos while GitHub is asked at ${width}px`, browserTest, async t => {
  const fixture = await phoneFixture({ openRepo: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  const repo = name => ({ repo: "o/" + name, pushedAt: "", local: null, mission: null });
  const list = (...names) => ({ github: names.map(repo), local: [], githubError: null, home: "/home/u" });
  const github = Promise.withResolvers();
  await page.route("**/api/repos?held=1", route => route.fulfill({ json: { ...list("known"), asOf: Date.now() - 60_000 } }));
  await page.route("**/api/repos", async route => { await github.promise; await route.fulfill({ json: list("known", "newer") }); });
  await page.goto(`${fixture.url}/#level=projects`);
  await page.getByRole("button", { name: "Open a repo", exact: true }).filter({ visible: true }).click();
  const sheet = page.getByRole("dialog", { name: "Open a repo" });
  await sheet.getByRole("button", { name: /^Open known,/ }).waitFor();
  const note = sheet.getByText(/^Asking GitHub again\. Its repos are from /);
  await note.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEMMO_SHOT_DIR) await page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/open-repo-held-${width}.png`, animations: "disabled" });
  github.resolve();
  await sheet.getByRole("button", { name: /^Open newer,/ }).waitFor();
  assert.equal(await note.count(), 0);
});

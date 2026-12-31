// The pull request page shows its last list first, and a list nobody looks at any more is not waited for.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

const row = (number, title) => ({ number, title, url: "https://example.test/" + number, branch: "team/" + number, headSha: String(number).padStart(40, "0"), additions: 1, deletions: 0, task: null, approved: false,
  checks: "none", gate: { merge: false, reason: "not approved" }, refusals: { auto: ["not approved"], direct: ["not approved"] }, project: "one", repo: "o/one" });

async function open(t, hash, width, options = {}) {
  const fixture = await phoneFixture(options);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  return { page, go: () => page.goto(`${fixture.url}/#${hash(fixture)}`) };
}

for (const width of [360, 390, 1280]) test(`pull requests show the last list, dated, until GitHub answers at ${width}px`, browserTest, async t => {
  const { page, go } = await open(t, () => "level=pull-requests", width);
  const list = (...prs) => ({ prs, repos: [{ project: "one", repo: "o/one", base: "main" }], enabled: false });
  const github = Promise.withResolvers();
  await page.route("**/api/pr-held?**", route => route.fulfill({ json: { ...list(row(7, "Held title")), asOf: Date.now() - 60_000 } }));
  await page.route("**/api/pr-flow?**", async route => { await github.promise; await route.fulfill({ json: list(row(7, "Fresh title"), row(8, "New one")) }); });
  await go();
  await page.getByText("Held title").first().waitFor();
  const note = page.getByText(/^Asking GitHub again\. This list is from /);
  await note.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEMMO_SHOT_DIR) for (const theme of ["light", "dark"]) {
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/prs-held-${width}-${theme}.png`, animations: "disabled" });
  }
  github.resolve();
  await page.getByText("New one").first().waitFor();
  assert.equal(await note.count(), 0);
});

test("a comparison git could not make says so, and the table shows once git answers", browserTest, async t => {
  const { page, go } = await open(t, fixture => "project=" + fixture.project + "&level=pull-requests", 360);
  const prs = [7, 8].map(number => row(number, "PR " + number));
  const answer = collisions => ({ prs, repos: [{ project: "one", repo: "o/one", base: "main" }], enabled: false, collisions });
  let made = false;
  await page.route("**/api/pr-flow?**", route => route.fulfill({ json: answer({ pairs: [], mergeOrder: null, failed: true }) }));
  await page.route("**/api/pr-held?**", route => route.fulfill({ json: made ? { ...answer({ pairs: [{ a: 7, b: 8, sameFiles: [], gitConflict: false }], mergeOrder: [7, 8] }), asOf: Date.now() } : { prs: [], repos: [] } }));
  await go();
  const note = page.getByText("Git could not compare these pull requests. It tries again in a minute.");
  await note.waitFor();
  assert.equal(await page.getByText("No safe merge order").count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEMMO_SHOT_DIR) { await note.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/prs-compare-failed-360.png`, animations: "disabled" }); }
  made = true;
  await page.getByText("Suggested merge order: #7 → #8").waitFor();
  assert.equal(await note.count(), 0);
});

test("leaving a page drops its unanswered list, so the browser's connections stay free", browserTest, async t => {
  const { page, go } = await open(t, () => "home", 390);
  const dropped = [], asked = [];
  await page.route("**/api/pr-held?**", route => route.fulfill({ json: { prs: [], repos: [] } }));
  await page.route("**/api/pr-flow?**", () => {});
  page.on("request", request => { if (request.url().includes("/api/pr-flow?")) asked.push(request); });
  page.on("requestfailed", request => { if (request.url().includes("/api/pr-flow?")) dropped.push(request); });
  await page.addInitScript(() => {
    const send = globalThis.fetch;
    globalThis.listCaches = [];
    globalThis.fetch = (url, options) => { if (String(url).includes("/api/pr-flow?")) globalThis.listCaches.push(options?.cache); return send(url, options); };
  });
  await go();
  for (const hash of ["level=pull-requests", "level=inbox", "level=pull-requests", "level=inbox"]) {
    const before = asked.length, page_ = hash.endsWith("requests");
    await page.evaluate(next => { location.hash = next; }, hash);
    await page.getByRole("region", { name: page_ ? "PR flow" : "Decisions" }).or(page.getByText("Loading PRs…")).first().waitFor();
    if (page_ && asked.length === before) await page.waitForRequest("**/api/pr-flow?**");
  }
  await page.waitForFunction(() => !document.body.innerText.includes("Loading PRs…"));
  assert.ok(asked.length >= 2);
  assert.equal(dropped.length, asked.length);
  // The browser holds an equal cacheable request for 20 s while the first is unanswered.
  assert.deepEqual([...new Set(await page.evaluate(() => globalThis.listCaches))], ["no-store"]);
});

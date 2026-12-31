// The Factory page at 390 px says what happens now: Temmo's own work, an agent's line with its age, a failure's age, and where
// the landed count comes from. TEMMO_SHOT_DIR=<dir> also writes the page in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const shots = process.env.TEMMO_SHOT_DIR;
const MIN = 60_000;
const NOW = Date.now();
const STATUS = { state: "running", ticks: true, starts: true, held: false, runs: { inFlight: 1, cap: 1 }, lanes: 3,
  today: { runs: 2, ceiling: null, resetsAt: NOW + 60 * MIN }, plan: null, timeZone: "America/Toronto", tick: { at: NOW + 5 * MIN, everyMs: 10 * MIN } };
const task = (id, title, over) => ({ id, title, status: "building", owner: "qwen#1", ownerRunningJobs: 1, review: null, updated: NOW - 40 * MIN, last: null, activity: "an old note", at: NOW - 40 * MIN, step: "build", ...over });
const HOME = {
  needsYou: [], started: true, ready: 0, upNext: [], landedToday: [], landedWeek: 57, landedFrom: "capped",
  board: [
    task("line", "Allow or deny from a notification", { doing: "running the tests", doingAt: NOW - 3 * MIN }),
    task("aged", "Jump between your own prompts", { doing: "reading the diff", doingAt: NOW - 20 * MIN, aged: true }),
    task("merge", "Agents wait out a limit", { step: "land", doing: "merging #7", doingAt: NOW, live: true, owner: "", ownerRunningJobs: 0 }),
    task("failed", "Setup checks for the sandbox", { step: "check", failure: "verify failed: lint", failedAt: NOW - 90 * MIN }),
  ],
};

for (const scheme of ["light", "dark"]) test(`cards say what happens now in the ${scheme} theme`, { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async t => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 1100 }, hasTouch: true, isMobile: true, colorScheme: scheme })).newPage();
  await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
  await page.route("**/api/factory-status?**", route => route.fulfill({ json: { factory: STATUS } }));
  await page.route("**/api/factory-home?**", route => route.fulfill({ json: HOME }));
  await page.goto(`${fixture.url}/#project=${encodeURIComponent(fixture.project)}&level=factory`);
  const working = page.getByRole("region", { name: "Working now" });
  const card = title => working.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
  await card("Allow or deny from a notification").getByText(/running the tests · updated 3m ago/).waitFor();
  assert.equal(await card("Allow or deny from a notification").getByText("an old note").count(), 0);
  assert.equal(await card("Jump between your own prompts").getByText(/reading the diff · said 20m ago/).count(), 1);
  assert.equal(await card("Agents wait out a limit").getByText(/merging #7/).count(), 1, "Temmo's own work counts as working, whoever owns the task");
  assert.equal(await card("Setup checks for the sandbox").getByText(/verify failed: lint, 1h ago/).count(), 1);
  assert.equal(await page.getByText("57+ landed").count(), 1);
  assert.equal(await page.getByText("At least this many; the list of merged PRs was full").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `now-390-${scheme}.png`), animations: "disabled" });
});

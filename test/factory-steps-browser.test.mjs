// The Factory page's step bar at 390 px: each step, a failed one in words, and 45 stopped tasks that leave the page short.
// TEMMO_SHOT_DIR=<dir> also writes each state in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const MIN = 60_000;
const NOW = Date.now();
const LABELS = ["Build", "Check", "Review", "Land"];

// Invented values only; the titles and owners are illustrative.
const STATUS = { state: "running", ticks: true, starts: true, held: false, runs: { inFlight: 1, cap: 1 }, lanes: 3,
  today: { runs: 2, ceiling: null, resetsAt: NOW + 60 * MIN }, plan: null, timeZone: "America/Toronto", tick: { at: NOW + 5 * MIN, everyMs: 10 * MIN } };
const task = (id, title, minutesAgo, over) => ({ id, title, status: "building", owner: "qwen#1", ownerRunningJobs: 1, review: null, updated: NOW - minutesAgo * MIN, last: null, activity: "running the tests", at: NOW - minutesAgo * MIN, ...over });
const stopped = (id, title, minutesAgo, over) => task(id, title, minutesAgo, { owner: "", ownerRunningJobs: 0, activity: "", ...over });
const home = board => ({ needsYou: [], board, started: true, ready: 1, upNext: [{ id: "u1", title: "Back closes the open menu on phones" }],
  landedToday: [{ id: "l1", title: "Home shows what changed", at: NOW }], landedWeek: 4 });
const STEPS = home([
  task("build", "Allow or deny from a notification", 2, { step: "build", activity: "writing the change" }),
  task("check", "Jump between your own prompts", 5, { step: "check" }),
  task("review", "Agents wait out a limit", 9, { step: "review", status: "review", activity: "reading the diff" }),
  task("land", "Phone access in one step", 12, { step: "land", status: "review", activity: "approved" }),
  task("failed", "Setup checks for the sandbox", 14, { step: "check", failure: "checks failed: test, lint" }),
]);
const MANY = home([task("w1", "Allow or deny from a notification", 2, { step: "build", activity: "writing the change" }),
  stopped("f1", "Setup checks for the sandbox", 90, { step: "check", failure: "checks failed: test, lint", failedAt: NOW - 90 * MIN }),
  ...Array.from({ length: 45 }, (_, at) => stopped(`s${at}`, `Stopped task ${at}`, 60 * (50 - at), { step: "build", ...(at % 2 ? {} : { status: "blocked" }) }))]);

async function open(t, payload, scheme = "light", height = 844, prepare = async () => {}) {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height }, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
  await page.route("**/api/factory-status?**", route => route.fulfill({ json: { factory: STATUS } }));
  await page.route("**/api/factory-home?**", route => route.fulfill({ json: payload }));
  await prepare(page);
  await page.goto(`${fixture.url}/#project=${encodeURIComponent(fixture.project)}&level=factory`);
  await page.getByRole("region", { name: "Working now" }).waitFor();
  return { page, fixture };
}

async function shot(page, name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
}

const card = (page, title) => page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
const barOf = (page, title, at) => card(page, title).getByRole("listitem").nth(at).evaluate(node => getComputedStyle(node, "::before").backgroundColor);

test("each card marks its own step, and the steps before it read as done", browserTest, async t => {
  const { page } = await open(t, STEPS);
  const titles = ["Allow or deny from a notification", "Jump between your own prompts", "Agents wait out a limit", "Phone access in one step"];
  for (const [at, title] of titles.entries()) {
    const current = card(page, title).locator("[aria-current=step]");
    assert.equal(await current.count(), 1, title);
    assert.equal(await current.textContent(), LABELS[at]);
    assert.deepEqual(await card(page, title).getByRole("listitem").allTextContents(), LABELS.map((label, index) => index < at ? `${label}, done` : label));
  }
  const [done, current, later] = await Promise.all([0, 2, 3].map(at => barOf(page, titles[2], at)));
  assert.equal(new Set([done, current, later]).size, 3, "done, current and later steps differ");
});

test("a failed step says why in words and its bar is not the running colour", browserTest, async t => {
  const { page } = await open(t, STEPS);
  const failed = card(page, "Setup checks for the sandbox");
  await failed.getByText("checks failed: test, lint").waitFor();
  assert.equal(await failed.getByText("running the tests").count(), 0, "the reason takes the activity's place");
  assert.equal(await failed.locator("[aria-current=step]").textContent(), "Check");
  assert.notEqual(await barOf(page, "Setup checks for the sandbox", 1), await barOf(page, "Jump between your own prompts", 1));
});

test("45 stopped tasks show three rows below Landed today; a fresh failure shows under Working now", browserTest, async t => {
  const { page, fixture } = await open(t, MANY);
  assert.deepEqual(await page.locator("section[aria-label]").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")).filter(name => /^(Working now|Failed|Up next|Landed|Stopped|Last)/.test(name))),
    ["Working now", "Failed in the last day", "Up next", "Landed today", "Stopped", "Last 7 days"]);
  const section = page.getByRole("region", { name: "Stopped" });
  assert.equal(await section.getByRole("heading", { name: "Stopped, 45", exact: true }).count(), 1);
  assert.equal(await page.getByRole("heading", { name: "Working now, 1", exact: true }).count(), 1);
  const rows = section.getByRole("listitem");
  assert.equal(await rows.count(), 3);
  assert.ok((await rows.nth(0).textContent()).startsWith("Stopped task 44"), "newest update first");
  assert.ok(await rows.nth(0).getByText("Blocked · No agent · 6 hours").count());
  assert.equal(await section.getByRole("link", { name: "See all stopped tasks" }).getAttribute("href"), `#project=${encodeURIComponent(fixture.project)}&level=tasks`);
  assert.ok((await rows.nth(0).getByRole("link").boundingBox()).height >= 44, "a row is a full tap target");
  assert.ok(await page.getByRole("region", { name: "Failed in the last day" }).getByText("checks failed: test, lint").count());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test("the open page moves a card's step by itself once the server's refresh lands", browserTest, async t => {
  const at = (step, over) => ({ ...home([task("w", "Jump between your own prompts", 5, { step })]), ...over });
  const { page } = await open(t, at("build", { refreshing: true }));
  const current = card(page, "Jump between your own prompts").locator("[aria-current=step]");
  await current.getByText("Build").waitFor();
  await page.route("**/api/factory-home?**", route => route.fulfill({ json: at("check") }));
  await current.getByText("Check").waitFor();
});

test("a visible page reads again each minute, and a hidden one waits until it shows", browserTest, async t => {
  let reads = 0;
  const { page } = await open(t, STEPS, "light", 844, async page => {
    await page.clock.install();
    page.on("request", request => { if (request.url().includes("/api/factory-home?")) reads++; });
  });
  const show = state => page.evaluate(value => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  const nextRead = () => page.waitForResponse("**/api/factory-home?**");
  const minute = nextRead();
  await page.clock.fastForward(61_000);
  await minute;
  await show("hidden");
  await page.clock.fastForward(1000);
  const before = reads;
  await page.clock.fastForward(300_000);
  assert.equal(reads, before, "a hidden page reads nothing");
  const back = nextRead();
  await show("visible");
  await back;
});

for (const scheme of ["light", "dark"]) test(`the steps and the stopped rows draw in the ${scheme} theme`, { ...browserTest, skip: browserTest.skip || !shots }, async t => {
  const steps = await open(t, STEPS, scheme, 1000);
  await shot(steps.page, `steps-390-${scheme}`);
  const many = await open(t, MANY, scheme);
  await shot(many.page, `stopped45-390-${scheme}`);
  await many.page.getByRole("region", { name: "Last 7 days" }).scrollIntoViewIfNeeded();
  await shot(many.page, `stopped45-bottom-390-${scheme}`);
});

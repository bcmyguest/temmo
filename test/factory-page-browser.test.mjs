// The Factory page on a 390x844 phone: first of the four project pages, each state from the factory's own data, and its settings sheet.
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
const PAGES = ["Factory", "Threads", "Tasks", "PRs"];

// Invented values only; the titles and owners are illustrative.
const status = state => ({ state, ticks: true, starts: state !== "off", held: false, runs: { inFlight: state === "off" ? 0 : 1, cap: 1 }, lanes: 3,
  today: { runs: 2, ceiling: null, resetsAt: NOW + 60 * MIN }, plan: null, timeZone: "America/Toronto", tick: { at: NOW + 5 * MIN, everyMs: 10 * MIN } });
const task = (id, title, status, over) => ({ id, title, status, owner: "", ownerRunningJobs: 0, review: null, updated: over.at, last: null, ...over });
const home = over => ({ needsYou: [], board: [], ready: 0, upNext: [], landedToday: [], landedWeek: 0, ...over });
const RUNNING = home({
  needsYou: [{ id: "m1", title: "Merge the phone back-button fix?", question: "All checks pass. Reviewed as low risk.", options: ["Merge", "Hold"] }],
  // A build whose owner runs jobs counts as working, as on the Tasks page; the blocked task is stopped.
  board: [task("w1", "Allow or deny from a notification", "building", { owner: "qwen#1", ownerRunningJobs: 1, activity: "running the tests", at: NOW - 12 * MIN }),
    task("w2", "Jump between your own prompts", "building", { owner: "qwen#2", ownerRunningJobs: 1, activity: "writing the change", at: NOW - 3 * MIN }),
    task("s1", "Setup checks for the sandbox", "blocked", { activity: "tests failed", at: NOW - 120 * MIN })],
  ready: 1, upNext: [{ id: "u1", title: "Back closes the open menu on phones" }],
  landedToday: [{ id: "l1", title: "Home shows what changed", at: NOW - 30 * MIN }], landedWeek: 4,
});
const OFF = home({ ready: 2, upNext: [{ id: "u1", title: "Send failing checks back to the agent" }, { id: "u2", title: "Allow or deny from a notification" }],
  landedToday: [{ id: "l1", title: "Phone access in one step", at: NOW - 40 * MIN }], landedWeek: 31 });

async function open(t, { home: payload, state, homeStatus = 200, scheme = "light" } = {}) {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
  await page.route("**/api/factory-status?**", route => route.fulfill({ json: { factory: status(state) } }));
  await page.route("**/api/factory-home?**", route => route.fulfill({ status: homeStatus, json: payload ?? {} }));
  await page.goto(`${fixture.url}/#project=${encodeURIComponent(fixture.project)}&level=factory`);
  return { fixture, page, browser };
}

async function shot(page, name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
}

test("Factory is the first of a project's four pages, and it is the page on screen", browserTest, async t => {
  const { page } = await open(t, { home: RUNNING, state: "running" });
  await page.getByRole("heading", { name: /^Working on 2 tasks$/ }).waitFor();
  const pages = page.getByRole("navigation", { name: /^Pages of / });
  assert.deepEqual(await pages.locator("button").evaluateAll(nodes => nodes.map(node => node.innerText.replace(/\d+|not done/g, "").replace(/\s+/g, " ").trim())), PAGES);
  assert.equal(await pages.getByRole("button", { name: "Factory" }).getAttribute("aria-current"), "page");
  for (const name of ["Needs you", "Working now", "Stopped", "Up next", "Landed today", "Last 7 days"]) assert.ok(await page.getByRole("region", { name }).count(), name);
});

test("a running factory shows what needs the operator, what builds, and what stopped; Pause sets it to draining", browserTest, async t => {
  const { page, fixture } = await open(t, { home: RUNNING, state: "running" });
  const needs = page.getByRole("region", { name: "Needs you" });
  await needs.getByText("Merge the phone back-button fix?").waitFor();
  assert.equal(await needs.getByRole("link", { name: "Answer in Tasks" }).getAttribute("href"), `#project=${encodeURIComponent(fixture.project)}&level=tasks&task=m1`);
  await shot(page, "running-390-light");
  const writes = [];
  await page.route(url => url.pathname === "/api/factory", async route => { writes.push(route.request().postDataJSON()); await route.fulfill({ json: { factory: status("draining") } }); });
  await page.getByRole("button", { name: "Pause" }).tap();
  await page.getByRole("heading", { name: "Factory is pausing" }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].state, "draining");
});

test("an off factory says what is ready, lists up next and landed, and Start writes running", browserTest, async t => {
  const { page } = await open(t, { home: OFF, state: "off" });
  await page.getByRole("heading", { name: "Factory is off" }).waitFor();
  assert.ok(await page.getByText("2 tasks are ready to build").count());
  assert.ok(await page.getByRole("region", { name: "Up next" }).getByText("Send failing checks back to the agent").count());
  assert.equal(await page.getByRole("region", { name: "Working now" }).count(), 0);
  await shot(page, "off-390-light");
  const writes = [];
  await page.route(url => url.pathname === "/api/factory", async route => { writes.push(route.request().postDataJSON()); await route.fulfill({ json: { factory: status("running") } }); });
  await page.getByRole("button", { name: "Start" }).tap();
  await page.getByRole("button", { name: "Pause" }).waitFor();
  assert.equal(writes[0].state, "running");
});

test("a project with no factory says so, and a failed request offers Try again", browserTest, async t => {
  const none = await open(t, { homeStatus: 404, home: { error: "Unknown project" }, state: "off" });
  await none.page.getByText("This project has no factory.").waitFor();
  assert.equal(await none.page.getByRole("button", { name: "Start" }).count(), 0);
  await shot(none.page, "none-390-light");
  const failed = await open(t, { homeStatus: 500, home: { error: "boom" }, state: "running" });
  await failed.page.getByRole("alert").getByText("Could not load the factory: boom").waitFor();
  await shot(failed.page, "failed-390-light");
  await failed.page.unroute("**/api/factory-home?**");
  await failed.page.route("**/api/factory-home?**", route => route.fulfill({ json: RUNNING }));
  await failed.page.getByRole("button", { name: "Try again" }).tap();
  await failed.page.getByRole("heading", { name: /^Working on 2 tasks$/ }).waitFor();
});

test("the settings sheet opens from the page and shows the factory's own controls", browserTest, async t => {
  const { page, fixture } = await open(t, { home: RUNNING, state: "running" });
  await page.getByRole("button", { name: `Factory settings for ${fixture.project}` }).tap();
  const sheet = page.getByRole("dialog", { name: `Factory in ${fixture.project}` });
  await sheet.waitFor();
  await shot(page, "sheet-390-light");
});

test("the Factory page draws each state in the dark theme", browserTest, async t => {
  const running = await open(t, { home: RUNNING, state: "running", scheme: "dark" });
  await running.page.getByRole("heading", { name: /^Working on 2 tasks$/ }).waitFor();
  await shot(running.page, "running-390-dark");
  await running.page.getByRole("button", { name: `Factory settings for ${running.fixture.project}` }).tap();
  await running.page.getByRole("dialog", { name: `Factory in ${running.fixture.project}` }).waitFor();
  await shot(running.page, "sheet-390-dark");
  const off = await open(t, { home: OFF, state: "off", scheme: "dark" });
  await off.page.getByRole("heading", { name: "Factory is off" }).waitFor();
  await shot(off.page, "off-390-dark");
  const none = await open(t, { homeStatus: 404, home: { error: "Unknown project" }, state: "off", scheme: "dark" });
  await none.page.getByText("This project has no factory.").waitFor();
  await shot(none.page, "none-390-dark");
  const failed = await open(t, { homeStatus: 500, home: { error: "boom" }, state: "running", scheme: "dark" });
  await failed.page.getByRole("alert").getByText("Could not load the factory: boom").waitFor();
  await shot(failed.page, "failed-390-dark");
});

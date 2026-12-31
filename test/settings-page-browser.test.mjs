// The Settings page at its own address: every group on one page, the search, arriving at a group, the side column, Back and reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { SETTINGS_SECTIONS, searchSections } from "../web/lib/settings-sections.js";
import { settled } from "./helpers/settled.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const GROUPS = ["Notifications", "Appearance", "Agents and models", "Pull requests", "Previews", "Scheduled jobs", "Lessons"];

/** Settings in a browser; answers replaces a path's JSON, and a number answers with that status. */
async function open(t, { width = 390, height = 844, mobile = true, section = "", answers = {}, before = "" } = {}) {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  const asked = [];
  page.on("request", request => asked.push(request.url().replace(fixture.url, "")));
  for (const [path, body] of Object.entries(answers)) {
    await page.route(url => (url.pathname + url.search).startsWith(path), route => route.fulfill(typeof body === "number" ? { status: body, json: { error: "it broke" } } : { json: body }));
  }
  if (before) {
    // Next.js puts the first address back while the page starts, so that page must be up before the link changes.
    await page.goto(`${fixture.url}/#${before}`);
    await page.getByRole("heading", { level: 1 }).waitFor();
  }
  await page.goto(`${fixture.url}/#level=settings${section && "&section=" + section}`);
  await page.locator("[data-settings-group]").first().waitFor();
  return { fixture, page, asked };
}

const search = page => page.getByRole("searchbox", { name: "Search settings" });
const group = (page, name) => page.getByRole("region", { name, exact: true });
const shown = page => page.locator("[data-settings-group]:not([hidden]) h2").evaluateAll(nodes => nodes.map(node => (node.querySelector("button")?.childNodes[1] ?? node).textContent));
const loaded = page => page.waitForFunction(() => !document.querySelector("[data-settings-page] [data-loading]"));
const LESSON = { cue: "pushing work", lesson: "Open a pull request.", evidence: "refused", at: 1_000 };
const lessonsOf = (project, lessons) => ({ [`/api/lessons?count=1`]: { project, total: lessons.length }, "/api/lessons?project": { project, harnesses: [{ harness: "claude", lessons }] } });
/** How far a group's top is below the search bar. */
const below = (page, id) => page.evaluate(name => document.querySelector(`[data-settings-group="${name}"]`).getBoundingClientRect().top - document.querySelector("[role=search]").getBoundingClientRect().bottom, id);

test("one page holds every group in order, with the keyboard closed and no sideways scroll at 360 px", browserTest, async t => {
  const { page, fixture } = await open(t, { width: 360 });
  assert.deepEqual(await shown(page), GROUPS);
  assert.equal(await page.evaluate(() => document.activeElement?.matches("input")), false, "opening leaves the search alone");
  await loaded(page);
  assert.equal(await page.getByText("Could not load").count(), 0);
  assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1, "one page title");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.goto(`${fixture.url}/#project=${encodeURIComponent(fixture.project)}&level=project`);
  await page.locator('[data-phone-tab="Settings"]').click();
  await page.waitForURL(/level=settings/);
});

test("the search keeps the settings that match, says how many, and Escape clears it", browserTest, async t => {
  const { page } = await open(t);
  await search(page).fill("dark");
  assert.deepEqual(await shown(page), ["Appearance"]);
  await page.getByRole("status").filter({ hasText: "1 setting found" }).waitFor({ state: "attached" });
  await search(page).fill("wait for the reset");
  assert.deepEqual(await page.locator("[data-setting]:visible").evaluateAll(nodes => nodes.map(node => node.dataset.setting)), ["limit"]);
  await search(page).fill("agents and models");
  assert.equal(await page.locator("[data-setting]:visible").count(), 4, "a group's title shows the whole group");
  await search(page).press("Escape");
  assert.deepEqual(await shown(page), GROUPS);
  await search(page).fill("printer");
  await page.getByText("No setting matches “printer”.").waitFor();
  assert.equal(await page.locator("[data-settings-group]:visible").count(), 0);
  await page.getByRole("button", { name: "Clear", exact: true }).tap();
  assert.deepEqual(await shown(page), GROUPS);
  assert.equal(await search(page).inputValue(), "");
});

test("the search knows every word the page shows about a setting", browserTest, async t => {
  const { page } = await open(t);
  await loaded(page);
  const texts = await page.locator("[data-setting]").evaluateAll(nodes => nodes.flatMap(node => [...node.querySelectorAll("h3, [id$=-question], [id$=-about] summary, [id$=-about] p, [id$=-label], [id$=-description], dt")]
    .map(part => [node.dataset.setting, part.textContent])));
  assert.ok(texts.length > 20, "read " + texts.length);
  for (const [setting, text] of texts) {
    if (text.startsWith("This machine has no tailnet")) continue;
    assert.ok(Object.values(searchSections(SETTINGS_SECTIONS, text)).flat().includes(setting), `"${text}" does not find ${setting}`);
  }
});

test("an address with a group scrolls to it with focus on its heading, and Back leaves Settings", browserTest, async t => {
  // Short enough that the page can scroll Previews to the top.
  const { page } = await open(t, { height: 480, section: "previews", before: "level=projects" });
  await page.waitForFunction(() => document.activeElement?.matches('[data-settings-group="previews"] h2'));
  await loaded(page);
  const gap = await below(page, "previews");
  assert.ok(gap >= 0 && gap < 24, "under the search bar, not " + gap);
  assert.ok((await page.getByRole("heading", { level: 1 }).boundingBox()).y >= 0, "the page header stays");
  await page.reload();
  await page.waitForFunction(() => document.activeElement?.matches('[data-settings-group="previews"] h2'));
  await page.goBack();
  await page.waitForURL(/level=projects/);
});

test("the desktop's side column scrolls to a group, marks it, and adds no step to Back", browserTest, async t => {
  const { page } = await open(t, { width: 1280, mobile: false, before: "home" });
  const link = name => page.getByRole("navigation", { name: "Settings groups" }).getByRole("link", { name });
  await page.waitForFunction(() => document.querySelector("nav [aria-current=location]")?.textContent === "Notifications");
  for (const name of ["Previews", "Pull requests"]) {
    await link(name).click();
    await page.waitForFunction(want => document.querySelector("nav [aria-current=location]")?.textContent === want, name);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), name);
  }
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, -5000);
  await page.waitForFunction(() => document.querySelector("nav [aria-current=location]")?.textContent === "Notifications");
  await page.goBack();
  await page.waitForURL(/#home/);
});

test("Lessons starts closed with its count, and loads the lessons only when it opens", browserTest, async t => {
  const { page, asked } = await open(t, { answers: lessonsOf("decision-first", [LESSON]) });
  const heading = page.getByRole("button", { name: /^Lessons/ });
  await heading.getByText("1 in decision-first").waitFor();
  await loaded(page);
  assert.equal(await heading.getAttribute("aria-expanded"), "false");
  assert.ok((await heading.boundingBox()).height >= 44, "a 44 px target");
  assert.deepEqual(asked.filter(path => path.startsWith("/api/lessons")), ["/api/lessons?count=1&project=decision-first"]);
  await heading.tap();
  await page.getByText("Open a pull request.").waitFor();
  await heading.tap();
  await page.getByText("Open a pull request.").waitFor({ state: "hidden" });
});

test("a search reads the lessons and opens the group at the ones that match", browserTest, async t => {
  const { page } = await open(t, { answers: lessonsOf("decision-first", [LESSON, { ...LESSON, cue: "tests fail", lesson: "Build before the browser suite." }]) });
  await search(page).fill("browser suite");
  await page.getByText("Build before the browser suite.").waitFor();
  assert.deepEqual(await shown(page), ["Lessons"]);
  assert.equal(await page.getByText("Open a pull request.").count(), 0);
  await search(page).press("Escape");
  await page.getByText("Build before the browser suite.").waitFor({ state: "hidden" });
});

test("a search says so when the lessons could not be read", browserTest, async t => {
  const { page } = await open(t, { answers: { "/api/lessons?project": 500 } });
  await search(page).fill("printer");
  await page.getByText("The lessons could not be read, so they were not searched.").waitFor();
});

test("Lessons reads the project picked", browserTest, async t => {
  const { page } = await open(t, { section: "lessons" });
  await page.getByText("No lessons for decision-first yet.").waitFor();
  await page.getByRole("combobox", { name: "Project" }).selectOption("decision-second");
  await page.getByText("No lessons for decision-second yet.").waitFor();
});

test("a setting that fails says so, and the rest work", browserTest, async t => {
  const { page } = await open(t, { answers: { "/api/fallbacks": 500, "/api/schedules": { status: "up", schedules: [] } } });
  await page.getByText("Could not load fallbacks: it broke").waitFor();
  await page.getByText("No schedules in schedules.json.").waitFor();
  await page.waitForFunction(() => document.querySelector("[data-setting=merge] [role=switch]:not([disabled]):not([data-disabled])"));
  await page.getByRole("radio", { name: "Light" }).tap();
  assert.equal(await page.getByRole("radio", { name: "Light" }).getAttribute("aria-checked"), "true");
});

test("More on a project's Threads page holds what only one project has", browserTest, async t => {
  const { fixture, page } = await open(t, { width: 360 });
  await page.goto(`${fixture.url}/#${new URLSearchParams({ project: fixture.project, level: "threads" })}`);
  const more = page.getByRole("button", { name: "More for " + fixture.project });
  await more.click();
  for (const name of ["Project chat", "Teams", "All sessions", "History", "Archive inactive…", "Project info", "Project actions"]) await page.getByRole("menuitem", { name }).waitFor();
  assert.ok((await more.boundingBox()).height >= 44, "a 44 px target");
  const teams = page.getByRole("menuitem", { name: "Teams" });
  await settled(teams);
  await teams.click();
  await page.waitForURL(/level=patterns/);
});

// The phone bar keeps its four buttons in place on every screen that shows it, and Tasks is one tap from a project's page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { shown } from "./helpers/projects-fixture.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const TABS = ["Home", "Decisions", "Projects", "Settings"];

async function open(t) {
  const fixture = await phoneFixture({ peers: "claude" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true })).newPage();
  const bar = page.getByRole("navigation", { name: "Sections" });
  return { fixture, page, bar };
}

/** Each tab's label and its left edge, in order. */
async function slots(bar) {
  await bar.waitFor();
  return bar.locator("button").evaluateAll(nodes => nodes.map(node => [node.innerText.replace(/^\d+\s*/, "").trim(), Math.round(node.getBoundingClientRect().x)]));
}

test("the four buttons keep their places on every screen that shows the bar", browserTest, async t => {
  const { fixture, page, bar } = await open(t);
  await page.goto(fixture.url + "/#home");
  const home = await slots(bar);
  assert.deepEqual(home.map(([label]) => label), TABS);
  for (const hash of ["level=projects", "level=threads", `project=${fixture.project}&level=threads`, "level=inbox", "level=progress", "level=pull-requests", "level=tasks", "project=gone&level=tasks", `project=${fixture.project}&level=tasks`, `project=${fixture.project}&level=patterns`]) {
    await page.goto(fixture.url + "/#" + hash);
    assert.deepEqual(await slots(bar), home, hash);
  }
});

test("a project picked on the Projects page is one tap from its Tasks; Back returns to Home", browserTest, async t => {
  const { fixture, page, bar } = await open(t);
  await page.goto(fixture.url + "/#home");
  await bar.getByRole("button", { name: "Projects", exact: true }).tap();
  const item = page.locator(`[data-project-row="${fixture.project}"]`);
  await item.waitFor();
  assert.ok((await item.boundingBox()).height >= 44, "a project is a 44px target");
  await item.tap();
  await page.getByRole("navigation", { name: /^Pages of / }).getByRole("button", { name: /^Tasks/ }).tap();
  await page.getByRole("heading", { name: fixture.project, exact: true, level: 1 }).waitFor();
  await shown(page, "Tasks");
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project"), fixture.project);
  for (const level of ["threads", "projects"]) {
    await page.goBack();
    await page.waitForFunction(level => location.hash.includes("level=" + level), level);
  }
  await page.goBack();
  await page.waitForFunction(() => location.hash === "#home");
});

test("the bar holds its four buttons before the first snapshot and after the stream drops", browserTest, async t => {
  const { fixture, page, bar } = await open(t);
  let release;
  const held = new Promise(done => { release = done; });
  await page.route("**/api/events**", async route => { await held; await route.continue().catch(() => {}); });
  await page.goto(fixture.url + "/#home");
  const before = await slots(bar);
  assert.deepEqual(before.map(([label]) => label), TABS);
  release();
  await page.getByRole("heading", { name: /^Waiting on you/ }).first().waitFor();
  await page.route("**/api/events**", route => route.abort());
  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  assert.deepEqual(await slots(bar), before);
});

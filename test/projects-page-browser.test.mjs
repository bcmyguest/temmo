// The phone's Projects page: its groups, the search over a short screen, and the way in and out of a chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG, level, openPhone } from "./helpers/projects-fixture.mjs";
import { settled } from "./helpers/settled.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const rows = scope => scope.locator("[data-project-row]").evaluateAll(nodes => nodes.map(node => node.dataset.projectRow));

test("the Projects page groups every project and checks the current one", browserTest, async t => {
  const { page, bar } = await openPhone(t, { hash: "project=harbor-api&level=threads", recent: ["seed-vault", LONG] });
  await page.getByRole("heading", { level: 1, name: "harbor-api" }).waitFor();
  await bar.getByRole("button", { name: "Projects", exact: true }).tap();
  await page.getByRole("heading", { level: 1, name: "Projects" }).waitFor();
  assert.deepEqual(new Set(await rows(page.getByRole("region", { name: "Waiting on you" }))), new Set(["decision-first", "decision-second"]));
  assert.deepEqual(await rows(page.getByRole("region", { name: "Opened recently" })), ["harbor-api", "seed-vault", LONG]);
  const others = await rows(page.getByRole("region", { name: "Other projects, A to Z" }));
  assert.equal(others.length, 10);
  assert.deepEqual(others, others.toSorted((a, b) => a.localeCompare(b)));
  assert.equal(await page.locator("[data-project-row][aria-current=true]").getAttribute("data-project-row"), "harbor-api");
  assert.equal(await page.getByRole("navigation", { name: "Switch project" }).count(), 0, "no row over the full list");
});

test("on a 320 px phone with its keyboard open the search shows three results whole", browserTest, async t => {
  const { page, bar } = await openPhone(t, { width: 320, height: 568, hash: "level=projects" });
  const search = page.getByRole("searchbox", { name: "Find a project" });
  await page.locator('[data-project-row="harbor-api"]').waitFor();
  await search.tap();
  await search.fill("ar");
  // Chromium headless has no soft keyboard, so the window takes the height one would leave.
  await page.setViewportSize({ width: 320, height: 308 });
  await bar.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "3 of 15 projects" }).waitFor();
  const found = page.locator("[data-project-row]");
  assert.deepEqual(await rows(page), ["harbor-api", "marsh-birds", "orchard-sync"]);
  for (const row of [found.nth(0), found.nth(1), found.nth(2)]) {
    const box = await row.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 308, JSON.stringify(box));
  }
  await search.fill("harbor");
  await found.first().tap();
  await level(page, "threads");
  await page.getByRole("heading", { level: 1, name: "harbor-api" }).waitFor();
  await bar.waitFor();
});

test("the project's name in a chat opens Projects; Back returns to the chat and a pick opens its threads", browserTest, async t => {
  const { fixture, page } = await openPhone(t, { hash: "project=PROJECT&level=thread&thread=th_00000000000000a1" });
  const header = page.locator("main > header"), name = header.getByRole("button", { name: fixture.project + ": switch project" });
  await name.tap();
  await page.getByRole("heading", { level: 1, name: "Projects" }).waitFor();
  await page.locator(`[data-project-row="${fixture.project}"][aria-current=true]`).waitFor();
  await header.getByRole("button", { name: "Back", exact: true }).tap();
  await page.getByRole("heading", { level: 1, name: "UI redesign" }).waitFor();
  await name.tap();
  await page.locator('[data-project-row="paper-trail"]').tap();
  await page.getByRole("heading", { level: 1, name: "paper-trail" }).waitFor();
  await page.getByRole("tab", { name: "Threads", exact: true, selected: true }).waitFor();
});

test("Menu on All threads and on Projects offers nothing for one project, and its Alerts opens the bell", browserTest, async t => {
  const { page, bar } = await openPhone(t, { hash: "level=threads" });
  const trigger = bar.getByRole("button", { name: "Menu", exact: true });
  for (const hash of ["level=threads", "level=projects&current=harbor-api"]) {
    await page.evaluate(to => { location.hash = to; }, hash);
    await level(page, hash.match(/level=(\w+)/)[1]);
    await trigger.tap();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).waitFor();
    assert.equal(await page.getByRole("menuitem", { name: /^(Factory|Project actions|Close project|Delete project)/ }).count(), 0, hash);
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
  }
  await trigger.tap();
  const alerts = page.getByRole("menuitem", { name: "Alerts", exact: true });
  await settled(alerts);
  await alerts.tap();
  await page.getByRole("menuitemradio").first().waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate(node => node === document.activeElement), true, "focus returns to Menu");
});

test("a wide screen given a phone's address opens the project chat or Home", browserTest, async t => {
  const { fixture, page } = await openPhone(t, { width: 1280, height: 800, hash: "project=PROJECT&level=threads" });
  await level(page, "project");
  await page.goto(fixture.url + "/#level=projects");
  await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
});

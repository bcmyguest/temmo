// The phone's row of projects above the bar: its order, one tap that keeps the tab, its sizes, and stepping aside for the keyboard.
import assert from "node:assert/strict";
import { test } from "node:test";
import { broadcastTopic } from "../lib/config.ts";
import { LONG, level, openPhone, shown } from "./helpers/projects-fixture.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const FIRST = "decision-first", SECOND = "decision-second";
const chips = row => row.locator("[data-project-chip]").evaluateAll(nodes => nodes.map(node => node.dataset.projectChip));

for (const [width, height] of [[320, 568], [390, 844], [412, 915]]) {
  test(`at ${width}x${height} every button is a 44 px target and the picked long name is on screen`, browserTest, async t => {
    const { page, bar, row } = await openPhone(t, { width, height, recent: ["harbor-api", LONG] });
    await row.locator(`[data-project-chip="${LONG}"]`).tap();
    await level(page, "threads");
    await page.getByRole("heading", { level: 1, name: LONG }).waitFor();
    const picked = row.locator(`[data-project-chip="${LONG}"][aria-current=true]`);
    await picked.waitFor();
    const more = row.getByRole("button", { name: "More projects" });
    const [chip, end] = [await picked.boundingBox(), await more.boundingBox()];
    assert.ok(chip.x >= 0 && chip.x + chip.width <= end.x + 1, "the picked project is in view: " + JSON.stringify([chip, end]));
    for (const button of [...await row.getByRole("button").all(), ...await bar.getByRole("button").all(), ...await page.getByRole("navigation", { name: "Pages of " + LONG }).getByRole("button").all()]) {
      const box = await button.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, await button.innerText() + ": " + JSON.stringify(box));
    }
    const heading = page.getByRole("heading", { level: 1 });
    assert.ok(await heading.evaluate(node => node.scrollHeight <= node.clientHeight + 1), "the header holds the whole name");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll");
  });
}

test("one tap switches project and keeps the tab; from Home it opens Threads, and All returns Home", browserTest, async t => {
  const { page, row } = await openPhone(t);
  await row.locator(`[data-project-chip="${FIRST}"]`).tap();
  await shown(page, "Threads");
  await page.getByRole("navigation", { name: /^Pages of / }).getByRole("button", { name: /^Tasks/ }).tap();
  await level(page, "tasks");
  await row.locator(`[data-project-chip="${SECOND}"]`).tap();
  await page.getByRole("heading", { level: 1, name: SECOND }).waitFor();
  await shown(page, "Tasks");
  await row.getByRole("button", { name: "All projects" }).tap();
  await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
});

test("the row lists what waits, then the last four opened, and sorts again only when Home opens", browserTest, async t => {
  const { fixture, page, bar, row } = await openPhone(t, { recent: ["moss-notes", "harbor-api", "seed-vault", "anchor-cli", "buoy-docs"] });
  const start = ["", FIRST, SECOND, "moss-notes", "harbor-api", "seed-vault", "anchor-cli"];
  await row.locator('[data-project-chip="moss-notes"]').waitFor();
  assert.deepEqual(await chips(row), start);
  await row.locator('[data-project-chip="seed-vault"]').tap();
  await level(page, "threads");
  // A question asked now counts on the chip at once and moves nothing.
  fixture.inject(broadcastTopic("harbor-api"), "Question from claude\n\nWhich port?\n\nReply in this topic: reply 9f8e7d6c5b4a YOUR ANSWER");
  await row.getByRole("button", { name: "harbor-api, 1 waiting on you" }).waitFor();
  assert.deepEqual(await chips(row), start);
  // A project outside the row joins it at the front.
  await row.getByRole("button", { name: "More projects" }).tap();
  await page.locator('[data-project-row="river-maps"]').tap();
  await row.locator('[data-project-chip="river-maps"][aria-current=true]').waitFor();
  assert.deepEqual(await chips(row), ["", "river-maps", ...start.slice(1)]);
  await bar.getByRole("button", { name: "Home", exact: true }).tap();
  await page.waitForFunction(() => document.querySelectorAll("[data-project-chip]")[4]?.dataset.projectChip === "river-maps");
  const sorted = await chips(row);
  assert.deepEqual(new Set(sorted.slice(1, 4)), new Set([FIRST, SECOND, "harbor-api"]));
  assert.deepEqual(sorted.slice(4), ["river-maps", "seed-vault", "moss-notes", "anchor-cli"]);
});

test("the row and the bar step aside for the keyboard and return when it closes, focus or not", browserTest, async t => {
  const { page, bar, row } = await openPhone(t, { width: 320, height: 568, hash: "project=PROJECT&level=tasks" });
  await row.waitFor();
  const answer = page.getByRole("textbox", { name: /^Answer/ }).first();
  await answer.tap();
  assert.equal(await bar.count(), 1, "focus alone keeps the bar");
  // Chromium headless has no soft keyboard, so the window takes the height one would leave.
  await page.setViewportSize({ width: 320, height: 308 });
  await bar.waitFor({ state: "detached" });
  assert.equal(await row.count(), 0);
  await page.setViewportSize({ width: 320, height: 568 });
  await bar.waitFor();
  assert.equal(await answer.evaluate(node => node === document.activeElement), true, "the box keeps its focus");
  await row.waitFor();
});

test("with one project left the row goes and the bar stays", browserTest, async t => {
  const { page, bar, row } = await openPhone(t, { moreProjects: [] });
  await row.locator(`[data-project-chip="${SECOND}"]`).waitFor();
  const status = await page.evaluate(async project => (await fetch("/api/close", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project }) })).status, SECOND);
  assert.ok(status < 300, "closed: " + status);
  await row.waitFor({ state: "detached" });
  assert.equal(await bar.getByRole("button").count(), 4);
});

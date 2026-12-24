// From inside a live thread: another live thread, the next one waiting on the operator, and back, across projects, each in a fixed number of taps.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic, broadcastTopic, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const HOUR = 3_600_000;
const PLAN = [
  ["decision-first", "Speed up the test run", "working"], ["decision-first", "Fix login redirect loop", "waiting"],
  ["harbor-api", "Add rate limits", "waiting"], ["harbor-api", "Trim the image", "idle"], ["lantern-web", "Shrink the page bundle", "working"],
];

/** Threads of live fake sessions in three projects, on a page of this width. */
async function open(t, width, plan = PLAN) {
  const threads = plan.map(([project, title, state], index) => {
    const sid = "switch-" + index, address = "claude#" + sessionLabel(sid);
    return { id: "th_" + String(index + 1).padStart(16, "0"), project, title, state, sid, address, sessions: [address], leadSession: address, status: state === "idle" ? "settled" : "active", createdAt: Date.now() - HOUR, updatedAt: Date.now() - HOUR };
  });
  const f = await phoneFixture({ threads: true, moreProjects: ["harbor-api", "lantern-web"], moreThreads: threads });
  t.after(() => f.close());
  // Only the threads above are live.
  for (const own of f.threads) Object.assign(own, { status: "archived", sessions: [], leadSession: "" });
  for (const { project, address, sid, title, state } of threads) {
    writeState(join(f.stateDir, project, "registry", address + ".json"), { id: address, sessionId: sid, harness: "claude", cwd: "/tmp", name: title, seenAt: Date.now() - (state === "idle" ? 2 * HOUR : 0), ...(state !== "idle" && { pid: process.pid, pidStart: processStart(process.pid) }) });
    const session = address.split("#")[1];
    if (state === "working") f.inject(activityTopic(project), buildActivity({ project, peer: "claude", session }, "claude", { type: "tool_call", tool: "Bash", callId: sid, input: { command: "npm test" } }, new Date().toISOString()).message);
    if (state === "waiting") f.inject(broadcastTopic(project), JSON.stringify({ v: 1, kind: "approval", from: "claude", harness: "claude", session, id: "a1b2c3d4e5f" + sid.at(-1), tool: "Bash", summary: "git push", expiresAt: Date.now() + HOUR }));
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const phone = width < 768, page = await (await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone })).newPage();
  await page.goto(f.url + "/#home");
  await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
  const line = page.getByRole("region", { name: "Live threads" });
  const at = title => page.waitForFunction(id => new URLSearchParams(location.hash.slice(1)).get("thread") === id, threads.find(row => row.title === title).id);
  const go = async title => {
    const { project, id } = threads.find(row => row.title === title);
    await page.evaluate(hash => { location.hash = hash; }, new URLSearchParams({ project, level: "thread", thread: id }).toString());
    await at(title);
  };
  return { f, page, phone, line, at, go, tap: target => phone ? target.tap() : target.click(), list: page.getByRole("dialog", { name: "Live threads" }), next: page.getByRole("button", { name: /^Next waiting/ }) };
}

for (const width of [390, 1440]) {
  test(`at ${width}px another live thread takes two taps, the next waiting one takes one, and Back returns in one`, browserTest, async t => {
    const { page, phone, line, at, go, tap, list, next } = await open(t, width);
    await go("Speed up the test run");
    const counts = line.getByRole("button", { name: "2 waiting · 2 working" });
    await tap(counts);
    const rows = list.locator("[data-fleet-thread]");
    assert.deepEqual((await list.getByRole("heading", { level: 3 }).allInnerTexts()), ["Waiting on you", "Working"]);
    assert.equal(await rows.count(), 4, "every live thread of every project, and no idle one");
    assert.match(await list.locator("[aria-current=page]").innerText(), /Speed up the test run[\s\S]*Open now/);
    if (phone) for (const row of await rows.all()) assert.ok((await row.boundingBox()).height >= 44);
    await tap(rows.filter({ hasText: "Shrink the page bundle" }));
    await at("Shrink the page bundle");
    await list.waitFor({ state: "detached" });
    const back = () => phone ? tap(page.locator("main > header").getByRole("button", { name: /^Back/ })) : page.goBack();
    await back();
    await at("Speed up the test run");

    assert.equal(await next.getAttribute("title"), "Fix login redirect loop, decision-first", "it says where it goes");
    await tap(next);
    await at("Fix login redirect loop");
    await page.locator('[data-next-waiting][title="Add rate limits, harbor-api"]').waitFor();
    await tap(next);
    await at("Add rate limits");
    await back();
    await at("Fix login redirect loop");
  });

  test(`at ${width}px the line hides with no other live thread, and the project's menu stays put`, browserTest, async t => {
    const { page, line, go } = await open(t, width, [["decision-first", "Speed up the test run", "working"], ["harbor-api", "Trim the image", "idle"]]);
    const menu = page.getByRole("navigation", { name: /^Pages of/ });
    await go("Trim the image");
    await line.waitFor();
    const withLine = await menu.boundingBox();
    await go("Speed up the test run");
    await line.waitFor({ state: "detached" });
    assert.deepEqual(await menu.boundingBox(), withLine);
  });
}

test("on a phone, a tap while the list still slides in opens that thread", browserTest, async t => {
  const { page, line, at, go, list } = await open(t, 390);
  await go("Speed up the test run");
  await line.getByRole("button", { name: "2 waiting · 2 working" }).tap();
  const row = list.locator("[data-fleet-thread]").filter({ hasText: "Add rate limits" });
  // A locator's tap waits for the slide to end; a finger does not.
  const box = await row.evaluate(async node => {
    for (;;) { const { x, y, height } = node.getBoundingClientRect(); if (y + height < innerHeight) return { x: x + 40, y: y + height / 2 }; await new Promise(requestAnimationFrame); }
  });
  await page.touchscreen.tap(box.x, box.y);
  await at("Add rate limits");
});

test("by keyboard, Enter opens the list, Escape closes it and focus returns to the line", browserTest, async t => {
  const { page, line, go, list } = await open(t, 1440);
  await go("Speed up the test run");
  const button = line.getByRole("button", { name: /^\d+ waiting/ });
  await button.focus();
  await page.keyboard.press("Enter");
  await list.waitFor();
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  assert.equal(await button.evaluate(node => node === document.activeElement), true);
});

test("on a phone, the list's Close takes a tap over 44px, and focus returns to the line", browserTest, async t => {
  const { page, line, go, list } = await open(t, 390);
  await go("Speed up the test run");
  const button = line.getByRole("button", { name: "2 waiting · 2 working" });
  await button.tap();
  const close = list.getByRole("button", { name: "Close" });
  await close.tap({ trial: true });
  // Chromium moves a near miss onto the button, so the hit area is read from the page.
  assert.equal(await close.evaluate(node => { const { x, y, height } = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(x - 6, y + height / 2)); }), true);
  await close.tap();
  await list.waitFor({ state: "detached" });
  assert.equal(await button.evaluate(node => node === document.activeElement), true);
});

// "Tell me when done" answers the tap at once, at 360 and 1280 px: shown in one frame, taken back on a refusal or a failed save.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { selectionHash } from "../web/lib/selection.js";
import { readWatches, watchFile } from "../web/server/thread-watch.ts";
import { fixturePush, keepWorking, stubPush } from "./helpers/push-browser.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const WORKING = "th_00000000000000a1";
const OTHER = "th_00000000000000a2";
const WAIT = { timeout: 30_000 };
const FRAME_MS = 100;
const NAME = "Tell me when this finishes";
const CONFIRMED = "You'll get a notification when this finishes";
const BLOCKED = "Notifications are blocked for this site, so this cannot tell you.";
const SIZES = [["360 px", { width: 360, height: 780 }], ["1280 px", { width: 1280, height: 800 }]];

// A page whose GETs and POSTs of the watch each pass through a handler the test can swap.
async function openPage(t, viewport) {
  const fixture = await phoneFixture({ threads: 3, peers: "claude,codex", push: fixturePush(t) });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport });
  await stubPush(context);
  const page = await context.newPage();
  const on = { get: route => route.continue(), post: route => route.continue() };
  await page.route(/\/api\/thread-watch/, route => (route.request().method() === "POST" ? on.post : on.get)(route));
  const button = page.getByRole("button", { name: NAME, exact: true });
  return {
    fixture, page, button, on,
    pressed: () => button.getAttribute("aria-pressed"),
    stored: () => Object.keys(readWatches(watchFile(fixture.stateDir))[fixture.project] || {}),
    async open() {
      keepWorking(fixture);
      await page.goto(fixture.url + "/#" + selectionHash({ project: fixture.project, level: "thread", thread: WORKING }));
      await page.reload();
      await button.waitFor(WAIT);
    },
  };
}

// Requests stop here until release(); taken resolves at the first.
function gate() {
  const opened = Promise.withResolvers();
  const taken = Promise.withResolvers();
  return { taken: taken.promise, release: opened.resolve, hold: async route => { taken.resolve(); await opened.promise; await route.continue(); } };
}

// Milliseconds from the tap to the first painted frame with that state.
const tapToFrame = (button, state) => button.evaluate((node, want) => new Promise(resolve => {
  const from = performance.now();
  const look = () => node.getAttribute("aria-pressed") === want || performance.now() - from > 5_000 ? resolve(performance.now() - from) : requestAnimationFrame(look);
  node.click();
  requestAnimationFrame(look);
}), state);

for (const [width, viewport] of SIZES) {
  test(`a slow save does not delay the button, and the sentence waits for it, at ${width}`, browserTest, async t => {
    const { page, button, on, stored, open } = await openPage(t, viewport);
    await open();
    const place = () => button.evaluate(node => [node, node.querySelector("svg"), document.querySelector("#composer-destination")].map(item => { const { x, y, width: w, height } = item.getBoundingClientRect(); return [x, y, w, height]; }));
    const before = await place();
    const save = gate();
    on.post = save.hold;
    const ms = await tapToFrame(button, "true");
    assert.ok(ms < FRAME_MS, `shown after ${ms} ms`);
    assert.equal(await button.innerText(), "Will tell you");
    assert.deepEqual(await place(), before, "nothing moved");
    await save.taken;
    assert.equal(await page.getByText(CONFIRMED).count(), 0, "no sentence before the save");
    assert.deepEqual(stored(), []);
    save.release();
    await page.getByText(CONFIRMED).waitFor(WAIT);
    assert.deepEqual(stored(), [WORKING]);

    const stop = gate();
    on.post = stop.hold;
    assert.ok(await tapToFrame(button, "false") < FRAME_MS);
    assert.equal(await button.innerText(), "Tell me when done");
    await stop.taken;
    stop.release();
    await page.getByText(CONFIRMED).waitFor({ state: "detached", ...WAIT });
    assert.deepEqual(stored(), []);
  });
}

test("the menu entry turns at once too", browserTest, async t => {
  const { fixture, page, on } = await openPage(t, SIZES[0][1]);
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.getByRole("button", { name: "Threads", exact: true }).click(WAIT);
  const trigger = page.locator(`[data-thread-menu="${WORKING}"]`);
  await trigger.waitFor(WAIT);
  keepWorking(fixture);
  const save = gate();
  on.post = save.hold;
  await trigger.click(WAIT);
  await page.getByRole("menuitem", { name: NAME }).click(WAIT);
  await save.taken;
  await trigger.click(WAIT);
  await page.getByRole("menuitem", { name: "Stop waiting for this" }).waitFor({ timeout: 5_000 });
  save.release();
  await page.getByText(CONFIRMED).waitFor(WAIT);
});

test("a refused permission takes the button back with one line, and the prompt opens from the tap", browserTest, async t => {
  const { page, button, on, pressed, stored, open } = await openPage(t, SIZES[0][1]);
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "default" });
    Notification.requestPermission = () => { window.promptedIn = window.event?.type; return new Promise(resolve => { window.answerPrompt = resolve; }); };
  });
  let posts = 0;
  on.post = route => { posts++; return route.continue(); };
  await open();
  await button.click();
  assert.equal(await page.evaluate(() => window.promptedIn), "click");
  assert.equal(await pressed(), "true", "on while the browser asks");
  await page.evaluate(() => window.answerPrompt("denied"));
  await page.getByText(BLOCKED).waitFor(WAIT);
  assert.equal(await pressed(), "false");
  assert.equal(await page.locator("[data-sonner-toast]").count(), 1);
  assert.equal(posts, 0);
  assert.deepEqual(stored(), []);
});

test("a failed save takes the button back and says why", browserTest, async t => {
  const { page, button, on, pressed, open } = await openPage(t, SIZES[0][1]);
  await open();
  const answer = Promise.withResolvers();
  on.post = async route => { await answer.promise; await route.fulfill({ status: 500, json: { error: "The disk is full" } }); };
  assert.ok(await tapToFrame(button, "true") < FRAME_MS);
  answer.resolve();
  await page.getByText("The disk is full").waitFor(WAIT);
  assert.equal(await pressed(), "false");
  assert.equal(await button.innerText(), "Tell me when done");
  assert.equal(await page.getByText(CONFIRMED).count(), 0);
});

test("fast taps end in the last one, on screen and on the server", browserTest, async t => {
  const { page, button, on, pressed, stored, open } = await openPage(t, SIZES[0][1]);
  await open();
  const sent = [];
  const first = gate();
  // The first save is held, so a save that did not wait for it would reach the server before it.
  on.post = route => { sent.push(route.request().postDataJSON().watch); return sent.length === 1 ? first.hold(route) : route.continue(); };
  await button.click();
  await first.taken;
  await button.click();
  assert.equal(await pressed(), "false");
  const stopped = page.waitForResponse(res => res.request().method() === "POST" && res.request().postDataJSON()?.watch === false, WAIT);
  first.release();
  await stopped;
  assert.deepEqual(sent, [true, false]);
  assert.equal(await pressed(), "false");
  assert.deepEqual(stored(), []);
  assert.equal(await page.getByText(CONFIRMED).count(), 0, "a replaced tap says nothing");
});

test("a late first read and the refresh leave a tap alone while it is saved", browserTest, async t => {
  const { page, button, on, pressed, open } = await openPage(t, SIZES[0][1]);
  const read = Promise.withResolvers();
  const old = route => route.fulfill({ json: { threads: [OTHER] } });
  on.get = async route => { await read.promise; await old(route); };
  await open();
  const save = gate();
  on.post = save.hold;
  await button.click();
  await save.taken;
  const answered = () => page.waitForResponse(res => res.url().includes("/api/thread-watch?"), WAIT);
  const late = answered();
  read.resolve();
  await late;
  assert.equal(await pressed(), "true", "after the late first read");
  await answered();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await pressed(), "true", "after the refresh");
  save.release();
  await page.getByText(CONFIRMED).waitFor(WAIT);
  assert.equal(await pressed(), "true");
});

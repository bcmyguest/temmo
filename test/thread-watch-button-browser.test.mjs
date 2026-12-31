// "Tell me when this finishes" inside an open thread, at 390 px and at desktop width: off, on, refused, stopped, and the composer's height.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { selectionHash } from "../web/lib/selection.js";
import { readWatches, watchFile } from "../web/server/thread-watch.ts";
import { PHONE, fixturePush, keepWorking, stubPush } from "./helpers/push-browser.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const WORKING = "th_00000000000000a1";
const IDLE = "th_00000000000000a2";
const WAIT = { timeout: 30_000 };
const NAME = "Tell me when this finishes";
const CONFIRMED = "You'll get a notification when this finishes";
const BLOCKED = "Notifications are blocked for this site, so this cannot tell you.";

async function openPage(t, viewport, { blocked = false } = {}) {
  const fixture = await phoneFixture({ threads: 3, peers: "claude,codex", push: fixturePush(t) });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport });
  await stubPush(context);
  if (blocked) await context.addInitScript(() => { Object.defineProperty(Notification, "permission", { get: () => "denied" }); Notification.requestPermission = async () => "denied"; });
  const page = await context.newPage();
  const go = async selection => {
    await page.goto(fixture.url + "/#" + selectionHash({ project: fixture.project, ...selection }));
    await page.reload();
    await page.locator("#composer").waitFor(WAIT);
  };
  return {
    fixture, page, go,
    lead: fixture.threads[0].leadSession,
    button: page.getByRole("button", { name: NAME, exact: true }),
    stored: () => Object.keys(readWatches(watchFile(fixture.stateDir))[fixture.project] || {}),
    posted: () => page.waitForResponse(res => res.url().endsWith("/api/thread-watch") && res.request().method() === "POST", WAIT),
  };
}

const composerHeight = page => page.locator("form:has(#composer)").evaluate(form => form.getBoundingClientRect().height);

for (const [width, viewport] of [["390 px", PHONE], ["desktop width", { width: 1280, height: 800 }]]) {
  test(`a working thread shows the button in both views, and one tap turns it on or off, at ${width}`, browserTest, async t => {
    const { fixture, page, go, lead, button, stored, posted } = await openPage(t, viewport);
    for (const selection of [{ level: "thread", thread: WORKING }, { level: "session", session: lead }]) {
      keepWorking(fixture);
      await go(selection);
      await button.waitFor(WAIT);
      assert.equal(await button.count(), 1, "one button, not one per place");
      assert.equal(await button.getAttribute("aria-pressed"), "false");
      assert.equal(await button.innerText(), "Tell me when done");
      const box = await button.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, "a 44 px touch target");
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, "on the screen");

      const height = await composerHeight(page);
      const asked = posted();
      await button.click();
      assert.equal((await asked).status(), 200);
      await page.getByText(CONFIRMED).waitFor(WAIT);
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      assert.deepEqual(stored(), [WORKING]);

      const cleared = posted();
      await button.click();
      await cleared;
      await page.getByText(CONFIRMED).waitFor({ state: "detached", ...WAIT });
      assert.equal(await button.getAttribute("aria-pressed"), "false", "it stays, off, while the thread works");
      assert.deepEqual(stored(), []);

      await button.evaluate(node => { node.style.display = "none"; });
      assert.equal(await composerHeight(page), height, "the button adds no height to the composer");
    }
  });
}

test("a tap keeps the composer's focus and draft, and typing leaves the bell on screen", browserTest, async t => {
  const { fixture, page, go, lead, button, posted } = await openPage(t, PHONE);
  keepWorking(fixture);
  await go({ level: "session", session: lead });
  await button.waitFor(WAIT);
  const lineTop = () => page.locator("#composer-destination").evaluate(node => node.getBoundingClientRect().top);
  const top = await lineTop();
  await page.locator("#composer").fill("Also check the light theme");
  await page.locator("#composer").focus();
  assert.equal(await lineTop(), top, "typing moves neither the destination nor the composer");
  const asked = posted();
  await button.click();
  await asked;
  assert.equal(await page.evaluate(() => document.activeElement.id), "composer", "the phone keyboard stays open");
  assert.equal(await page.locator("#composer").inputValue(), "Also check the light theme");
  const box = await button.boundingBox();
  assert.ok(box.width >= 44 && box.x + box.width <= PHONE.width, "still a target beside the Send now warning");
});

test("blocked notifications say so and store nothing", browserTest, async t => {
  const { fixture, page, go, button, stored } = await openPage(t, PHONE, { blocked: true });
  keepWorking(fixture);
  await go({ level: "thread", thread: WORKING });
  await button.click(WAIT);
  await page.getByText(BLOCKED).waitFor(WAIT);
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  assert.equal(await page.getByText(CONFIRMED).count(), 0);
  assert.deepEqual(stored(), []);
});

test("a stopped thread shows the button only while it is watched", browserTest, async t => {
  const { page, go, button } = await openPage(t, PHONE);
  await go({ level: "thread", thread: IDLE });
  await page.getByRole("navigation", { name: "Agents in this thread" }).waitFor(WAIT);
  assert.equal(await button.count(), 0, "an idle thread offers nothing to wait for");
  // The page's answer alone holds the watch, so the server's own sweep cannot clear it mid-test.
  await page.route("**/api/thread-watch?*", route => route.fulfill({ json: { threads: [IDLE] } }));
  await page.reload();
  await button.waitFor(WAIT);
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await page.unroute("**/api/thread-watch?*");
  await button.click();
  await button.waitFor({ state: "detached", ...WAIT });
});

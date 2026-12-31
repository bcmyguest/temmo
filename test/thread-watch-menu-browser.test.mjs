// "Tell me when this finishes" in the browser at 390 px: the menu entry, the open thread's bell, Stop waiting, and an idle thread with no entry.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { selectionHash } from "../web/lib/selection.js";
import { readWatches, watchFile } from "../web/server/thread-watch.ts";
import { PHONE, fixturePush, keepWorking, stubPush } from "./helpers/push-browser.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const WORKING = "th_00000000000000a1";
const IDLE = "th_00000000000000a2";
const WAIT = { timeout: 30_000 };

test("a working thread offers the watch, the bell and the menu clear it, and an idle thread has no entry", browserTest, async (t) => {
  const push = fixturePush(t);
  const fixture = await phoneFixture({ threads: 3, peers: "claude,codex", push });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: PHONE, colorScheme: "dark" });
  await stubPush(context);
  const page = await context.newPage();
  const stored = () => Object.keys(readWatches(watchFile(fixture.stateDir))[fixture.project] || {});
  const posted = () => page.waitForResponse(res => res.url().endsWith("/api/thread-watch") && res.request().method() === "POST", WAIT);
  const trigger = thread => page.locator(`[data-thread-menu="${thread}"]`);
  const ask = page.getByRole("menuitem", { name: "Tell me when this finishes" });
  const stop = page.getByRole("menuitem", { name: "Stop waiting for this" });
  const bell = page.getByRole("button", { name: "Tell me when this finishes" });
  const threadList = async () => {
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    await page.getByRole("button", { name: "Threads", exact: true }).click(WAIT);
    await trigger(WORKING).waitFor(WAIT);
  };
  const openThread = async () => {
    await page.goto(fixture.url + "/#" + selectionHash({ project: fixture.project, level: "thread", thread: WORKING }));
    await page.reload();
  };

  await threadList();
  await trigger(IDLE).click(WAIT);
  await page.getByRole("menuitem", { name: "Rename…" }).waitFor(WAIT);
  assert.equal(await ask.count(), 0, "an idle thread offers no watch");
  await page.keyboard.press("Escape");

  keepWorking(fixture);
  await trigger(WORKING).click(WAIT);
  const asked = posted();
  await ask.click(WAIT);
  assert.equal((await asked).status(), 200);
  assert.deepEqual(stored(), [WORKING], "the server holds the request");
  assert.equal(push.subscriptions().length, 1, "asking subscribed this browser");

  await openThread();
  await bell.waitFor(WAIT);
  assert.equal(await bell.getAttribute("aria-pressed"), "true");
  const box = await bell.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, "the bell is a 44 px touch target");
  assert.ok(box.x >= 0 && box.x + box.width <= PHONE.width, "the bell is on the screen");

  const cleared = posted();
  await bell.click();
  await cleared;
  await page.locator('[aria-label="Tell me when this finishes"][aria-pressed="false"]').waitFor(WAIT);
  assert.deepEqual(stored(), []);

  await threadList();
  keepWorking(fixture);
  await trigger(WORKING).click(WAIT);
  const again = posted();
  await ask.click(WAIT);
  await again;
  await trigger(WORKING).click(WAIT);
  const canceled = posted();
  await stop.click(WAIT);
  await canceled;
  assert.deepEqual(stored(), [], "the menu's Stop waiting clears it");
});

// A thread list that arrives after a session chat is ready never opens the panel over a phone's chat; a wide screen still gets Diff.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { selectionHash } from "../web/lib/selection.js";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };
const DRAFT = "Half a sentence";

/** Opens the lead session's chat, by a link without a tab or by a tap on its card, ready for typing, while the server still lists no threads. */
async function openBeforeThreads(t, width, { tap = false } = {}) {
  const fixture = await phoneFixture({ threads: true, holdThreads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 844 }, hasTouch: width < 600 });
  const [lead] = fixture.threads[0].sessions;
  await page.goto(`${fixture.url}/#${selectionHash({ project: fixture.project, level: "session", ...(tap ? {} : { harness: "claude", session: lead }) })}`);
  if (tap) await page.locator(`li[data-session="${lead}"] button`).first().tap();
  await page.locator("#composer:not([readonly])").waitFor();
  assert.equal(await threadLink(page).count(), 0, "the thread list is still held back");
  return { fixture, page };
}

function threadLink(page) { return page.locator('header button[aria-label^="Open the thread chat"]'); }

/** Lists the threads, waits until the page has them, then lets its effects and a hash change they make draw. */
async function threadsArrive({ fixture, page }) {
  fixture.releaseThreads();
  await threadLink(page).waitFor({ state: "attached" });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(() => requestAnimationFrame(() => setTimeout(done))))));
}

async function expectChatUncovered(page) {
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).has("tab"), false, "the link gained no panel tab");
  assert.equal(await page.locator('[role="dialog"]').count(), 0, "no sheet opened");
  assert.equal(await page.locator("#composer").evaluate(box => box.closest("[inert]") === null), true, "the message box is reachable");
}

test("a late thread list leaves a phone draft and its focus alone, and the panel button still opens Diff", browserTest, async t => {
  const view = await openBeforeThreads(t, 390);
  const { page } = view;
  await page.locator("#composer").tap();
  await page.keyboard.type(DRAFT);
  await threadsArrive(view);
  await expectChatUncovered(page);
  await page.keyboard.type(" more");
  assert.equal(await page.locator("#composer").inputValue(), DRAFT + " more");
  await page.getByRole("button", { name: "Open panel" }).tap();
  await page.getByRole("dialog", { name: "Thread panel" }).getByRole("tab", { name: "Diff", selected: true }).waitFor();
});

test("a late thread list opens no sheet over a phone chat that was only touched", browserTest, async t => {
  const view = await openBeforeThreads(t, 390);
  await view.page.touchscreen.tap(195, 300);
  await threadsArrive(view);
  await expectChatUncovered(view.page);
});

test("a late thread list opens no sheet over an idle phone chat", browserTest, async t => {
  const view = await openBeforeThreads(t, 390);
  await threadsArrive(view);
  await expectChatUncovered(view.page);
});

test("a phone card tapped before the thread list loads still opens Diff when it arrives", browserTest, async t => {
  const view = await openBeforeThreads(t, 390, { tap: true });
  await threadsArrive(view);
  await view.page.getByRole("dialog", { name: "Thread panel" }).getByRole("tab", { name: "Diff", selected: true }).waitFor();
});

test("a phone chat opened by a tap and then touched stays uncovered", browserTest, async t => {
  const view = await openBeforeThreads(t, 390, { tap: true });
  await view.page.touchscreen.tap(195, 300);
  await threadsArrive(view);
  await expectChatUncovered(view.page);
});

test("a late thread list still opens the Diff column on a wide screen", browserTest, async t => {
  const view = await openBeforeThreads(t, 1440);
  await threadsArrive(view);
  await view.page.getByRole("complementary", { name: "Thread panel" }).getByRole("tab", { name: "Diff", selected: true }).waitFor();
});

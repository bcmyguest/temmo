// A long chat draws its newest messages first and adds the older ones after, without moving what the reader looks at.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { activityTopic, broadcastTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const POSTS = 70;
// The fixture's own question comes before them, and the reply after.
const TOTAL = POSTS + 2;
const ROWS = "[data-message-id]";
const size = { width: 390, height: 844 };

/** A project chat of POSTS posts whose newest replies to the oldest, open on a page that adds older messages only on `step`. */
async function open(t, at = () => "") {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const thread = fixture.threads.find(item => item.title === "UI redesign");
  const [from, session] = thread.sessions[0].split("#");
  const post = (body, fields) => fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "msg", from, session, to: "all", body, ...fields }));
  const ids = [];
  for (let index = 0; index < POSTS; index++) ids.push((await post(`Post ${index}.\n\n${"More words. ".repeat(index % 5 * 12)}`)).id);
  ids.push((await post("The last word.", { replyTo: ids[0] })).id);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: size });
  await page.addInitScript(() => {
    const held = [];
    window.requestIdleCallback = run => held.push(run);
    window.cancelIdleCallback = id => { held[id - 1] = undefined; };
    window.step = () => { for (const [index, run] of held.entries()) { held[index] = undefined; run?.(); } };
  });
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=project${at(ids)}`);
  await page.getByText("The last word.").first().waitFor();
  return { page, ids, fixture, thread, rows: () => page.locator(ROWS).count() };
}

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
/** Adds older messages until every one is drawn; answers how many steps it took. */
async function addAll(page, rows) {
  let steps = 0;
  for (; await rows() < TOTAL; steps++) {
    const before = await rows();
    await page.evaluate(() => window.step());
    await page.waitForFunction(([css, count]) => document.querySelectorAll(css).length > count, [ROWS, before]);
    await frames(page);
  }
  return steps;
}
const fromEnd = page => page.locator(ROWS).last().evaluate(row => { const list = row.closest(".overflow-y-auto"); return Math.round(list.scrollHeight - list.clientHeight - list.scrollTop); });
const top = (page, id) => page.locator(`[data-message-id="${id}"]`).evaluate(row => Math.round(row.getBoundingClientRect().top - row.closest(".overflow-y-auto").getBoundingClientRect().top));

test("a long chat opens on its newest messages, stays there while the older ones come, and draws them all", browserTest, async t => {
  const { page, ids, rows } = await open(t);
  const first = await rows();
  assert.ok(first >= 12 && first < TOTAL / 2, "drawn first: " + first);
  assert.ok(await fromEnd(page) <= 1, "opens at the newest message");
  assert.ok(await addAll(page, rows) > 1);
  assert.ok(await fromEnd(page) <= 1, "still at the newest message");
  assert.deepEqual(await page.locator(ROWS).evaluateAll(list => list.map(row => row.dataset.messageId).slice(1)), ids);
});

test("a reader who scrolled up keeps their place while older messages come in above", browserTest, async t => {
  const { page, rows } = await open(t);
  await page.mouse.move(size.width / 2, size.height / 2);
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(css => { const list = document.querySelector(css).closest(".overflow-y-auto"); return list.scrollHeight - list.clientHeight - list.scrollTop > 200; }, ROWS);
  await frames(page);
  const seen = await page.locator(ROWS).evaluateAll(list => list.find(row => row.getBoundingClientRect().top > 200).dataset.messageId);
  const before = await top(page, seen);
  await addAll(page, rows);
  const after = await top(page, seen);
  assert.ok(Math.abs(after - before) <= 1, `the message moved from ${before} to ${after}`);
});

test("a quote's link to a message not drawn yet goes there once it is", browserTest, async t => {
  const { page, ids, rows } = await open(t);
  assert.equal(await page.locator(`[data-message-id="${ids[0]}"]`).count(), 0, "the replied message is not drawn yet");
  await page.locator(`[data-quote="${ids[0]}"]`).click();
  await addAll(page, rows);
  const at = await top(page, ids[0]);
  assert.ok(at >= 0 && at < size.height / 2, "the replied message is on screen: " + at);
});

test("a search result draws its message at once, wherever it is", browserTest, async t => {
  const { page, ids } = await open(t, all => "&at=" + all[POSTS / 2]);
  await page.locator(`[data-found][data-message-id="${ids[POSTS / 2]}"], [data-message-id="${ids[POSTS / 2]}"] [data-found]`).first().waitFor();
  const at = await top(page, ids[POSTS / 2]);
  assert.ok(at >= 0 && at < size.height, "the message is on screen: " + at);
});

test("opening an unread thread marks it read before its older rows are drawn", browserTest, async t => {
  const { page, fixture, thread } = await open(t);
  await page.setViewportSize({ width: 1280, height: 800 });
  const [from, session] = thread.sessions[0].split("#");
  for (let index = 0; index < POSTS; index++) fixture.inject(activityTopic(fixture.project), JSON.stringify({ v: 1, kind: "activity", from, session, harness: from, type: "text", output: "Step " + index }));
  const row = page.locator("li").filter({ has: page.locator(`[data-thread-menu="${thread.id}"]`) }).last();
  await row.locator("[data-unread]").waitFor();
  const seen = page.waitForRequest(request => request.url().endsWith("/api/thread") && request.postDataJSON().op === "seen");
  await row.locator(`[data-thread="${thread.id}"]`).click();
  assert.equal((await seen).postDataJSON().thread, thread.id);
  await row.locator("[data-unread]").waitFor({ state: "detached" });
});

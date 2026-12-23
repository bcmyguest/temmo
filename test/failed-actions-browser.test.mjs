// A failed or refused action in the console: a red alert that stays until dismissed or retried, never the grey success line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { buildActivity } from "../lib/activity.ts";
import { activityTopic } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

async function open(t, width, hash) {
  const fixture = await phoneFixture({ threads: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 800 }, reducedMotion: "reduce" });
  await page.goto(fixture.url + "/#" + hash.replace("PROJECT", "project=" + fixture.project));
  return { fixture, page };
}

/** Answers the next `times` posts to a route without reaching the server. */
const answer = (page, path, status, json, times = 1) => page.route("**/api/" + path, route => route.fulfill({ status, json }), { times });
const failures = page => page.locator("[data-action-failure]");

async function threadAction(page, fixture, name) {
  await page.locator(`[data-thread-menu="${fixture.threads[1].id}"]`).first().click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

test("a refusal the server sends as a success is an alert with its reason", browserTest, async (t) => {
  const { page } = await open(t, 1440, "level=inbox");
  const refusal = { status: "Refused", why: "the thread has no branch to open a PR from" };
  await answer(page, "approve", 201, refusal);
  await answer(page, "a2ui", 201, refusal);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const alert = page.getByRole("alert").filter({ hasText: refusal.why });
  await alert.waitFor();
  assert.equal(await page.getByRole("status").filter({ hasText: "Refused" }).count(), 0);
  const [border, muted] = await alert.evaluate(node => {
    const probe = document.createElement("i");
    probe.className = "border-border";
    document.body.append(probe);
    const plain = getComputedStyle(probe).borderTopColor;
    probe.remove();
    return [getComputedStyle(node).borderTopColor, plain];
  });
  assert.notEqual(border, muted, "the alert has the error border");
});

test("a failure outlives other successes, and Dismiss removes it and keeps the keyboard's place", browserTest, async (t) => {
  const { fixture, page } = await open(t, 1440, "PROJECT&level=project");
  await answer(page, "thread", 404, { error: "Unknown thread" }, 2);
  await threadAction(page, fixture, "Settle");
  await failures(page).getByText("Unknown thread", { exact: true }).waitFor();
  await page.unroute("**/api/thread");
  await answer(page, "clear-history", 200, { status: "Chat cleared" });
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: `Clear the ${fixture.project} chat` }).click();
  const success = page.getByRole("status").filter({ hasText: "Chat cleared" });
  await success.waitFor();
  await success.waitFor({ state: "hidden", timeout: scaled(12_000) });
  assert.equal(await failures(page).count(), 1, "the success and its end leave the failure alone");
  await failures(page).getByRole("button", { name: /^Dismiss/ }).press("Enter");
  await failures(page).waitFor({ state: "detached" });
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), "BODY");
});

test("Retry sends the same action again and clears the failure", browserTest, async (t) => {
  const { fixture, page } = await open(t, 1440, "PROJECT&level=project");
  const posts = [];
  await page.route("**/api/thread", route => {
    const body = route.request().postDataJSON();
    if (body.op !== "pin") return route.continue();
    posts.push(body);
    return posts.length === 1 ? route.fulfill({ status: 503, json: { error: "Messaging service unavailable" } }) : route.fulfill({ status: 200, json: { status: "Pinned" } });
  });
  await threadAction(page, fixture, "Pin");
  await failures(page).getByRole("button", { name: /^Retry/ }).click();
  await page.getByRole("status").filter({ hasText: "Pinned" }).waitFor();
  assert.equal(await failures(page).count(), 0);
  assert.deepEqual(posts[1], posts[0]);
});

test("a failed stop leaves with its turn, so its Retry never reaches the next one", browserTest, async (t) => {
  const { fixture, page } = await open(t, 1440, "PROJECT&level=project");
  const [peer, session] = fixture.address.split("#");
  const say = event => fixture.inject(activityTopic(fixture.project), buildActivity({ project: fixture.project, peer, session }, peer, event).message);
  // A turn the runner holds, so the menu offers Stop turn on the fixture's Claude session.
  writeOwned({ stateDir: fixture.stateDir, project: fixture.project }, { label: session, address: fixture.address, status: "running", harness: peer });
  say({ type: "prompt", input: "Check the contrast" });
  await page.goto("about:blank");
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=${peer}&session=${encodeURIComponent(fixture.address)}`);
  await answer(page, "interrupt", 503, { error: "The session runner is unavailable" });
  await page.getByRole("button", { name: "Session actions for " + fixture.address }).click();
  await page.getByRole("menuitem", { name: "Stop turn", exact: true }).click();
  await failures(page).getByRole("button", { name: "Retry: Turn not stopped" }).waitFor();
  await page.evaluate(() => { location.hash = "#level=inbox"; });
  await page.getByRole("region", { name: "Decision inbox" }).waitFor();
  say({ type: "stop", input: "turn ended" });
  await page.goBack();
  await failures(page).waitFor({ state: "detached" });
});

test("a phone's thread list shows the failure of its own action, inside the screen and with 44 px buttons", browserTest, async (t) => {
  const { fixture, page } = await open(t, 360, "PROJECT&level=project");
  await page.getByRole("button", { name: "Chat actions" }).click();
  await page.getByRole("menuitem", { name: "Threads", exact: true }).click();
  await page.route("**/api/thread", route => route.request().postDataJSON().op === "pin" ? route.abort() : route.continue());
  await threadAction(page, fixture, "Pin");
  await failures(page).waitFor();
  const seen = await failures(page).evaluate(node => ({ box: node.getBoundingClientRect().toJSON(), wide: innerWidth, high: innerHeight,
    buttons: [...node.querySelectorAll("button")].map(button => [button.offsetWidth, button.offsetHeight]) }));
  assert.ok(seen.box.left >= 0 && seen.box.right <= seen.wide && seen.box.top >= 0 && seen.box.bottom <= seen.high, JSON.stringify(seen));
  assert.equal(seen.buttons.length, 2);
  for (const size of seen.buttons) assert.ok(Math.min(...size) >= 44, JSON.stringify(size));
});

test("a failure that arrives after the operator moved on is still shown, with the place it came from", browserTest, async (t) => {
  const { fixture, page } = await open(t, 1440, "PROJECT&level=project");
  const release = Promise.withResolvers();
  await page.route("**/api/send", async route => { await release.promise; await route.fulfill({ status: 502, json: { error: "Messaging service unavailable" } }); });
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Lost words");
  const posted = page.waitForRequest("**/api/send");
  await page.getByRole("button", { name: /^Send · / }).click();
  await posted;
  await page.evaluate(() => { location.hash = "#level=inbox"; });
  await page.getByRole("region", { name: "Decision inbox" }).waitFor();
  release.resolve();
  await failures(page).filter({ hasText: fixture.project }).getByText("Messaging service unavailable", { exact: true }).waitFor();
});

test("a message held behind a terminal's draft is called neither sent nor failed", browserTest, async (t) => {
  const { page } = await open(t, 1440, "PROJECT&level=project");
  await answer(page, "send", 200, { sent: false, draftHeld: true });
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Held words");
  await page.getByRole("button", { name: /^Send · / }).click();
  await page.getByRole("button", { name: "Send anyway" }).waitFor();
  assert.equal(await page.getByRole("status").filter({ hasText: /^Sent/ }).count(), 0);
  assert.equal(await failures(page).count(), 0);
});

test("a phone's tasks sheet shows the failure of its own action", browserTest, async (t) => {
  const { page } = await open(t, 360, "PROJECT&level=project");
  await page.getByRole("button", { name: "Open tasks", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Thread panel" });
  await page.route("**/api/move-task", route => route.abort());
  await sheet.getByRole("button", { name: "Board", exact: true }).click();
  await sheet.getByRole("combobox", { name: "Move Mobile layout" }).first().selectOption("done");
  await sheet.locator("[data-action-failure]").getByText("Task not moved", { exact: true }).waitFor();
  assert.equal(await failures(page).count(), 1, "it shows in one place");
});

test("History and Teams each name what they load", browserTest, async (t) => {
  const { fixture, page } = await open(t, 1440, "level=home");
  await page.route("**/api/events?**", () => {});
  for (const [level, text] of [["compactions", "Loading history…"], ["patterns", "Loading teams…"]]) {
    await page.goto("about:blank");
    await page.goto(`${fixture.url}/#project=${fixture.project}&level=${level}`);
    await page.getByText(text, { exact: true }).waitFor();
    assert.equal(await page.getByText(/^Loading (sessions|conversation|patterns)…$/).count(), 0, level);
  }
});

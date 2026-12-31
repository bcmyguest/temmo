// What the operator sees between a tap on an answer and the server's word on it, on Decisions and in a chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const DOWN = { status: 503, json: { error: "Messaging service unavailable" } };
const APPROVAL = "abcdef123456";

async function open(t, hash, width = 360) {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const phone = width < 768;
  const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone, reducedMotion: "reduce" });
  await page.goto(fixture.url + "/#" + hash);
  return { fixture, page };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
/** Collects the bodies posted to a route; `reply` answers each one. */
async function posts(page, path, reply) {
  const bodies = [];
  await page.route("**/api/" + path, route => { bodies.push(route.request().postDataJSON()); return reply(route); });
  return bodies;
}
const decisions = page => page.getByRole("heading", { name: /^Waiting on you · / });
/** Clicks buttons by name inside one task of the page, so no frame passes between them. */
const tapTogether = (page, ...names) => page.evaluate(wanted => {
  const all = [...document.querySelectorAll("button")];
  for (const node of wanted.map(name => all.find(item => item.textContent.trim() === name))) node.click();
}, names);

test("a double tap sends once, and Deny right after Allow sends only Allow", browserTest, async t => {
  const { page } = await open(t, "level=inbox");
  const release = Promise.withResolvers();
  const sent = await posts(page, "approve", async route => { await release.promise; await route.fulfill({ status: 201, json: { status: "sent" } }); });
  await button(page, "Allow").waitFor();
  await tapTogether(page, "Allow", "Allow", "Deny");
  await page.getByText("Allowing…", { exact: true }).waitFor();
  assert.equal(await page.getByText(/^Allowed/).count(), 0, "nothing says Allowed before the server took it");
  release.resolve();
  await page.locator('[data-answer="accepted"]').getByText("Allowed once", { exact: true }).waitFor();
  assert.deepEqual(sent.map(body => body.decision), ["allow"]);
});

test("a surface in a chat sends once and keeps its height from tap to result", browserTest, async t => {
  const { page } = await open(t, "project=decision-second&level=project");
  const release = Promise.withResolvers();
  const sent = await posts(page, "a2ui", async route => { await release.promise; await route.fulfill({ status: 201, json: { status: "sent" } }); });
  const card = page.locator(`[data-surface="approval-${APPROVAL}"]`);
  await card.getByRole("button", { name: "Allow", exact: true }).waitFor();
  const height = () => card.evaluate(node => node.getBoundingClientRect().height);
  const before = await height();
  await tapTogether(page, "Allow", "Deny");
  await card.getByText("Allowing…", { exact: true }).waitFor();
  const waiting = await height();
  release.resolve();
  await card.getByText("Allowed once", { exact: true }).waitFor();
  assert.equal(sent.length, 1);
  for (const now of [waiting, await height()]) assert.ok(Math.abs(now - before) <= 1, `${before} -> ${now}`);
});

test("a stale state after the answer does not open the card again, and the counts leave it out", browserTest, async t => {
  const { fixture, page } = await open(t, "level=inbox");
  // The server never hears of the answer, so every later state still lists the request.
  const sent = await posts(page, "approve", route => route.fulfill({ status: 201, json: { status: "sent" } }));
  await decisions(page).getByText("Waiting on you · 2").waitFor();
  await button(page, "Allow").click();
  await page.getByText("Allowed once", { exact: true }).first().waitFor();
  await decisions(page).getByText("Waiting on you · 1").waitFor();
  await page.evaluate(() => { location.hash = "#project=decision-second&level=project"; });
  const card = page.locator(`[data-surface="approval-${APPROVAL}"]`);
  await card.getByText("Allowed once", { exact: true }).waitFor();
  assert.equal(await card.getByRole("button").count(), 0);
  assert.equal(sent.length, 1);
  assert.ok(fixture.url);
});

test("a failed answer opens the card again with the typed text and a reason on it", browserTest, async t => {
  const { page } = await open(t, "level=inbox");
  const sent = await posts(page, "reply", route => route.fulfill(DOWN));
  const field = page.getByRole("textbox", { name: "Answer", exact: true });
  await field.fill("Yes, with the wider margins");
  await button(page, "Answer").click();
  const line = page.locator("[data-card=question] [data-action-failure]");
  await line.getByText("Not sent: Messaging service unavailable. Try again.", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), "Yes, with the wider margins");
  assert.equal(await page.getByRole("status").filter({ hasText: "Not sent" }).count(), 1, "said once");
  await button(page, "Answer").click();
  await assert.doesNotReject(page.waitForFunction(() => document.querySelector("[data-card=question] [data-action-failure]")));
  assert.equal(sent.length, 2);
});

test("an answer given elsewhere closes the card and offers no other try", browserTest, async t => {
  const { fixture, page } = await open(t, "level=inbox");
  await posts(page, "approve", async route => {
    const denied = await route.fetch({ postData: { ...route.request().postDataJSON(), decision: "deny" } });
    assert.ok(denied.ok(), await denied.text());
    await route.continue();
  });
  await button(page, "Allow").click();
  await page.getByRole("status").filter({ hasText: /^Already (answered|closed)/ }).waitFor();
  assert.equal(await page.getByText("Try again").count(), 0);
  await button(page, "Allow").waitFor({ state: "detached" });
  assert.ok(fixture.url);
});

test("an answer nobody confirms is checked with the server before the card opens again", browserTest, async t => {
  const { page } = await open(t, "level=inbox");
  const order = [];
  page.on("request", request => { if (/\/api\/(events|reply)/.test(request.url())) order.push(new URL(request.url()).pathname.split("/").pop()); });
  await page.route("**/api/reply", () => {});
  const field = page.getByRole("textbox", { name: "Answer", exact: true });
  await field.fill("Yes");
  order.length = 0;
  await button(page, "Answer").click();
  await page.getByText("Not sent: Temmo did not answer in time. Try again.", { exact: true }).first().waitFor({ timeout: scaled(30_000) });
  assert.deepEqual(order, ["reply", "events"]);
  assert.equal(await field.inputValue(), "Yes");
});

test("the keyboard keeps its place when an answered card shows its result", browserTest, async t => {
  const { page } = await open(t, "level=inbox", 1280);
  await posts(page, "approve", route => route.fulfill({ status: 201, json: { status: "sent" } }));
  await button(page, "Allow").focus();
  await page.keyboard.press("Enter");
  await page.locator("[data-answer=accepted]").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.answer), "accepted");
});

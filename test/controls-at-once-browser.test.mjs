// Controls move when pressed, say they are saving, and go back with the reason.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

async function open(t, hash, width, options = {}) {
  const fixture = await phoneFixture(options);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  return { page, go: () => page.goto(`${fixture.url}/#${hash(fixture)}`) };
}

/** Holds each save on a route until `answer` gives the reply; `sent` counts them. */
async function held(page, url, method) {
  const waiting = [];
  const state = { sent: 0, answer: reply => waiting.shift()(reply) };
  await page.route(url, async route => {
    if (route.request().method() !== method) return route.fallback();
    state.sent++;
    await route.fulfill(await new Promise(resolve => waiting.push(resolve)));
  });
  return state;
}
const REFUSED = { status: 500, json: { error: "disk full" } };

for (const width of [360, 1280]) test(`a setting moves at once and goes back with the reason at ${width}px`, browserTest, async t => {
  const { page, go } = await open(t, () => "level=settings", width);
  await page.route("**/api/previews", route => route.fulfill({ json: { previews: false, tailnet: true } }));
  const put = await held(page, "**/api/previews", "PUT");
  await go();
  const setting = page.getByRole("region", { name: "Dev server previews" }), toggle = setting.getByRole("switch");
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await setting.getByText("Saving…").waitFor();
  if (process.env.TEMMO_SHOT_DIR) await page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/setting-saving-${width}.png`, animations: "disabled" });
  assert.deepEqual([await toggle.getAttribute("aria-checked"), put.sent], ["true", 1]);
  put.answer(REFUSED);
  await setting.getByText("Not saved: disk full").waitFor();
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await toggle.click();
  put.answer({ json: { previews: true, tailnet: true } });
  await setting.getByText("Saving…").waitFor({ state: "hidden" });
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
});

for (const width of [360, 1280]) test(`the factory state moves at once and goes back with the reason at ${width}px`, browserTest, async t => {
  const { page, go } = await open(t, fixture => "project=" + fixture.project, width, { factory: true });
  const plan = { timeZone: "UTC", window: null, runsPerDay: null };
  const status = { state: "off", ticks: false, starts: false, held: false, runs: { inFlight: 0, cap: 1 }, lanes: 3, today: { runs: 0, ceiling: null, resetsAt: Date.now() + 3_600_000 }, plan, timeZone: "UTC" };
  await page.route("**/api/factory-status?**", route => route.fulfill({ json: { factory: status } }));
  const post = await held(page, "**/api/factory", "POST");
  await go();
  await page.locator("[data-factory-line]").click();
  const sheet = page.getByRole("dialog"), running = sheet.getByRole("radio", { name: "Running" });
  await running.click();
  await sheet.getByText("Saving…").first().waitFor();
  assert.deepEqual([await running.getAttribute("aria-checked"), post.sent], ["true", 1]);
  post.answer({ status: 409, json: { error: "the plan is locked" } });
  await sheet.getByRole("alert").filter({ hasText: "Not saved: the plan is locked" }).waitFor();
  assert.equal(await sheet.getByRole("radio", { name: "Off" }).getAttribute("aria-checked"), "true");
});

for (const width of [360, 1280]) test(`the alert level moves at once and goes back with the reason at ${width}px`, browserTest, async t => {
  const { page, go } = await open(t, () => "level=settings", width);
  const post = await held(page, "**/api/alerts", "POST");
  await go();
  const radio = page.getByRole("region", { name: "Phone alerts" }).getByRole("radio", { name: "Questions only" });
  await radio.waitFor();
  assert.equal(await radio.getAttribute("aria-checked"), "false");
  await radio.click();
  await page.getByText("Saving…").first().waitFor();
  assert.deepEqual([await radio.getAttribute("aria-checked"), post.sent], ["true", 1]);
  post.answer(REFUSED);
  await page.locator("[data-action-failure]").filter({ hasText: "disk full" }).waitFor();
  assert.equal(await radio.getAttribute("aria-checked"), "false");
  if (process.env.TEMMO_SHOT_DIR) await page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/alerts-refused-${width}.png`, animations: "disabled" });
});

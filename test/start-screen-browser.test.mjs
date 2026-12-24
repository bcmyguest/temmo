// The start screen (docs/phone-ui.md "Starting"): a script that fails to load must never leave a blank page.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const SHOTS = process.env.TEMMO_SHOTS || "";
const SCRIPTS = "**/_next/static/**/*.js";

async function open(t, options = {}) {
  const fixture = await phoneFixture({ threads: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options });
  return { page, url: fixture.url + "/#project=" + fixture.project };
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name + ".png") });
}

// The app itself is drawn; an empty page also has no start screen.
const started = page => page.waitForFunction(() => !document.querySelector("[data-starting]") && document.body?.innerText.trim().length > 20);

test("a script that fails once reloads the page and the app starts", browserTest, async (t) => {
  const { page, url } = await open(t);
  let failed = 0;
  await page.route(SCRIPTS, route => failed++ ? route.continue() : route.abort());
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => performance.getEntriesByType("navigation")[0]?.type === "reload");
  await started(page);
  assert.ok(failed > 1);
});

test("a script that keeps failing shows a Reload button that starts the app once the script is back", browserTest, async (t) => {
  for (const colorScheme of ["dark", "light"]) await t.test(colorScheme, async (t) => {
    const { page, url } = await open(t);
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    let name = "";
    const loads = [];
    page.on("request", request => { if (request.isNavigationRequest()) loads.push(request.url()); });
    await page.route(SCRIPTS, route => {
      const file = route.request().url().split("/").pop();
      name ||= file;
      return file === name ? route.fulfill({ status: 404, body: "" }) : route.continue();
    });
    await page.goto(url, { waitUntil: "commit" });
    const button = page.getByRole("button", { name: "Reload" });
    await button.waitFor();
    assert.equal(await page.getByText("Temmo didn’t load").isVisible(), true);
    assert.equal(loads.length, 2, "one automatic reload, not a loop");
    await shot(page, "failed-" + colorScheme);
    await page.unroute(SCRIPTS);
    await button.click();
    await started(page);
  });
});

test("a slow start says so and never reloads by itself", browserTest, async (t) => {
  const { page, url } = await open(t);
  await page.clock.install();
  const held = [];
  const loads = [];
  page.on("request", request => { if (request.isNavigationRequest()) loads.push(request.url()); });
  let hold = true;
  await page.route(SCRIPTS, route => { if (hold) held.push(route); else return route.continue(); });
  await page.goto(url, { waitUntil: "commit" });
  await page.getByText("Loading Temmo…").waitFor();
  await shot(page, "loading");
  await page.clock.fastForward(16_000);
  await page.getByText("Still loading").waitFor();
  await shot(page, "slow");
  hold = false;
  hold = false;
  await Promise.all(held.map(route => route.continue()));
  await started(page);
  assert.equal(loads.length, 1);
});

test("a server that restarts during the start is tried again until it answers", browserTest, async (t) => {
  const { page, url } = await open(t);
  let calls = 0;
  await page.route(SCRIPTS, route => ++calls <= 30 ? route.fulfill({ status: 502, body: "" }) : route.continue());
  await page.goto(url, { waitUntil: "commit" });
  await started(page);
  assert.ok(calls > 30);
});

test("a reload that hangs gives the button back", browserTest, async (t) => {
  const { page, url } = await open(t);
  let calls = 0;
  await page.route(SCRIPTS, route => ++calls === 1 ? route.fulfill({ status: 404, body: "" }) : route.request().resourceType() === "fetch" ? undefined : route.continue());
  await page.goto(url, { waitUntil: "commit" });
  await page.getByText("Temmo didn’t load").waitFor({ timeout: 25_000 });
  assert.equal(await page.getByRole("button", { name: "Reload" }).isVisible(), true);
});

test("without storage the page never reloads by itself", browserTest, async (t) => {
  const { page, url } = await open(t);
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error("full"); }; });
  const loads = [];
  page.on("request", request => { if (request.isNavigationRequest()) loads.push(request.url()); });
  await page.route(SCRIPTS, route => route.abort());
  await page.goto(url, { waitUntil: "commit" });
  await page.getByText("Temmo didn’t load").waitFor();
  assert.equal(loads.length, 1);
});

test("a script that fails after the start changes nothing", browserTest, async (t) => {
  const { page, url } = await open(t);
  const loads = [];
  page.on("request", request => { if (request.isNavigationRequest()) loads.push(request.url()); });
  await page.goto(url);
  await started(page);
  await page.evaluate(() => new Promise(done => {
    const script = document.createElement("script");
    script.src = "/_next/static/chunks/missing.js";
    script.onerror = () => done();
    document.body.append(script);
  }));
  assert.equal(loads.length, 1);
  assert.equal(await page.getByText("Temmo didn’t load").count(), 0);
});

test("a sign-in check that never answers shows the start screen with a Reload button", browserTest, async (t) => {
  const { page, url } = await open(t);
  let hang = true;
  await page.route("**/api/auth/me", route => hang ? undefined : route.continue());
  await page.goto(url);
  await page.getByText("Loading Temmo…").waitFor();
  await page.getByText("Still loading").waitFor({ timeout: 25_000 });
  hang = false;
  await page.getByRole("button", { name: "Reload" }).click();
  await started(page);
});

test("an app that starts while the scripts are fetched again is not reloaded", browserTest, async (t) => {
  const { page, url } = await open(t);
  const loads = [];
  page.on("request", request => { if (request.isNavigationRequest()) loads.push(request.url()); });
  const held = [];
  let hold = true;
  await page.route(SCRIPTS, route => hold && route.request().resourceType() === "fetch" ? void held.push(route) : route.continue());
  let answer;
  await page.route("**/api/auth/me", async route => { await new Promise(done => { answer = done; }); await route.continue(); });
  await page.goto(url);
  await page.getByText("Loading Temmo…").waitFor();
  const scripts = await page.evaluate(() => {
    const count = document.querySelectorAll('script[src*="/_next/static/"]').length;
    const script = document.createElement("script");
    script.src = "/missing.js";
    document.body.append(script);
    return count;
  });
  assert.ok(scripts > 0);
  while (!held.length || !answer) await page.waitForTimeout(20);
  answer();
  await started(page);
  hold = false;
  await Promise.all(held.map(route => route.continue()));
  // Every script is fetched again, so a reload would have begun by now.
  await page.waitForFunction(count => performance.getEntriesByType("resource")
    .filter(entry => entry.initiatorType === "fetch" && entry.name.includes("/_next/static/")).length >= count, scripts);
  await page.evaluate(() => new Promise(done => setTimeout(done)));
  assert.equal(loads.length, 1);
});

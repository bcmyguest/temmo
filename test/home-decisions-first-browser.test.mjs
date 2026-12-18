import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

// Polls a completion invariant until it holds or the deadline passes.
async function until(check, what) {
  const deadline = Date.now() + scaled(10000);
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test("Home lists Decisions, then Waiting, then one PR list; the factory switch is in the project menu behind a confirm", browserTest, async (t) => {
  const fixture = await phoneFixture({ factory: true, attention: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const posts = [];
  page.on("request", request => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  const factoryPosts = () => posts.filter(path => path === "/api/factory");

  await page.goto(fixture.url + "/");
  const decisions = page.locator('section[aria-label="Decision inbox"]');
  const prList = page.locator('section[aria-label="PR flow"]');
  const waiting = page.locator('section[data-group="waiting"]');
  await decisions.waitFor({ timeout: scaled(10000) });
  await prList.waitFor({ timeout: scaled(10000) });
  await waiting.waitFor({ timeout: scaled(10000) });
  assert.equal(await page.locator('section[aria-label="Land"]').count(), 0, "Home has no second PR list");
  assert.equal(await prList.count(), 1);
  const top = async locator => (await locator.boundingBox()).y;
  assert.equal(await waiting.count(), 1, "the attention fixture has a Waiting section");
  assert.ok(await top(decisions) < await top(waiting), "Decisions come before Waiting");
  assert.ok(await top(waiting) < await top(prList), "Waiting comes before the PR list");
  assert.equal(await page.getByRole("switch", { name: /^Factory in/ }).count(), 0, "the sidebar has no factory switch");

  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menuitem", { name: /^Factory/ }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText(/Turn the factory on in /).waitFor({ timeout: scaled(5000) });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(factoryPosts(), [], "Cancel sends nothing");

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menuitem", { name: /^Factory/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: /^Turn on/ }).click();
  await page.getByRole("status").filter({ hasText: /^Factory on$/ }).waitFor({ timeout: scaled(5000) });
  assert.deepEqual(factoryPosts(), ["/api/factory"], "Confirm sends the one factory change");
});

test("Open PRs for green reviews asks first: Cancel opens no PR, the confirm opens each queued review", browserTest, async (t) => {
  const fixture = await phoneFixture({ landing: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const posts = [];
  page.on("request", request => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  const landPosts = () => posts.filter(path => path.includes("land-reviews"));

  await page.goto(fixture.url + "/");
  const open = page.getByRole("button", { name: "Open PRs for green reviews" });
  await open.waitFor({ timeout: scaled(10000) });
  await open.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("Open 2 PRs for green reviews?").waitFor({ timeout: scaled(5000) });
  await dialog.getByText(fixture.project + "/ordinary").waitFor();
  await dialog.getByText(fixture.project + "/answer-sync").waitFor();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached", timeout: scaled(5000) });
  assert.deepEqual(landPosts(), [], "Cancel sends nothing");
  assert.deepEqual(fixture.opened, [], "Cancel opens no PR");

  await open.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Open 2 PRs" }).click();
  await until(() => fixture.opened.length === 2, "two PRs opened");
  assert.deepEqual([...fixture.opened].sort(), ["builder/answer-sync", "builder/ordinary"]);
  assert.equal(landPosts().length, 1, "the confirm sends one land request");
});

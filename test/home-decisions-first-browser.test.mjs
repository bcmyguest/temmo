import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

test("Home lists Decisions, then Waiting, then one PR list; the factory switch is in the project menu behind a confirm", browserTest, async (t) => {
  const fixture = await phoneFixture({ factory: true });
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
  await decisions.waitFor({ timeout: scaled(10000) });
  await prList.waitFor({ timeout: scaled(10000) });
  assert.equal(await page.locator('section[aria-label="Land"]').count(), 0, "Home has no second PR list");
  assert.equal(await prList.count(), 1);
  const top = async locator => (await locator.boundingBox()).y;
  assert.ok(await top(decisions) < await top(prList), "Decisions come before the PR list");
  const waiting = page.locator('section[data-group="waiting"]');
  if (await waiting.count()) {
    assert.ok(await top(waiting) > await top(decisions) && await top(waiting) < await top(prList), "Waiting sits between Decisions and the PR list");
  }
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

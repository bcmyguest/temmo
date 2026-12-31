// The Settings page at its own address: the phone's group list and group pages, the desktop's side list, back and reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

async function open(t, { width = 390, mobile = true } = {}) {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  await page.goto(`${fixture.url}/#level=settings`);
  await page.locator("[data-settings-heading]").first().waitFor();
  return { fixture, page };
}

test("the phone lists the groups, each opening its own address", browserTest, async t => {
  const { page } = await open(t);
  for (const name of ["Notifications", "Appearance", "Agents and models", "Pull requests", "Previews", "Scheduled jobs", "Lessons"]) {
    assert.ok(await page.getByRole("button", { name: new RegExp("^" + name) }).count(), name);
  }
  await page.getByRole("button", { name: /^Agents and models/ }).click();
  await page.waitForURL(/section=agents/);
  assert.equal(await page.locator("[data-settings-heading]").innerText(), "Agents and models");
  // Focus moves to the page heading when a group opens.
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H1");
});

test("back returns to the list, and reload keeps the group", browserTest, async t => {
  const { page } = await open(t);
  await page.getByRole("button", { name: /^Pull requests/ }).click();
  await page.waitForURL(/section=pull-requests/);
  await page.reload();
  assert.equal(await page.locator("[data-settings-heading]").innerText(), "Pull requests");
  await page.getByRole("button", { name: /^Settings$/ }).first().click();
  await page.waitForURL(/level=settings(?!&section)/);
  await page.getByRole("button", { name: /^Scheduled jobs/ }).waitFor();
});

test("the bottom tab opens Settings, and a phone page has no horizontal scroll at 360 px", browserTest, async t => {
  const { page, fixture } = await open(t, { width: 360 });
  await page.goto(`${fixture.url}/#project=${encodeURIComponent(fixture.project)}&level=project`);
  await page.locator('[data-phone-tab="Settings"]').click();
  await page.waitForURL(/level=settings/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

test("the notification level saves and the list shows it", browserTest, async t => {
  const { page } = await open(t);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await page.waitForURL(/section=notifications/);
  await page.getByRole("radio", { name: "Questions only" }).click();
  await page.getByRole("button", { name: /^Settings$/ }).first().click();
  await page.waitForURL(/level=settings(?!&section)/);
  await page.getByRole("button", { name: /^Notifications/ }).getByText("Questions only").waitFor();
});

test("the desktop shows the group list beside the group", browserTest, async t => {
  const { page } = await open(t, { width: 1280, mobile: false });
  await page.goto(page.url().replace(/#.*$/, "") + "#level=settings&section=appearance");
  const nav = page.getByRole("navigation", { name: "Settings groups" });
  assert.equal(await nav.getByRole("button", { name: /^Appearance/ }).getAttribute("aria-current"), "page");
  await nav.getByRole("button", { name: /^Lessons/ }).click();
  await page.waitForURL(/section=lessons/);
  await page.locator("[data-settings-heading]", { hasText: "Lessons" }).waitFor();
});

test("the agents group loads its settings without an error", browserTest, async t => {
  const { page } = await open(t);
  await page.getByRole("button", { name: /^Agents and models/ }).click();
  await page.getByText("When a usage limit hits").waitFor();
  assert.equal(await page.getByText("Could not load this setting").count(), 0);
});

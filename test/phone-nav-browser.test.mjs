// The phone's bottom bar (Home, Decisions, Projects, Menu) on every screen, the chat menu that reaches the same pages, and the desktop sidebar's Decisions button.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fromChat, phoneFixture } from "../tools/smoke-ui.mjs";

// Set TEMMO_SCREENSHOTS to a directory to keep the 360px chat and the desktop sidebar.
const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 };

async function open(t, options, hash) {
  const fixture = await phoneFixture({ peers: "claude" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, ...hash }));
  return { fixture, page };
}

test("at 360px the chat keeps the bar and its menu opens the project's threads, where the bar has 44px tabs and opens Decisions", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }, { level: "project" });
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.waitFor();
  const bar = page.getByRole("navigation", { name: "Sections" });
  await page.getByRole("button", { name: "Chat actions" }).waitFor();
  assert.equal(await bar.getByRole("button").count(), 4, "the chat has the bar");
  const [composerBox, mainBox, pagesBox] = [await composer.boundingBox(), await page.locator("main").boundingBox(), await page.getByRole("navigation", { name: /^Pages of / }).boundingBox()];
  assert.ok(composerBox && composerBox.y + composerBox.height <= 780 + 0.5, "the composer sits inside the viewport: " + JSON.stringify(composerBox));
  assert.ok(mainBox && Math.abs(mainBox.y + mainBox.height - pagesBox.y) <= 0.5, "the main column ends where the project's pages start");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "phone-nav-360-chat.png") });

  await fromChat(page, "Threads");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  await sidebar.waitFor();
  await bar.waitFor();
  const tabs = ["Home", /^Decisions/, "Projects", "Menu"];
  for (const name of tabs) {
    const box = await bar.getByRole("button", { name, exact: typeof name === "string" }).boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, String(name) + " is a 44px target: " + JSON.stringify(box));
  }
  const barBox = await bar.boundingBox();
  const listBox = await sidebar.boundingBox();
  assert.equal(await bar.getByRole("button").count(), 4);
  assert.equal(await page.getByRole("tab", { name: "Threads", exact: true }).getAttribute("aria-selected"), "true");
  assert.ok(listBox && barBox && listBox.y + listBox.height <= barBox.y + 0.5, "the list ends where the bar starts: " + JSON.stringify({ listBox, barBox }));
  assert.ok(barBox.y + barBox.height <= 780 + 0.5, "the bar sits inside the viewport");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  assert.equal(await page.getByRole("button", { name: "Menu", exact: true }).count(), 1, "the sidebar Menu is hidden");

  const decisions = bar.getByRole("button", { name: /^Decisions/ });
  await decisions.tap();
  await page.getByRole("region", { name: "Decisions", exact: true }).waitFor();
  assert.equal(await decisions.getAttribute("aria-current"), "page");
  assert.equal(await bar.getByRole("button").count(), 4, "the bar keeps its four buttons without a project");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "phone-nav-360-inbox.png") });

  const projects = bar.getByRole("button", { name: "Projects", exact: true });
  await projects.tap();
  await page.getByRole("searchbox", { name: "Find a project" }).waitFor();
  assert.equal(await projects.getAttribute("aria-current"), "page");
  assert.equal(await decisions.getAttribute("aria-current"), null);
});

test("a chat's Tasks opens the project's Tasks tab and Menu opens the app menu", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }, { level: "project" });
  const bar = page.getByRole("navigation", { name: "Sections" });
  await fromChat(page, "Tasks");
  await page.getByRole("heading", { name: "decision-first", exact: true, level: 1 }).waitFor();
  await page.getByRole("tab", { name: /^Tasks/, selected: true }).waitFor();
  assert.equal(await bar.getByRole("button", { name: "Projects", exact: true }).getAttribute("aria-current"), "page");
  await bar.getByRole("button", { name: "Menu", exact: true }).tap();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  assert.ok(await menu.getByRole("menuitem", { name: /^Decisions/ }).isVisible());
});

test("at desktop width the bar is absent and the sidebar's Decisions button opens the inbox", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 1280, height: 860 } }, { level: "project" });
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Sections" }).count(), 0, "no bottom bar");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  const button = sidebar.getByRole("button", { name: /^Decisions/ });
  assert.equal(await button.getAttribute("aria-current"), null);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "decisions-sidebar-desktop.png") });
  await button.click();
  await page.getByRole("region", { name: "Decisions", exact: true }).waitFor();
  assert.equal(await button.getAttribute("aria-current"), "page");
  assert.ok(await sidebar.getByRole("button", { name: "Menu", exact: true }).isVisible(), "the footer Menu stays on desktop");
});

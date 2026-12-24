// One attention count on every surface (web/lib/attention.js): the project switcher, the Needs you header, the tab badge and
// the Home header all show 3 for the same fixture (2 questions, 1 approval, 1 crashed run), and the crashed run is one Failed row
// with its reason in the row. Screenshots at 390x844 and 1280 wide go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fromChat, phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const VIEWS = [["390x844", 390, 844, true], ["1280x800", 1280, 800, false]];

test("the attention count is 3 on the switcher, Needs you, the tab badge and Home; the crashed run is one Failed row", browserTest, async (t) => {
  const fixture = await phoneFixture({ attention: true });
  t.after(() => fixture.close());
  // CHROME_LIBRARY_PATH names the directories of a bundled Chromium's shared libraries; only the browser process gets them.
  const env = process.env.CHROME_LIBRARY_PATH ? { ...process.env, LD_LIBRARY_PATH: process.env.CHROME_LIBRARY_PATH } : process.env;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, env, args: ["--no-zygote", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  for (const [name, width, height, phone] of VIEWS) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    const bar = page.getByRole("navigation", { name: "Sections" });
    // On a phone the thread list is behind the chat menu's Threads.
    if (phone) await fromChat(page, "Threads");
    const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
    // The project switcher's number, on a phone in the row of projects or, with one project, on Decisions.
    if (phone) await bar.getByRole("button", { name: "Decisions, 3 waiting on you" }).waitFor();
    else await sidebar.locator('[aria-label="3 waiting on you"]').waitFor();
    // The Needs you header in the thread list.
    await sidebar.getByRole("button", { name: /Waiting on you\s*3/ }).waitFor();
    // Exactly one Failed row, with the crash reason in it.
    const failed = sidebar.locator("[data-failed]");
    await failed.first().waitFor();
    assert.equal(await failed.count(), 1);
    assert.match(await failed.textContent(), /Failed.*the claude harness exited/);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: SHOTS + "/attention-project-" + name + ".png", animations: "disabled" });
    }
    // The tab badge: the app menu's Tasks row reads "3 waiting on you".
    const menu = phone ? bar.getByRole("button", { name: "Menu", exact: true }) : sidebar.getByRole("button", { name: "Menu", exact: true });
    await menu.click();
    await page.getByRole("menuitem", { name: /Tasks/ }).getByText("3 waiting on you", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    // Home: the Waiting on you header reads the same number.
    await page.goto(fixture.url + "/#level=home");
    await page.getByRole("heading", { name: "Waiting on you · 3", exact: true }).waitFor();
    if (SHOTS) await page.screenshot({ path: SHOTS + "/attention-home-" + name + ".png", animations: "disabled" });
    await page.close();
  }
});

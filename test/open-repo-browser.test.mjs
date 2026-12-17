// Open a repo from the phone: the menu opens the sheet, which lists the local git repos under home that are not projects.
// Screenshots at 390x844 and 1280 wide go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const VIEWS = [["390x844", 390, 844, true], ["1280x800", 1280, 800, false]];

test("Open a repo lists a local git repo that is not a project yet, from the menu on phone and desktop", browserTest, async (t) => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const scratch = join(dirname(fixture.stateDir), "scratch-repo");
  mkdirSync(scratch);
  execFileSync("git", ["init", "-q"], { cwd: scratch });
  const env = process.env.CHROME_LIBRARY_PATH ? { ...process.env, LD_LIBRARY_PATH: process.env.CHROME_LIBRARY_PATH } : process.env;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, env, args: ["--no-zygote", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  for (const [name, width, height, phone] of VIEWS) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    await page.goto(fixture.url + "/#level=home");
    const bar = page.getByRole("navigation", { name: "Sections" });
    const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
    const menu = phone ? bar.getByRole("button", { name: "Menu", exact: true }) : sidebar.getByRole("button", { name: "Menu", exact: true });
    await (phone ? menu.tap() : menu.click());
    const opened = page.getByRole("menu");
    await opened.waitFor();
    // The phone menu slides up as a sheet; wait for it to settle before the tap, as progress-decisions-browser does.
    await page.waitForTimeout(800);
    await opened.getByRole("menuitem", { name: "Open a repo" }).click();
    const sheet = page.getByRole("dialog", { name: "Open a repo" });
    await sheet.getByRole("button", { name: "Open " + scratch }).waitFor();
    assert.ok(await sheet.getByRole("heading", { name: "GitHub" }).isVisible());
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: SHOTS + "/open-repo-" + name + ".png", animations: "disabled" });
    }
    await page.close();
  }
});

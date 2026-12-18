// Open a repo from the phone: search the one list, pick a repo, say what to build, and land in the new project.
// Screenshots of both steps at 390x844 and 1280x800 go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const VIEWS = [["390x844", 390, 844, true], ["1280x800", 1280, 800, false]];

test("Open a repo: search, pick, say what to build, and the new project opens with its MISSION.md", browserTest, async (t) => {
  const fixture = await phoneFixture({ openRepo: true });
  t.after(() => fixture.close());
  const home = dirname(fixture.stateDir);
  for (const name of ["photo-renamer", "notes"]) {
    mkdirSync(join(home, name));
    execFileSync("git", ["init", "-q"], { cwd: join(home, name) });
  }
  const env = process.env.CHROME_LIBRARY_PATH ? { ...process.env, LD_LIBRARY_PATH: process.env.CHROME_LIBRARY_PATH } : process.env;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, env, args: ["--no-zygote", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const shot = async (page, name) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, name + ".png"), animations: "disabled" });
  };
  for (const [size, width, height, phone] of VIEWS) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(fixture.url + "/#level=home");
    const menu = phone ? page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Menu", exact: true })
      : page.getByRole("complementary", { name: "Projects and threads" }).getByRole("button", { name: "Menu", exact: true });
    await (phone ? menu.tap() : menu.click());
    await page.getByRole("menu").waitFor();
    // The phone menu slides up as a sheet; wait for it to settle before the tap, as progress-decisions-browser does.
    await page.waitForTimeout(800);
    await page.getByRole("menu").getByRole("menuitem", { name: "Open a repo" }).click();
    const sheet = page.getByRole("dialog", { name: "Open a repo" });
    const search = sheet.getByRole("searchbox", { name: /Search \d+ repos/ });
    await search.waitFor();
    await sheet.getByRole("button", { name: /^Open notes,/ }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll");
    await shot(page, `open-repo-list-${size}`);

    await search.fill("zzz");
    await sheet.getByText("No repo matches “zzz”.").waitFor();
    await search.fill(phone ? "photo" : "notes");
    assert.equal(await sheet.getByRole("button", { name: /^Open notes,/ }).count(), phone ? 0 : 1);
    const repo = phone ? "photo-renamer" : "notes";
    // Desktop goes by keyboard: Tab from the search reaches the row, Enter picks it, and focus lands on the repo's name.
    if (phone) await sheet.getByRole("button", { name: new RegExp("^Open " + repo + ",") }).tap();
    else { await search.press("Tab"); await page.keyboard.press("Enter"); }
    await sheet.getByRole("heading", { name: repo }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H3");
    const start = sheet.getByRole("button", { name: "Open the project" });
    assert.ok(await start.isVisible(), "with no mission the button says the factory will wait");
    await sheet.getByRole("textbox", { name: "What should the factory build?" }).fill("A CLI that renames photos by the date they were taken.");
    await sheet.getByRole("button", { name: "Open and start the factory" }).waitFor();
    await shot(page, `open-repo-mission-${size}`);
    await sheet.getByRole("button", { name: "Open and start the factory" }).click();

    await sheet.waitFor({ state: "detached" });
    await page.waitForFunction((name) => decodeURIComponent(location.hash).includes("project=" + name), repo);
    const mission = readFileSync(join(home, repo, "MISSION.md"), "utf8");
    assert.match(mission, /^# .+\n\nA CLI that renames photos by the date they were taken\.\n/);
    assert.equal(existsSync(join(fixture.stateDir, repo, "factory")), true, "the factory switch is on");
    await shot(page, `open-repo-opened-${size}`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

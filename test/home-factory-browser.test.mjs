// The factory switch in the project menu (Home confirm S3), in a browser: it asks before it changes anything, Cancel leaves
// the factory state as it was, and the confirm applies it. Screenshots at 390x844 and 1280 wide go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const VIEWS = [["390x844", 390, 844, true], ["1280x800", 1280, 800, false]];

test("the factory switch asks in the project menu; Cancel changes nothing, the confirm applies it", browserTest, async (t) => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const env = process.env.CHROME_LIBRARY_PATH ? { ...process.env, LD_LIBRARY_PATH: process.env.CHROME_LIBRARY_PATH } : process.env;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, env, args: ["--no-zygote", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const stateFile = join(fixture.stateDir, fixture.project, "factory");
  // No file until a switch is set: the default is defaults.json's factory, so the state reads as "" until then.
  const read = () => (existsSync(stateFile) ? readFileSync(stateFile, "utf8") : "");
  for (const [name, width, height, phone] of VIEWS) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
    if (phone) await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Threads", exact: true }).tap();
    // The project menu: the current project's trigger in the sidebar.
    await sidebar.locator("button", { hasText: fixture.project }).first().click();
    const item = page.getByRole("menuitem", { name: /^Factory:/ });
    await item.waitFor();
    const before = read();
    // Pressing the item asks first and changes nothing.
    await item.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    assert.match(await dialog.textContent(), /Turn the factory (on|off) in /);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: SHOTS + "/factory-confirm-" + name + ".png", animations: "disabled" });
    }
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(read(), before, "Cancel leaves the factory state as it was");
    // The confirm applies it.
    await sidebar.locator("button", { hasText: fixture.project }).first().click();
    await item.click();
    await page.getByRole("alertdialog").getByRole("button", { name: /^Turn (on|off)$/ }).click();
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && read() === before) await new Promise(resolve => setTimeout(resolve, 200));
    assert.notEqual(read(), before, "the confirm applies the change");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    // Home lists PRs: with gh missing on this host the panel says what to install, under a Pull requests heading.
    await page.goto(fixture.url + "/#level=home");
    if (!phone) {
      await page.getByRole("heading", { name: "Pull requests", exact: true }).first().waitFor();
      await page.getByText(/GitHub CLI \(gh\) is not installed/).waitFor();
      assert.equal(await page.getByText(/spawn gh ENOENT/).count(), 0);
    }
    if (phone && SHOTS) {
      await page.goto(fixture.url + "/#level=home");
      await page.getByRole("heading", { name: /Waiting on you|Home/ }).first().waitFor().catch(() => undefined);
      await page.getByRole("button", { name: "Threads", exact: true }).tap().catch(() => undefined);
      await page.getByRole("complementary", { name: "Projects and threads" }).waitFor();
      await page.screenshot({ path: SHOTS + "/home-" + name + ".png", animations: "disabled" });
    }
    await page.close();
  }
});

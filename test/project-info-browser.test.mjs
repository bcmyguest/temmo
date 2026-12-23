// The Project info sheet, opened from the app menu: it names the clone, and a display name typed there is plain text that persists.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fromChat, phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const NAME = "<b>Phone</b> app";

for (const [name, options] of [
  ["phone", { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }],
  ["desktop", { viewport: { width: 1440, height: 900 } }],
]) {
  test(`${name}: the sheet shows the clone, saves a name as plain text and resets it`, { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 }, async (t) => {
    const fixture = await phoneFixture();
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const page = await (await browser.newContext(options)).newPage();
    const open = async () => {
      await page.goto("about:blank");
      await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
      if (options.isMobile) await fromChat(page, "Menu");
      else {
        await page.getByRole("complementary", { name: "Projects and threads" }).getByRole("button", { name: "Menu", exact: true }).click();
        await page.getByRole("menu").evaluate(menu => Promise.all(menu.getAnimations({ subtree: true }).map(animation => animation.finished)));
      }
      await page.getByRole("menuitem", { name: "Project info", exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Project info" });
      await sheet.getByText("Project id", { exact: true }).waitFor();
      return sheet;
    };
    let sheet = await open();
    assert.match(await sheet.innerText(), new RegExp(`/${fixture.project}\\n`), "the clone path");
    const field = sheet.getByRole("textbox", { name: "Display name" });
    assert.equal(await field.inputValue(), "");
    await field.fill(NAME);
    await field.press("Enter");
    await sheet.getByText("Name saved", { exact: true }).waitFor();
    sheet = await open();
    assert.equal(await sheet.getByRole("textbox", { name: "Display name" }).inputValue(), NAME);
    const save = sheet.getByRole("button", { name: "Save", exact: true });
    assert.equal(await save.isDisabled(), true, "nothing to save");
    await sheet.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
    if (options.isMobile) assert.ok((await save.boundingBox()).height >= 44);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
    for (const theme of SHOTS ? ["light", "dark"] : []) {
      await page.evaluate(value => localStorage.setItem("theme", value), theme);
      sheet = await open();
      await sheet.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
      await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` });
    }
    await sheet.getByRole("textbox", { name: "Display name" }).fill("");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await sheet.getByText("Name reset to the id", { exact: true }).waitFor();
  });
}

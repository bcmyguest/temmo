// The open project's factory word in the header: on, off or draining without opening the Factory tab, and one press from it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { setFactoryState } from "../lib/factory-switch.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { level } from "./helpers/projects-fixture.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

for (const width of [360, 1280]) test(`the header says whether the factory runs at ${width}px`, browserTest, async t => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const phone = width === 360;
  const page = await (await browser.newContext({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone })).newPage();
  const cfg = { project: fixture.project, stateDir: fixture.stateDir };
  const header = page.locator("main > header");
  // Draining follows Running: a factory that is off has nothing to drain.
  for (const [state, word] of [["off", "Factory off"], ["running", "Factory on"], ["draining", "Factory draining"]]) {
    setFactoryState(cfg, state);
    await page.goto("about:blank");
    await page.goto(`${fixture.url}/#${new URLSearchParams({ project: fixture.project, level: "tasks" })}`);
    const button = header.getByRole("button", { name: `${word} in ${fixture.project}`, exact: true });
    await button.getByText(word, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll");
    if (phone) assert.ok((await button.boundingBox()).height >= 44, "a 44 px target");
  }
  await header.getByRole("button", { name: `Factory draining in ${fixture.project}`, exact: true }).click();
  await level(page, "factory");
  // The Factory page says it itself; the header redraws just after the address changes.
  await header.getByRole("button", { name: /^Factory / }).waitFor({ state: "detached" });
});

test("a project's name keeps one line beside its factory word in the sidebar", browserTest, async t => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 844 } })).newPage();
  setFactoryState({ project: fixture.project, stateDir: fixture.stateDir }, "running");
  setFactoryState({ project: fixture.project, stateDir: fixture.stateDir }, "draining");
  await page.goto(fixture.url + "/#level=settings");
  const name = page.locator(`[data-project-id="${fixture.project}"]`);
  const word = page.getByRole("complementary").getByRole("button", { name: `Factory draining in ${fixture.project}`, exact: true });
  await word.getByText("Factory draining", { exact: true }).waitFor();
  const [whole, box, wordBox] = [await name.evaluate(el => el.scrollWidth <= el.clientWidth), await name.boundingBox(), await word.boundingBox()];
  assert.ok(whole, "the whole name shows");
  assert.ok(box.height < 28, "on one line");
  assert.ok(wordBox.y + 4 >= box.y + box.height - 4, "the word stands on the line below");
});

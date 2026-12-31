// A question in the project chat fills the chat's width, with its asker's avatar in the name line, at phone and desktop width.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SCREENSHOTS;

test("a question card fills the chat row", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async t => {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const colorScheme of ["dark", "light"]) for (const width of [360, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    await page.goto(fixture.url + "/#project=decision-first&level=chat");
    const row = page.locator("[data-message-id]").filter({ has: page.getByRole("textbox", { name: /answer/i }) }).first();
    await row.waitFor();
    const field = row.getByRole("textbox", { name: /answer/i });
    const [outer, card] = [await row.boundingBox(), await field.evaluate(node => { let box = node; while (box.parentElement && !/\bborder\b/.test(box.parentElement.className)) box = box.parentElement; const r = (box.parentElement || box).getBoundingClientRect(); return { x: r.x, width: r.width }; })];
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `question-${width}-${colorScheme}.png`), animations: "disabled" }); }
    if (width < 768) assert.ok(card.width >= width - 24, `card ${card.width} at ${width}px`);
    else assert.ok(Math.abs(card.width - outer.width) <= 2, `card ${card.width} of row ${outer.width} at ${width}px`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, "nothing overflows sideways");
    await page.close();
  }
});

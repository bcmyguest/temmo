// The factory sheet in a browser: four states in one row, the next tick, and the run limit and lanes edited in place.
// TEMMO_SHOT_DIR=<dir> also writes the sheet at 360 and 1024 px in both themes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const MIN = 60_000;

test("the sheet shows the states in one row, the next tick, and saves the run limit and lanes", browserTest, async t => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const colorScheme of ["light", "dark"]) for (const width of [360, 1024]) {
    const phone = width === 360;
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    const plan = { timeZone: "America/New_York", window: null, runsPerDay: 12 };
    const status = { state: "running", ticks: true, starts: true, held: false, runs: { inFlight: 0, cap: 1 }, lanes: 3, today: { runs: 0, ceiling: 12, resetsAt: Date.now() + 60 * MIN }, plan, timeZone: plan.timeZone, tick: { at: Date.now() + 5 * MIN, everyMs: 10 * MIN } };
    const limits = { factoryRuns: 1, teamRuns: 4, lanes: 3, starts: {} };
    const written = [], posted = [];
    let refuse = false;
    await page.route("**/api/factory-status?**", route => route.fulfill({ json: { factory: status } }));
    await page.route("**/api/factory", route => { posted.push(route.request().postDataJSON()); return route.fulfill({ json: { factory: { ...status, lanes: 4 } } }); });
    await page.route("**/api/concurrency", route => {
      if (route.request().method() === "GET") return route.fulfill({ json: { limits, set: ["teamRuns"], problems: [] } });
      if (refuse) return route.fulfill({ status: 409, json: { error: "defaults.json is busy; retry" } });
      written.push(route.request().postDataJSON());
      return route.fulfill({ json: { limits, set: ["teamRuns"], problems: [] } });
    });
    await page.goto(`${fixture.url}/#project=${fixture.project}`);
    await page.locator(`[data-factory-line="${fixture.project}"]`).click();
    const sheet = page.getByRole("dialog");
    const states = sheet.getByRole("radio");
    await states.first().waitFor();
    await shot("factory");
    const boxes = await Promise.all((await states.all()).map(state => state.boundingBox()));
    assert.equal(boxes.length, 4);
    assert.equal(new Set(boxes.map(box => Math.round(box.y))).size, 1, "one row at " + width);
    if (phone) assert.ok(boxes.every(box => box.width >= 44 && box.height >= 44), "44 px states");
    assert.ok(await sheet.evaluate(node => node.scrollWidth <= node.clientWidth), "the sheet does not scroll sideways");
    await sheet.getByText("Next tick in about 5 min").waitFor();
    const lanes = sheet.getByRole("textbox", { name: "Lanes per run" });
    assert.equal(await lanes.inputValue(), "3");
    assert.equal(await sheet.getByRole("textbox", { name: "Run limit" }).inputValue(), "1");
    await sheet.getByRole("button", { name: "Increase lanes per run" }).click();
    refuse = true;
    await sheet.getByRole("button", { name: "Save limits" }).click();
    await sheet.getByRole("alert").filter({ hasText: "busy" }).waitFor();
    await shot("factory-error");
    assert.deepEqual(posted, [], "a refused limit saves nothing else");
    refuse = false;
    await Promise.all([page.waitForResponse("**/api/factory"), sheet.getByRole("button", { name: "Save limits" }).click()]);
    assert.equal(await sheet.getByRole("alert").count(), 0, "a retry clears the refusal");
    assert.deepEqual(written, [{ concurrency: { teamRuns: 4, lanes: 4 } }], "only the changed limit is added");
    assert.deepEqual(posted.map(({ plan: saved }) => saved), [plan]);
    await context.close();
  }
});

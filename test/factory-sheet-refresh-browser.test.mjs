// A factory sheet left open reads the status again once its tick is due.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const MIN = 60_000;

test("a due tick shows a stopped runner, then a factory turned off and settings changed elsewhere without losing edits", browserTest, async t => {
  const fixture = await phoneFixture({ factory: true });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const plan = { timeZone: "America/New_York", window: null, runsPerDay: 12 };
  let reads = 0;
  let status = { state: "running", ticks: true, starts: true, held: false, runs: { inFlight: 0, cap: 1 }, lanes: 3, today: { runs: 0, ceiling: 12, resetsAt: Date.now() + 60 * MIN }, plan, timeZone: plan.timeZone, tick: { at: Date.now() + 5 * MIN, everyMs: 10 * MIN } };
  await page.route("**/api/factory-status?**", route => { reads++; return route.fulfill({ json: { factory: status } }); });
  await page.goto(`${fixture.url}/#project=${fixture.project}`);
  await page.locator(`[data-factory-line="${fixture.project}"]`).waitFor();
  await page.clock.install();
  await page.locator(`[data-factory-line="${fixture.project}"]`).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("Next tick in about 5 min").waitFor();
  const lanes = sheet.getByRole("textbox", { name: "Lanes per run" });
  const save = sheet.getByRole("button", { name: "Save limits" });
  const before = reads;
  await page.clock.runFor(4 * MIN);
  assert.equal(reads, before, "nothing is read before the tick");
  status = { ...status, tick: { problem: "the runner did not answer" } };
  await page.clock.runFor(2 * MIN);
  await sheet.getByText("Next tick unknown: the runner did not answer").waitFor();

  await sheet.getByRole("button", { name: "Increase lanes per run" }).click();
  status = { ...status, runs: { inFlight: 0, cap: 2 } };
  await page.clock.runFor(2 * MIN);
  const changed = sheet.getByRole("alert").filter({ hasText: "Settings changed elsewhere" });
  await changed.waitFor();
  assert.equal(await lanes.inputValue(), "4", "the edit stays");
  assert.ok(await save.isDisabled(), "no save over settings the form has not shown");
  if (process.env.TEMMO_SHOT_DIR) for (const width of [360, 1024]) for (const colorScheme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
    await changed.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.TEMMO_SHOT_DIR}/changed-elsewhere-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  await changed.getByRole("button", { name: "Reload" }).click();
  await changed.waitFor({ state: "detached" });
  assert.deepEqual([await lanes.inputValue(), await sheet.getByRole("textbox", { name: "Run limit" }).inputValue(), await save.isDisabled()], ["3", "2", false]);

  // The limits save and the rest is refused: the next read returns the operator's own limits.
  await page.route("**/api/concurrency", route => route.fulfill({ json: { limits: { factoryRuns: 2, lanes: 3 }, set: [], problems: [] } }));
  await page.route("**/api/factory", route => route.fulfill({ status: 409, json: { error: "the plan is locked" } }));
  await sheet.getByRole("button", { name: "Increase lanes per run" }).click();
  await save.click();
  await sheet.getByRole("alert").filter({ hasText: "Run limit and lanes saved. The rest was not saved: the plan is locked" }).waitFor();
  status = { ...status, lanes: 4, today: { ...status.today, runs: 1 } };
  await page.clock.runFor(2 * MIN);
  await sheet.getByText("1 of 12 today").waitFor();
  assert.deepEqual([await changed.count(), await lanes.inputValue(), await save.isDisabled()], [0, "4", false], "a half-saved form is not told its own limits changed elsewhere");
  await page.route("**/api/factory", route => route.fulfill({ json: { factory: status } }));
  await Promise.all([page.waitForResponse("**/api/factory"), save.click()]);
  await sheet.getByRole("alert").waitFor({ state: "detached" });

  const { tick, ...off } = status;
  status = { ...off, state: "off", ticks: false, starts: false, lanes: 5 };
  await page.clock.runFor(2 * MIN);
  await sheet.getByRole("radio", { name: "Off", checked: true }).waitFor();
  assert.equal(await sheet.getByText("Next tick").count(), 0);
  assert.equal(await lanes.inputValue(), "5", "an untouched form reloads by itself");
});

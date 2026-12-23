// The sidebar's two sections in the browser: My threads holds the operator's threads, Automation holds one collapsed row
// per pattern run with its state and a Needs you mark when a member waits; expanding a run lists its members.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
// Screenshots go where the operator asked when set, else nowhere.
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";

test("run threads leave My threads for one collapsed Automation row each, and a waiting member marks its run", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, automation: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  const mine = sidebar.locator('[data-section="mine"]');
  const automation = sidebar.locator('[data-section="automation"]');

  await mine.getByRole("heading", { name: "My threads" }).waitFor();
  await mine.locator('[data-thread="th_00000000000000a1"]').waitFor();
  assert.equal(await mine.locator('[data-thread="th_00000000000000c1"], [data-thread="th_00000000000000c2"]').count(), 0, "run threads are not operator threads");

  const runA = automation.locator('[data-run="mxrunaaaaaaaaa"]');
  const runB = automation.locator('[data-run="mxrunbbbbbbbbb"]');
  await runA.waitFor();
  await runB.waitFor();
  assert.equal(await automation.locator("[data-run]").count(), 2);
  // The run whose reviewer waits on an approval carries the mark and sorts first; the other does not.
  await runA.getByRole("img", { name: "Waiting on you" }).waitFor();
  assert.equal(await runB.getByRole("img", { name: "Waiting on you" }).count(), 0);
  assert.equal(await automation.locator("[data-run]").first().getAttribute("data-run"), "mxrunaaaaaaaaa");
  assert.match(await runA.getByRole("button").first().textContent() || "", /Split the sidebar/);

  // Collapsed until tapped; expanding lists the run's members.
  const trigger = runA.getByRole("button").first();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await automation.scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "sidebar-automation-1280.png"), animations: "disabled" });
  await trigger.click();
  const members = runA.getByRole("list", { name: "Members of Split the sidebar" });
  await members.waitFor();
  await members.getByText("Builder").waitFor();
  await members.getByText("Reviewer").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  await runA.waitFor();
  const target = await trigger.evaluate(node => node.getBoundingClientRect().height);
  assert.ok(target >= 44, "the run row keeps a 44px tap target on a phone, got " + target);
  await automation.scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "sidebar-automation-390x844.png"), animations: "disabled" });
});

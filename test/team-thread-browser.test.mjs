// Team threads in the sidebar (docs/threads.md "Naming"): titled from their task, each session row naming its role and
// harness:model, and left out of the composer's Start in picker. TEMMO_SHOT_DIR keeps a 390x844 and a 1280-wide screenshot.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const TEAM = "th_00000000000000a4";
const TITLE = "Title team threads from their task";

test("a team thread shows its task title and member roles, and the Start in picker leaves it out", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, team: true, peers: "claude,codex" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const shots = process.env.TEMMO_SHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=thread&thread=" + TEAM);
  const row = page.locator(`[data-thread="${TEAM}"]`);
  await row.getByText(TITLE, { exact: true }).waitFor();
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  await sidebar.getByText("engineer · claude:opus-5-5", { exact: false }).first().waitFor();
  await sidebar.getByText("reviewer · codex:gpt-5.5-codex", { exact: false }).first().waitFor();
  if (shots) await page.screenshot({ path: join(shots, "team-thread-1280.png"), animations: "disabled" });

  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=thread&thread=th_00000000000000a1");
  await page.getByRole("button", { name: "Add agent to UI redesign" }).click();
  await page.getByRole("button", { name: "Thread: UI redesign" }).click();
  const picker = page.getByRole("listbox", { name: "Thread" });
  await picker.getByRole("option", { name: "UI redesign" }).waitFor();
  assert.equal(await picker.getByRole("option", { name: TITLE }).count(), 0);
  assert.equal(await picker.getByRole("option", { name: "New thread" }).count(), 1);
  if (shots) await page.screenshot({ path: join(shots, "start-in-picker-1280.png"), animations: "disabled" });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=thread&thread=" + TEAM);
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  await row.getByText(TITLE, { exact: true }).waitFor();
  if (shots) await page.screenshot({ path: join(shots, "team-thread-390.png"), animations: "disabled" });
});

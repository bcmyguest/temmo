// Team run rows and the Start in picker in the browser (docs/threads.md "Naming"): a run member's row reads its role, then
// harness:model, and the composer's Start in picker offers the operator's threads only.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { sessionLabel } from "../lib/config.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
// Screenshots go where the operator asked when set, else nowhere.
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";

test("a run member's row shows role then harness, and Start in leaves run threads out", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, automation: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const builder = "claude#" + sessionLabel("run-a-builder");
  const reviewer = "claude#" + sessionLabel("run-a-reviewer");
  // The automation fixture's run A, with the roles its two sessions hold, so the snapshot gives each card its role.
  writeState(join(fixture.stateDir, "runner", "pattern-runs", fixture.project, "mxrunaaaaaaaaa.json"), {
    id: "mxrunaaaaaaaaa", pattern: "feature", status: "running", task: "Split the sidebar into My threads and Automation",
    startedAt: Date.now() - 60_000, active: "builder",
    definition: { name: "feature", roles: [{ id: "builder", harness: "claude" }, { id: "reviewer", harness: "claude" }], handoffs: [] },
    sessions: { builder, reviewer }, instances: { builder: [builder], reviewer: [reviewer] }, live: [{ role: "builder", index: 0 }],
    handoffs: [], failovers: [],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  for (const [name, viewport] of [["1280", { width: 1280, height: 900 }], ["390x844", { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    if (viewport.width < 768) await page.getByRole("button", { name: "Threads", exact: true }).click();
    const automation = page.getByRole("complementary", { name: "Projects and threads" }).locator('[data-section="automation"]');
    const run = automation.locator('[data-run="mxrunaaaaaaaaa"]');
    await run.waitFor();
    await run.getByRole("button").first().click();
    const members = run.getByRole("list", { name: "Members of Split the sidebar" });
    await members.getByText("builder · claude", { exact: true }).waitFor();
    await members.getByText("reviewer · claude", { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll at " + name);
    await automation.scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "team-rows-" + name + ".png"), animations: "disabled" });

    const [thread] = fixture.threads;
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=thread&thread=" + thread.id);
    await page.getByRole("button", { name: "Add agent to UI redesign" }).click();
    await page.getByRole("button", { name: "Thread: UI redesign" }).click();
    const picker = page.getByRole("listbox", { name: "Thread" });
    await picker.waitFor();
    const offered = await picker.getByRole("option").allTextContents();
    assert.ok(offered.includes("New thread") && offered.includes("UI redesign") && offered.includes("Composer keeps focus"), "operator threads are offered: " + offered);
    assert.ok(!offered.includes("Split the sidebar") && !offered.includes("Groom the backlog"), "run threads are left out: " + offered);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "start-in-" + name + ".png"), animations: "disabled" });
    await page.close();
  }
});

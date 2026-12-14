// The run view at a phone width (390x844): a live role instance has a Switch model control with a tap-sized choice list
// that leaves out the model it runs on, and confirming posts the switch to the server.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

test("a live role of a running team run switches model from the phone run view", {
  skip: process.env.TEMMO_BROWSER_TEST !== "1",
  timeout: 90_000,
}, async (t) => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const id = "mxswitchaaaaaaa";
  const session = "cursor#0000000000000001";
  const runs = join(fixture.stateDir, "runner", "pattern-runs", fixture.project);
  mkdirSync(runs, { recursive: true });
  writeState(join(runs, id + ".json"), {
    id, pattern: "duo", status: "running", task: "Plan the week", active: "pm", startedAt: Date.now() - 60_000,
    definition: {
      name: "duo", roles: [{ id: "pm", harness: "cursor", model: "auto" }, { id: "engineer", harness: "claude", model: "claude-haiku-5-5" }],
      handoffs: [{ from: "pm", to: "engineer", on: "go" }],
    },
    sessions: { pm: session }, instances: { pm: [session] }, live: [{ role: "pm", index: 0 }], handoffs: [], failovers: [],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "patterns", run: id }));
  const choice = page.getByLabel("Model for pm 1");
  await choice.waitFor();
  const box = await choice.boundingBox();
  assert.ok(box.height >= 44, "the model choice is a 44px tap target on a phone");
  const options = await choice.locator("option").allTextContents();
  assert.ok(options.length > 1 && options.every(item => item.startsWith("claude:")), "choices come from the model lists");
  assert.ok(!options.includes("cursor:auto"), "the model the instance runs on is left out");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll at 390 wide");
  await page.getByRole("button", { name: "Switch model" }).click();
  const sent = page.waitForRequest(request => request.url().endsWith("/api/pattern") && (request.postData() ?? "").includes("switchRun"));
  await page.getByRole("button", { name: "Switch", exact: true }).click();
  const body = (await sent).postData();
  assert.ok(body.includes(id) && body.includes(session) && body.includes("claude:"), "confirming posts the run, the role's session and the chosen model");
});

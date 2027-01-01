// The message box stays above the phone's bottom bar when a preview, a waiting run and a long draft share the screen.
// TEMMO_SHOT_DIR=<dir> also writes the page at 390 and 1280 px.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { createRunRequest } from "../lib/run-terminal.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { sessionProcess } from "./helpers/preview-session.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const shots = process.env.TEMMO_SHOT_DIR;
const ENV = { TEMMO_RUN_IN_TERMINAL: "1" };
const lines = (count, text) => Array.from({ length: count }, (_, index) => `${text} ${index + 1}`).join("\n");

test("a preview and a waiting run leave the whole message box above the bottom bar", browserTest, async t => {
  const fixture = await phoneFixture({ threads: true, previewAddress: () => "127.0.0.1", env: ENV });
  t.after(() => fixture.close());
  const proc = await sessionProcess(t);
  const [thread] = fixture.threads, lead = thread.leadSession, session = sessionLabel("redesign-lead");
  await recordSession({ stateDir: fixture.stateDir, project: fixture.project, peer: "claude", session, peers: ["claude"] },
    { id: "redesign-lead", cwd: process.cwd(), harness: "claude", event: "SessionStart", proc: { pid: proc.pid, start: processStart(proc.pid) } });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const view = `${fixture.url}/#project=${fixture.project}&level=`;
  const chat = `session&harness=claude&session=${encodeURIComponent(lead)}`;
  await phone.goto(view + "settings");
  const toggle = phone.getByRole("switch", { name: "Dev server previews" });
  await toggle.click();
  await phone.locator("[role=switch][aria-labelledby=previews-title][aria-checked=true]").waitFor();
  await phone.goto(view + chat);
  fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "approval", from: "claude", session, harness: "claude", id: "0f1e2d3c4b5a", tool: "open_preview",
    summary: "x", port: proc.port, reason: "The settings form with the new validation messages", expiresAt: Date.now() + 120_000 }));
  await phone.getByRole("button", { name: "Open preview" }).first().click();
  await phone.getByRole("link", { name: "Open preview" }).waitFor();
  createRunRequest({ peer: "claude", session, project: fixture.project, stateDir: fixture.stateDir },
    { script: lines(20, "echo step"), cwd: tempDir(t, "temmo-above-bar-"), reason: "Run the migration against the scratch database, then print a row count per table" }, { ...process.env, ...ENV });

  const wide = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  for (const [name, place] of [["session", chat], ["thread", "thread&thread=" + thread.id]]) for (const page of [phone, wide]) {
    const width = page.viewportSize().width;
    await page.goto(view + place);
    await page.locator("[data-run-requests]").getByRole("button", { name: "Run", exact: true }).waitFor();
    const preview = page.getByRole("link", { name: "Open preview" });
    await preview.waitFor();
    for (const draft of ["", lines(9, "line")]) {
      const box = page.getByRole("textbox", { name: "Message" });
      await box.fill(draft);
      const what = `${name}-${width}-${draft ? "draft" : "empty"}`;
      if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `message-box-${what}.png`), animations: "disabled" }); }
      const form = await page.locator("form").filter({ has: box }).boundingBox();
      // The chat ends where the phone's bottom bar starts.
      const main = await page.getByRole("main").boundingBox(), end = main.y + main.height;
      assert.ok(form.y + form.height <= end, `${what}: the message box ends at ${form.y + form.height}, the chat at ${end}`);
      await preview.scrollIntoViewIfNeeded();
      const link = await preview.boundingBox();
      assert.ok(link.y >= 0 && link.y + link.height <= form.y, `${what}: the preview link can be reached`);
    }
  }
});

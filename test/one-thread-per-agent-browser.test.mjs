// A spawned child with its own thread is one link inside its parent's thread, no row of its own, at desktop and phone widths; the link opens it in its thread.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { sessionLabel } from "../lib/config.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 90_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";

test("a child in its own thread shows once and is linked from its parent", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const [main, , side] = fixture.threads;
  const child = "opencode#" + sessionLabel("side-child");
  Object.assign(side, { title: "Contrast audit", sessions: [child], leadSession: child, parentThreadId: main.id, updatedAt: Date.now() });
  writeState(join(fixture.stateDir, fixture.project, "registry", child + ".json"), {
    id: child, sessionId: "side-child", harness: "opencode", cwd: main.worktree, name: "Audit every view", parent: main.leadSession, seenAt: Date.now() });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const phone = viewport.width < 768;
    const page = await browser.newPage({ viewport });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=" + (phone ? "threads" : "project"));
    const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
    await sidebar.locator(`[data-thread="${main.id}"]`).waitFor();
    // A phone folds every thread's sessions.
    if (phone) await sidebar.getByRole("button", { name: "Show sessions in UI redesign" }).click();
    const link = sidebar.getByRole("button", { name: "Go to Audit every view in thread Contrast audit" });
    await link.waitFor();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `one-thread-${viewport.width}.png`), animations: "disabled" });
    assert.equal(await sidebar.locator(`[data-thread="${side.id}"]`).count(), 0);
    assert.equal(await link.count(), 1);
    await link.click();
    await page.getByRole("button", { name: "Open the thread chat: Contrast audit" }).waitFor();
    assert.ok(new URL(page.url()).hash.includes(encodeURIComponent(child)));
    await page.close();
  }
});

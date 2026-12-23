// The stall notice's Restart, Switch model and Check again, in the session and in the project chat, at phone and desktop
// width, light and dark. Screenshots go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const REASON = "model claude-haiku-5-5 did not answer a test prompt within 60 s";
const VIEWS = [["360", 360, 740, true], ["1024", 1024, 768, false]];

test("a stalled turn is recovered from its notice", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 }, async (t) => {
  const calls = [];
  const models = async () => ({ claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-5-codex"] });
  const fixture = await phoneFixture({ peers: "claude,codex", models, runner: () => ({
    check: async (address) => { calls.push(["check", address]); return { status: 200, body: { status: "offline", detail: REASON } }; },
    restart: async (address) => { calls.push(["restart", address]); return { status: 200, body: { status: "restarted" } }; },
  }) });
  t.after(() => fixture.close());
  const label = fixture.address.split("#")[1];
  writeState(join(fixture.stateDir, fixture.project, "owned", label + ".json"), {
    v: 1, label, address: fixture.address, harness: "claude", nativeId: label, model: "claude-haiku-5-5", project: fixture.project, cwd: "/tmp", place: "folder",
    permissionMode: "supervised", status: "running", run: { id: "r1", startedAt: Date.now() }, approvals: [], updatedAt: Date.now(), down: { reason: REASON, at: Date.now(), model: true },
  });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const [name, width, height, phone] of VIEWS) for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: scheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
    for (const level of ["session", "project"]) {
      await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level, ...(level === "session" ? { harness: "claude", session: fixture.address } : {}) }));
      const notice = page.locator(`[data-stalled="${fixture.address}"]`);
      await notice.getByText(REASON).waitFor();
      const [restart, change, check] = ["Restart", "Switch model", "Check again"].map(text => notice.getByRole("button", { name: text, exact: true }));
      if (phone) for (const button of [restart, change, check]) assert.ok((await button.boundingBox()).height >= 44);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/stall-${level}-${name}-${scheme}.png`, animations: "disabled" });

      calls.length = 0;
      await check.click();
      await page.getByText("Still offline · " + REASON).waitFor();
      await restart.click();
      await page.getByText(/Restarting/).first().waitFor();
      assert.deepEqual(calls, [["check", fixture.address], ["restart", fixture.address]]);

      // Keyboard: the picker takes focus and Escape returns it.
      await change.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Model to move to");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-switch"));
    }
    await page.close();
  }
});

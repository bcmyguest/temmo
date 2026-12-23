// Moving a thread to another model from its session menu, at phone and desktop width, light and dark: the form lists
// other models only, a refusal keeps the thread open, and a move opens the new session. Screenshots go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const NATIVE = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e";
const NEXT = `codex#${sessionLabel(NATIVE)}`;
const VIEWS = [["360", 360, 740, true], ["1024", 1024, 768, false]];

test("the session menu moves a thread to another model", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 }, async (t) => {
  const moves = [];
  let answer;
  const models = async () => ({ claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-5-codex", "gpt-5.1-codex-mini"] });
  const fixture = await phoneFixture({ peers: "claude,codex", models, runner: () => ({ handoff: async (...args) => { moves.push(args); return answer; } }) });
  t.after(() => fixture.close());
  const owned = (address, extra = {}) => {
    const [harness, label] = address.split("#");
    writeState(join(fixture.stateDir, fixture.project, "owned", label + ".json"), {
      v: 1, label, address, harness, nativeId: label, project: fixture.project, cwd: "/tmp", place: "folder", permissionMode: "supervised", status: "idle", run: null, approvals: [], updatedAt: Date.now(), ...extra,
    });
  };
  owned(fixture.address, { model: "claude-haiku-5-5" });
  owned(NEXT);
  writeState(join(fixture.stateDir, fixture.project, "registry", NEXT + ".json"), { id: NEXT, sessionId: NATIVE, cwd: "/tmp", harness: "codex", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid) });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const [name, width, height, phone] of VIEWS) for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: scheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: fixture.address }));
    const menu = page.getByRole("button", { name: "Session actions for " + fixture.address });
    const item = page.getByRole("menuitem", { name: /Move to another model/ });
    const form = page.getByRole("form", { name: "Move to another model" });
    const choice = form.getByLabel("Model to move to");

    // Keyboard only: open, land in the choice, leave with Escape, land back on the menu button.
    await menu.focus();
    await page.keyboard.press("Enter");
    await item.focus();
    await page.keyboard.press("Enter");
    await choice.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Model to move to");
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Session actions for " + fixture.address);

    await menu.click();
    await item.click();
    await choice.waitFor();
    const options = await choice.locator("option:not([disabled])").evaluateAll(all => all.map(option => option.value));
    assert.deepEqual(options, ["claude:claude-opus-5-5", "codex:gpt-5-codex", "codex:gpt-5.1-codex-mini"], "the current model is left out");
    const move = form.getByRole("button", { name: "Move thread" });
    assert.equal(await move.isDisabled(), true, "nothing moves before a choice");
    await choice.selectOption(options[0]);
    if (phone) for (const control of [choice, move, form.getByRole("button", { name: "Cancel" })]) assert.ok((await control.boundingBox()).height >= 44);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/move-${name}-${scheme}.png`, animations: "disabled" });

    answer = { status: 409, body: { error: "the session is in a turn; stop it or wait for it to end" } };
    await move.click();
    await page.getByText("stop it or wait for it to end").first().waitFor();
    assert.equal(await choice.inputValue(), options[0], "a refused move keeps the choice");

    answer = { status: 200, body: { status: "moved", session: NEXT, from: fixture.address } };
    await move.click();
    await page.waitForFunction(next => decodeURIComponent(location.hash).includes(next), NEXT);
    assert.deepEqual(moves.at(-1), [fixture.address, options[0]]);
    await page.close();
  }
  // Codex keeps commands in the folder in accept-edits; the form says so before a move that drops the limit.
  owned(NEXT, { permissionMode: "accept-edits" });
  for (const [name, width, height] of VIEWS) for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: scheme });
    await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "codex", session: NEXT }));
    await page.getByRole("button", { name: "Session actions for " + NEXT }).click();
    await page.getByRole("menuitem", { name: /Move to another model/ }).click();
    const choice = page.getByLabel("Model to move to");
    await choice.selectOption("codex:gpt-5.1-codex-mini");
    assert.equal(await page.locator("[data-move-unboxed]").count(), 0);
    await choice.selectOption("claude:claude-opus-5-5");
    await page.locator("[data-move-unboxed]").waitFor();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/move-unboxed-${name}-${scheme}.png`, animations: "disabled" });
    await page.close();
  }
  // A healthy running turn blocks the move and says why.
  owned(fixture.address, { model: "claude-haiku-5-5", status: "running", run: { id: "r1", startedAt: Date.now() } });
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: fixture.address }));
  await page.getByRole("button", { name: "Session actions for " + fixture.address }).click();
  await page.getByRole("menuitem", { name: /Stop the running turn first/ }).waitFor();
});

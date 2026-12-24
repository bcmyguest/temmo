// The notice for an agent without a login, in its chat and in the composer, at phone and desktop width, light and dark.
// TEMMO_SHOT_DIR=<dir> also writes each state.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { gatewayCli, NO_ANSWER } from "./helpers/gateway-cli.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const shots = process.env.TEMMO_SHOT_DIR;

test("an agent without a login shows its command, waits instead of working, and keeps the typed message", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 }, async (t) => {
  const bin = tempDir(t, "temmo-login-bin-");
  const cli = (loggedIn) => writeFileSync(join(bin, "claude"), `#!/bin/sh\necho '{"loggedIn":${loggedIn}}'\n`, { mode: 0o755 });
  const retries = [];
  const fixture = await phoneFixture({ gitRepo: true, env: { PATH: bin + ":" + process.env.PATH }, models: async () => ({ claude: ["opus"] }),
    runner: () => ({ retry: async (address) => { retries.push(address); return { status: 200, body: { status: "retrying" } }; } }) });
  t.after(() => fixture.close());
  const label = fixture.address.split("#")[1];
  writeState(join(fixture.stateDir, fixture.project, "owned", label + ".json"), {
    v: 1, label, address: fixture.address, harness: "claude", nativeId: label, project: fixture.project, cwd: "/tmp", place: "folder",
    permissionMode: "supervised", status: "idle", run: null, approvals: [], updatedAt: Date.now(), login: { name: "Claude Code", command: "claude auth login", at: Date.now() },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const colorScheme of ["light", "dark"]) for (const width of [390, 1440]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript((theme) => localStorage.setItem("theme", theme), colorScheme);
    const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    const notice = page.getByRole("region", { name: "Claude Code is not logged in" });
    const fits = async (...controls) => {
      if (phone) for (const control of controls) assert.ok((await control.boundingBox()).height >= 44, "a 44 px touch target on a phone");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page does not scroll sideways");
    };

    await page.goto(`${fixture.url}/#${new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: fixture.address })}`);
    await notice.getByText("claude auth login", { exact: true }).waitFor();
    const again = notice.getByRole("button", { name: "Try again" });
    await fits(again, notice.getByRole("button", { name: "Copy code" }));
    assert.equal(await page.locator('[data-state="working"]').count(), 0);
    await shot("chat");
    retries.length = 0;
    await again.click();
    await page.getByText("Trying again").first().waitFor();
    assert.deepEqual(retries, [fixture.address]);

    cli(false);
    await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
    await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
    const prompt = page.getByRole("textbox", { name: "Prompt" });
    await prompt.fill("Fix the redirect after sign-in");
    await notice.getByText("claude auth login", { exact: true }).waitFor();
    await fits(notice.getByRole("button", { name: "Copy code" }));
    assert.equal(await page.getByRole("button", { name: "Start session" }).isDisabled(), false, "it says so and blocks nothing");
    await shot("composer");
    // Back from the terminal, logged in.
    cli(true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await notice.waitFor({ state: "detached" });
    assert.equal(await prompt.inputValue(), "Fix the redirect after sign-in");
    await context.close();
  }
});

test("on a short phone both notices leave the prompt and the close button in reach", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 }, async (t) => {
  const bin = tempDir(t, "temmo-login-bin-");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho '{"loggedIn":false}'\n`, { mode: 0o755 });
  gatewayCli(bin, { unit: true }).set(NO_ANSWER);
  const fixture = await phoneFixture({ gitRepo: true, peers: "claude", env: { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"), TEMMO_OPENSHELL_SANDBOX: "dev-box" }, models: async () => ({ claude: ["opus"] }) });
  t.after(() => fixture.close());
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), "{}");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 660 }, isMobile: true, hasTouch: true })).newPage();
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
  await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("Fix the redirect after sign-in");
  await page.getByRole("region", { name: "Claude Code is not logged in" }).waitFor();
  const yes = page.getByRole("button", { name: "Run on this machine, no sandbox" });
  await yes.waitFor({ timeout: 60_000 });
  for (const control of [prompt, page.getByRole("button", { name: "Close", exact: true }).or(page.getByRole("button", { name: /^Close/ })).first(), yes]) {
    await control.scrollIntoViewIfNeeded();
    const hit = await control.evaluate((el) => { const box = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + Math.min(box.height / 2, 20))); });
    assert.ok(hit, "in view and not under the header or the tabs");
  }
  await prompt.scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: join(shots, "both-390-short.png"), animations: "disabled" });
});

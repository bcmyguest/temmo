// A new thread that names work an open thread is already on: one line, two buttons (docs/threads.md "Reuse").
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { scaled } from "./helpers/time.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const OPEN = "th_00000000000000e1";
const FAKE_CLAUDE = `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("2.1.330 (Claude Code)"); process.exit(0); }
console.log("Started background session 66666666-2222-4333-8444-555555555555");
`;

test("the composer offers the open thread on the same pull request, and waits for the choice", browserTest, async (t) => {
  const bin = tempDir(t, "temmo-same-work-bin-");
  writeFileSync(join(bin, "claude"), FAKE_CLAUDE);
  chmodSync(join(bin, "claude"), 0o755);
  const now = Date.now();
  const pr = { id: 1, position: 0, number: 412, url: "https://github.com/acme/app/pull/412", head: "feat/login-timeout", base: "main", state: "open" };
  const onPr = { id: OPEN, project: "decision-first", title: "Fix the login timeout", sessions: [], prs: [pr], branch: "feat/login-timeout", status: "active", createdAt: now - 7200_000, updatedAt: now - 60_000 };
  const fixture = await phoneFixture({ threads: true, peers: "claude", env: { PATH: bin + ":" + process.env.PATH }, moreThreads: [onPr] });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  for (const [width, colorScheme, touch] of [[360, "dark", true], [390, "dark", true], [390, "light", true], [1280, "dark", false]]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme, isMobile: touch, hasTouch: touch });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), colorScheme);
    const starts = [];
    await page.route("**/api/**", async route => {
      const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
      if (typeof body?.prompt !== "string") return route.fallback();
      starts.push(body);
      await route.fulfill({ json: { status: "failed", detail: "not started in this test" } });
    });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
    await page.getByRole("button", { name: "New thread in " + fixture.project }).first().click();
    const prompt = page.getByRole("textbox", { name: "Prompt" });
    await prompt.waitFor({ timeout: scaled(15_000) });
    const line = page.locator("[data-same-work]");
    await prompt.fill("Fix the login timeout");
    assert.equal(await line.count(), 0, "the same words are no link");
    await prompt.fill("Finish #412");
    await line.waitFor();
    assert.match((await line.innerText()).replace(/\s+/g, " "), /Fix the login timeout is already on this/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "nothing runs off the screen");
    await line.scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `after-reuse-${width}-${colorScheme}.png`), animations: "disabled" });

    const go = page.getByRole("button", { name: "Continue there" });
    if (touch) {
      await go.click();
      await line.waitFor({ state: "detached" });
      assert.equal(starts.length, 0, "a choice before the send only picks the thread");
      await page.getByRole("button", { name: "Start session" }).click();
    } else {
      await prompt.press("Enter");
      await page.waitForFunction(() => document.activeElement?.textContent === "Continue there");
      assert.equal(starts.length, 0, "the send waits for the choice");
      await page.keyboard.press("Enter");
    }
    await page.locator("[data-new-session-status=failed]").waitFor();
    assert.equal(starts.length, 1);
    assert.equal(starts[0].thread, OPEN);
    assert.equal(starts[0].prompt, "Finish #412");
    await context.close();
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 844 } });
  const starts = [];
  await page.route("**/api/**", async route => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    if (typeof body?.prompt !== "string") return route.fallback();
    starts.push(body);
    await route.fulfill({ json: { status: "failed", detail: "not started in this test" } });
  });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  await page.getByRole("button", { name: "New thread in " + fixture.project }).first().click();
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("Rebase feat/login-timeout");
  await page.locator("[data-same-work]").waitFor();
  await prompt.press("Enter");
  await page.waitForFunction(() => document.activeElement?.textContent === "Continue there");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.locator("[data-new-session-status=failed]").waitFor();
  assert.equal(starts.length, 1);
  assert.equal("thread" in starts[0], false, "Start new opens its own thread");
  assert.equal(await page.locator("[data-same-work]").count(), 0, "one no is enough");
});

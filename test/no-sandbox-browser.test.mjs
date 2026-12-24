// The composer with no usable sandbox: no start until the person accepts running on this machine, and the remembered
// choice in Settings. TEMMO_SHOT_DIR=<dir> also writes each state at 390 and 1440 px in both themes.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const shots = process.env.TEMMO_SHOT_DIR;

test("a start waits for the person's yes when no sandbox is usable, and Settings shows and undoes a remembered yes", browserTest, async (t) => {
  const bin = tempDir(t, "temmo-no-sandbox-bin-");
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\n");
    chmodSync(join(bin, name), 0o755);
  }
  // No openshell on this PATH, so no harness has a sandbox.
  const fixture = await phoneFixture({ peers: "claude,codex", env: { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":") }, models: async () => ({ claude: ["opus"], codex: ["gpt-5"] }) });
  t.after(() => fixture.close());
  const defaults = join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const colorScheme of ["light", "dark"]) for (const width of [390, 1440]) {
    writeFileSync(defaults, "{}");
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.addInitScript((theme) => localStorage.setItem("theme", theme), colorScheme);
    const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
    const starts = [];
    let answer = { status: 201, json: { status: "started", detail: "started" } };
    await page.route("**/api/start", (route) => { starts.push(route.request().postDataJSON()); return route.fulfill(answer); });
    const compose = async () => {
      await page.goto("about:blank");
      await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
      await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
      await page.getByRole("textbox", { name: "Prompt" }).fill("Fix the redirect after sign-in");
    };
    const send = page.getByRole("button", { name: "Start session" });
    const notice = page.getByRole("region", { name: "No sandbox for this session" });
    const accept = notice.getByRole("button", { name: "Run on this machine, no sandbox" });
    const remember = notice.getByRole("checkbox", { name: "Remember on this machine" });
    const line = page.getByText("Runs on this machine, no sandbox: OpenShell is not installed on this machine.", { exact: true });

    await compose();
    await notice.getByText("OpenShell is not installed on this machine. You can still run it without one. The agent can then read and change anything your account can.", { exact: true }).waitFor();
    assert.equal(await send.isDisabled(), true);
    assert.equal(await remember.isChecked(), false);
    if (phone) for (const control of [accept, remember]) assert.ok((await control.boundingBox()).height >= 44, "a 44 px touch target on a phone");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
    await shot("composer-asks");

    // One yes covers one start, and nothing is stored.
    await accept.focus();
    await page.keyboard.press("Enter");
    await line.waitFor();
    if (!phone) assert.equal(await page.evaluate(() => document.activeElement?.id), "new-agent-prompt", "the focus returns to the prompt");
    await shot("composer-accepted");
    await page.getByRole("button", { name: "Start and add another" }).click();
    await page.waitForFunction(() => document.querySelector('[data-new-session-status="added"]'));
    assert.equal(await notice.count(), 0, "no question until there is another prompt");
    await page.getByRole("textbox", { name: "Prompt" }).fill("Then update the docs");
    await notice.waitFor();
    assert.equal(await send.isDisabled(), true);
    assert.equal(starts.length, 1);
    await accept.click();
    await send.click();
    await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
    assert.deepEqual([starts[0].noSandbox, starts[0].place], [true, "folder"]);
    assert.equal(readFileSync(defaults, "utf8"), "{}");

    // A start the runner queued used up the yes as well.
    answer = { status: 202, json: { status: "queued", detail: "waiting for the runner" } };
    await compose();
    await accept.click();
    await send.click();
    await notice.waitFor();
    assert.equal(await send.isDisabled(), true);
    assert.equal(starts.length, 3);

    await compose();
    await remember.click();
    await shot("composer-remember");
    await accept.click();
    await line.waitFor();
    assert.equal(JSON.parse(readFileSync(defaults, "utf8")).hostStarts, true);

    await compose();
    await line.waitFor();
    assert.equal(await notice.count(), 0);
    assert.equal(await send.isDisabled(), false);

    await page.goto("about:blank");
    await page.goto(`${fixture.url}/#level=pull-requests&project=${fixture.project}`);
    await page.locator('button[aria-label="Menu"]:visible').click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    const toggle = page.getByRole("dialog", { name: "Settings" }).getByRole("switch", { name: "Run without a sandbox" });
    await page.waitForFunction((el) => el.getAttribute("aria-checked") === "true", await toggle.elementHandle());
    await toggle.scrollIntoViewIfNeeded();
    await shot("settings");
    await toggle.click();
    await page.waitForFunction((el) => el.getAttribute("aria-checked") === "false" && !el.disabled, await toggle.elementHandle());
    assert.equal(JSON.parse(readFileSync(defaults, "utf8")).hostStarts, false);
    await context.close();
  }
});

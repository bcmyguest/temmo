// The composer while OpenShell is installed and its gateway is down: the reason, the command to copy, the same yes as
// with no OpenShell, and OpenShell back by itself once it answers. TEMMO_SHOT_DIR=<dir> also writes each state.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { gatewayCli, NO_ANSWER, NO_GATEWAY } from "./helpers/gateway-cli.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 400_000 };
const shots = process.env.TEMMO_SHOT_DIR;
// The server asks an answering gateway every 30 s and gives a silent one 5 s more.
const NOTICED_MS = 60_000;
const STATES = [
  { name: "missing", problem: NO_GATEWAY, says: "To connect it, run:", command: "openshell gateway add https://127.0.0.1:17670 --local --name openshell" },
  { name: "down", problem: NO_ANSWER, says: "To start it, run:", command: "systemctl --user restart openshell-gateway" },
];

test("the composer names the stopped sandbox and its fix, takes one yes, and returns to OpenShell when it answers", browserTest, async (t) => {
  const bin = tempDir(t, "temmo-gateway-bin-");
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\n");
    chmodSync(join(bin, name), 0o755);
  }
  const cli = gatewayCli(bin, { unit: true });
  // No runner here, so the OpenShell place comes from a named sandbox.
  const fixture = await phoneFixture({ gitRepo: true, peers: "claude,codex", env: { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"), TEMMO_OPENSHELL_SANDBOX: "dev-box" }, models: async () => ({ claude: ["opus"], codex: ["gpt-5"] }) });
  t.after(() => fixture.close());
  // The fixture's own setting is the folder; the shipped default is OpenShell.
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), "{}");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const state of STATES) {
    cli.set(state.problem);
    const pages = [];
    for (const colorScheme of ["light", "dark"]) for (const width of [390, 1440]) {
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
      const page = await context.newPage();
      await page.addInitScript((theme) => localStorage.setItem("theme", theme), colorScheme);
      const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${state.name}-${name}-${width}-${colorScheme}.png`), animations: "disabled" }); } };
      const starts = [];
      await page.route("**/api/start", (route) => { starts.push(route.request().postDataJSON()); return route.fulfill({ status: 201, json: { status: "started", detail: "started" } }); });
      await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
      await page.getByRole("button", { name: "New thread in " + fixture.project }).or(page.getByRole("button", { name: "New thread", exact: true })).first().click();
      const prompt = page.getByRole("textbox", { name: "Prompt" });
      await prompt.fill("Fix the redirect after sign-in");
      const send = page.getByRole("button", { name: "Start session" });
      const notice = page.getByRole("region", { name: "No sandbox for this session" });
      const accept = notice.getByRole("button", { name: "Run on this machine, no sandbox" });

      await notice.getByText(`OpenShell is installed, but the sandbox is not running. ${state.says}`, { exact: true }).waitFor({ timeout: NOTICED_MS });
      await notice.getByText(state.command, { exact: true }).waitFor();
      assert.equal(await send.isDisabled(), true);
      const copy = notice.getByRole("button", { name: "Copy code" });
      if (phone) for (const control of [accept, copy]) assert.ok((await control.boundingBox()).height >= 44, "a 44 px touch target on a phone");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the page does not scroll sideways");
      await shot("asks");

      await accept.click();
      await page.getByText(`Runs on this machine, no sandbox: OpenShell is installed, but the sandbox is not running. ${state.says} ${state.command}`, { exact: true }).waitFor();
      await shot("accepted");
      // A place picked meanwhile is this start's only: "back" below still returns to OpenShell.
      await page.getByRole("combobox", { name: "Environment" }).click();
      await page.getByRole("option", { name: "New worktree" }).click();
      await send.click();
      await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
      assert.deepEqual([starts[0].noSandbox, starts[0].place], [true, "worktree"]);
      await prompt.fill("Then update the docs");
      await notice.waitFor();
      pages.push({ context, page, send, notice, starts, shot });
    }

    // The gateway answers again: no question, and the next start takes OpenShell without another pick.
    cli.set("");
    for (const { context, page, send, notice, starts, shot } of pages) {
      await notice.waitFor({ state: "detached", timeout: NOTICED_MS });
      await send.click();
      await page.waitForFunction(() => document.querySelector('[data-new-session-status="started"]'));
      await shot("back");
      assert.deepEqual([starts[1].noSandbox, starts[1].place], [undefined, "openshell"]);
      await context.close();
    }
  }
});
